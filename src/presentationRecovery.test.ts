import './test/setup'
import type { TLStoreSnapshot } from 'tldraw'
import { describe, expect, it } from 'vitest'
import { documentFromDraft } from './panelStore'
import {
  captureLocalPresentationRecovery,
  captureSharedPresentation,
  protectReceivedComposition,
  parsePortablePresentation,
  remapPortablePresentation,
  emptyLocalPresentationRecovery,
  parseLocalPresentationRecovery,
  projectOrdinaryDocument,
  restorablePanelsOfDocument,
  validateRecoveryForPanels,
  type LocalPresentationRecovery,
} from './presentationRecovery'
import type { RestorablePanel } from './presentationRestoration'
import { createDefaultPanels } from './storage'
import type { PanelShape } from './panelShapeSchema'

const music: RestorablePanel = { panelId: 'music-1', type: 'spotify', focusView: false, x: 280, y: -300, w: 460, h: 720, rotation: 0, visible: true }
const notes: RestorablePanel = { panelId: 'notes-1', type: 'notes', focusView: false, x: -220, y: -300, w: 460, h: 720, rotation: 0, visible: true }
const R = { x: 280, y: -300, w: 460, h: 720, rotation: 0 }
const big = { x: -737, y: -397, w: 1493, h: 897, rotation: 0 }

describe('reading stored recovery strictly', () => {
  it('tells an unmigrated record (absent) from an explicit empty one', () => {
    expect(parseLocalPresentationRecovery(undefined)).toEqual({ status: 'absent' })
    expect(parseLocalPresentationRecovery({ version: 1, facts: {} })).toEqual({ status: 'valid', recovery: { version: 1, facts: {} } })
    expect(emptyLocalPresentationRecovery()).toEqual({ version: 1, facts: {} })
  })

  it('reads facts, provenance and the unreadable mark', () => {
    const value = {
      version: 1,
      facts: { fullScreen: { panelId: 'music-1', restore: R }, searchCollapse: { 'music-1': { restoreHeight: 720 } } },
      provenance: { 'music-1': { current: R, fullScreenRestore: true } },
    }
    expect(parseLocalPresentationRecovery(value)).toEqual({ status: 'valid', recovery: value })
    expect(parseLocalPresentationRecovery({ version: 1, facts: {}, unreadable: true })).toEqual({ status: 'valid', recovery: { version: 1, facts: {}, unreadable: true } })
  })

  it('reports a newer version as unsupported, never as malformed', () => {
    expect(parseLocalPresentationRecovery({ version: 2, facts: { anything: 1 } })).toEqual({ status: 'unsupported-version', version: 2 })
  })

  it('refuses malformed values without repairing them', () => {
    for (const value of [
      null, 'x', [], { version: 0, facts: {} }, { version: '1', facts: {} }, { facts: {} },
      { version: 1, facts: { fullScreen: { panelId: 'music-1' } } },
      { version: 1, facts: {}, unreadable: false },
      { version: 1, facts: {}, provenance: { 'music-1': { focusRestore: 'yes' } } },
      { version: 1, facts: {}, provenance: { 'music-1': { current: { x: 1 } } } },
      { version: 1, facts: {}, provenance: { 'music-1': { other: true } } },
      { version: 1, facts: {}, extra: 1 },
    ]) expect(parseLocalPresentationRecovery(value)).toEqual({ status: 'malformed' })
  })
})

describe('capturing recovery from the live board', () => {
  it('copies valid facts, leaves out absent panels, and keeps provenance for present ones', () => {
    const state = { fullScreen: { panelId: 'music-1', restore: R }, focus: { 'gone-1': { restore: R } } }
    const recovery = captureLocalPresentationRecovery({ status: 'valid', state }, [music, notes], { 'music-1': { fullScreenRestore: true }, 'gone-1': { focusRestore: true }, 'notes-1': {} })
    expect(recovery).toEqual({ version: 1, facts: { fullScreen: { panelId: 'music-1', restore: R } }, provenance: { 'music-1': { fullScreenRestore: true } } })
    // A copy: changing it does not change the live state.
    recovery.facts.fullScreen!.restore.w = 1
    expect(state.fullScreen.restore.w).toBe(460)
  })

  it('marks malformed live facts unreadable instead of serialising them as valid', () => {
    const recovery = captureLocalPresentationRecovery({ status: 'invalid', problems: [] } as never, [music], {})
    expect(recovery).toEqual({ version: 1, facts: {}, unreadable: true })
  })
})

describe('checking recovery against the opened document', () => {
  it('keeps a nested chain (full screen over focus over a collapsed search)', () => {
    const focused = { ...music, focusView: true, ...big }
    const facts = { fullScreen: { panelId: 'music-1', restore: { x: 280, y: -300, w: 520, h: 210, rotation: 0 } }, focus: { 'music-1': { restore: { ...R, h: 260 } } }, searchCollapse: { 'music-1': { restoreHeight: 720 } } }
    const result = validateRecoveryForPanels({ version: 1, facts }, [focused, notes])
    expect(result).toEqual({ facts, provenance: {}, composition: {}, dropped: [], unreadable: false })
  })

  it('drops every entry of a panel with one bad layer, keeps other panels, and drops its provenance', () => {
    const recovery: LocalPresentationRecovery = {
      version: 1,
      // A focus entry for a panel that is not in focus view: its search entry goes too.
      facts: { focus: { 'music-1': { restore: R } }, searchCollapse: { 'music-1': { restoreHeight: 720 } }, fullScreen: { panelId: 'notes-1', restore: R } },
      provenance: { 'music-1': { focusRestore: true } },
    }
    const result = validateRecoveryForPanels(recovery, [music, { ...notes, ...big }])
    expect(result.dropped).toEqual(['music-1'])
    expect(result.facts).toEqual({ fullScreen: { panelId: 'notes-1', restore: R } })
    expect(result.provenance).toEqual({})
  })
})

// ------------------------------------------------------------ projection

function documentWith(change: (shapes: PanelShape[]) => void): { document: TLStoreSnapshot; music: PanelShape; notes: PanelShape } {
  const document = JSON.parse(JSON.stringify(documentFromDraft({ panels: createDefaultPanels(), canvas: null }))) as TLStoreSnapshot
  const shapes = Object.values(document.store).filter((record) => (record as PanelShape).type === 'music-panel') as PanelShape[]
  change(shapes)
  for (const shape of shapes) document.store[shape.id] = shape
  const find = (type: string) => shapes.find((shape) => shape.props.panel.type === type)!
  return { document, music: find('spotify'), notes: find('notes') }
}

const rectOf = (shape: PanelShape) => ({ x: shape.x, y: shape.y, w: shape.props.w, h: shape.props.h, rotation: shape.rotation })

describe('projecting a saved board into its ordinary presentation', () => {
  it('undoes full screen, focus view and a collapsed search from the saved facts, leaving the input alone', () => {
    let original = { x: 0, y: 0, w: 0, h: 0, rotation: 0 }
    const { document, music: shape } = documentWith((shapes) => {
      const target = shapes.find((s) => s.props.panel.type === 'spotify')!
      original = rectOf(target)
      Object.assign(target, { x: big.x, y: big.y })
      target.props = { ...target.props, w: big.w, h: big.h, focusView: true }
    })
    const before = JSON.stringify(document)
    const facts = {
      fullScreen: { panelId: shape.props.panelId, restore: { x: original.x, y: original.y, w: 520, h: 210, rotation: 0 } },
      focus: { [shape.props.panelId]: { restore: { ...original, h: 260 } } },
      searchCollapse: { [shape.props.panelId]: { restoreHeight: original.h } },
    }
    const projection = projectOrdinaryDocument(document, { status: 'valid', recovery: { version: 1, facts } })
    expect(projection.exact).toBe(true)
    expect(projection.incomplete).toEqual({})
    const out = projection.document.store[shape.id] as PanelShape
    expect(rectOf(out)).toEqual(original)
    expect(out.props.focusView).toBe(false)
    expect(JSON.stringify(document)).toBe(before)
  })

  it('turns off a focus view that never resized (notes) and reports it exact', () => {
    const { document, notes: shape } = documentWith((shapes) => {
      const target = shapes.find((s) => s.props.panel.type === 'notes')!
      target.props = { ...target.props, focusView: true }
    })
    const projection = projectOrdinaryDocument(document, { status: 'valid', recovery: emptyLocalPresentationRecovery() })
    expect(projection.exact).toBe(true)
    expect((projection.document.store[shape.id] as PanelShape).props.focusView).toBe(false)
    expect(rectOf(projection.document.store[shape.id] as PanelShape)).toEqual(rectOf(shape))
  })

  it('keeps current geometry and reports a focused Music panel whose rectangle is not remembered', () => {
    const { document, music: shape } = documentWith((shapes) => {
      const target = shapes.find((s) => s.props.panel.type === 'spotify')!
      target.props = { ...target.props, w: 520, h: 210, focusView: true }
    })
    const valid = projectOrdinaryDocument(document, { status: 'valid', recovery: emptyLocalPresentationRecovery() })
    expect(valid.exact).toBe(false)
    expect(valid.incomplete).toEqual({ [shape.props.panelId]: 'missing' })
    expect(rectOf(valid.document.store[shape.id] as PanelShape)).toEqual(rectOf(shape))
    expect((valid.document.store[shape.id] as PanelShape).props.focusView).toBe(false)
    expect(projectOrdinaryDocument(document, { status: 'absent' }).incomplete).toEqual({ [shape.props.panelId]: 'missing' })
    expect(projectOrdinaryDocument(document, { status: 'malformed' }).incomplete).toEqual({ [shape.props.panelId]: 'invalid' })
    expect(projectOrdinaryDocument(document, { status: 'valid', recovery: { version: 1, facts: {}, unreadable: true } }).incomplete).toEqual({ [shape.props.panelId]: 'invalid' })
  })

  it('reports partial when full screen is undone but the focus rectangle beneath is missing', () => {
    let focusRect = { x: 0, y: 0, w: 520, h: 210, rotation: 0 }
    const { document, music: shape } = documentWith((shapes) => {
      const target = shapes.find((s) => s.props.panel.type === 'spotify')!
      focusRect = { ...rectOf(target), w: 520, h: 210 }
      Object.assign(target, { x: big.x, y: big.y })
      target.props = { ...target.props, w: big.w, h: big.h, focusView: true }
    })
    const projection = projectOrdinaryDocument(document, { status: 'valid', recovery: { version: 1, facts: { fullScreen: { panelId: shape.props.panelId, restore: focusRect } } } })
    expect(projection.incomplete).toEqual({ [shape.props.panelId]: 'partial' })
    expect(rectOf(projection.document.store[shape.id] as PanelShape)).toEqual(focusRect)
  })

  it('leaves an ordinary board unchanged and exact', () => {
    const { document } = documentWith(() => {})
    const projection = projectOrdinaryDocument(document, { status: 'absent' })
    expect(projection).toMatchObject({ exact: true, incomplete: {} })
    expect(projection.document.store).toEqual(document.store)
    expect(restorablePanelsOfDocument(document)).toHaveLength(Object.values(document.store).filter((r) => (r as PanelShape).type === 'music-panel').length)
  })
})

// ------------------------------------------------------ shared presentation

describe('reading a received presentation', () => {
  const rect = { x: 280, y: -300, w: 460, h: 720, rotation: 0 }
  const nested = {
    version: 1,
    facts: {
      fullScreen: { panelId: 'music-1', restore: { x: 224, y: -300, w: 520, h: 720, rotation: 0 } },
      focus: { 'music-1': { restore: { ...rect, h: 800 } } },
      searchCollapse: { 'music-1': { restoreHeight: 720 } },
    },
    sizing: { 'music-1': { focusRestore: true } },
    framing: { region: { x: -737, y: -380, w: 1460, h: 840 } },
  }

  it('reads a complete nested presentation exactly, without changing its input', () => {
    const input = JSON.parse(JSON.stringify(nested))
    const before = JSON.stringify(input)
    expect(parsePortablePresentation(input)).toEqual({ status: 'valid', presentation: nested, problems: [] })
    expect(JSON.stringify(input)).toBe(before)
  })

  it('tells absent, explicitly empty, unsupported and malformed apart', () => {
    expect(parsePortablePresentation(undefined)).toEqual({ status: 'absent' })
    expect(parsePortablePresentation({ version: 1, facts: {} })).toEqual({ status: 'valid', presentation: { version: 1, facts: {} }, problems: [] })
    expect(parsePortablePresentation({ version: 2, facts: {} })).toEqual({ status: 'unsupported-version', version: 2 })
    for (const value of [null, 'x', [], { version: 0, facts: {} }, { version: 1 }, { version: 1, facts: [] }, { version: 1, facts: {}, extra: 1 }, { version: 1, facts: { other: {} } }]) {
      expect(parsePortablePresentation(value)).toEqual({ status: 'malformed' })
    }
  })

  it('drops every entry of a panel with one unreadable layer, and keeps other panels', () => {
    const read = parsePortablePresentation({
      version: 1,
      facts: {
        focus: { 'music-1': { restore: { ...rect, w: -1 } }, 'notes-1': { restore: rect } },
        searchCollapse: { 'music-1': { restoreHeight: 720 } },
      },
      sizing: { 'music-1': { focusRestore: true }, 'notes-1': { current: rect } },
    })
    expect(read).toEqual({
      status: 'valid',
      presentation: { version: 1, facts: { focus: { 'notes-1': { restore: rect } } }, sizing: { 'notes-1': { current: rect } } },
      problems: [{ kind: 'panel', panelId: 'music-1' }],
    })
  })

  it('keeps the facts when only the framing or one sizing entry is unreadable', () => {
    const read = parsePortablePresentation({ ...nested, sizing: { 'music-1': { focusRestore: 'yes' } }, framing: { region: { x: 0, y: 0, w: 0, h: 10 } } })
    expect(read).toMatchObject({ status: 'valid', presentation: { facts: nested.facts }, problems: [{ kind: 'sizing', panelId: 'music-1' }, { kind: 'framing' }] })
    expect((read as any).presentation.sizing).toBeUndefined()
    expect((read as any).presentation.framing).toBeUndefined()
    for (const framing of [{ region: { x: Infinity, y: 0, w: 1, h: 1 } }, { region: { x: 0, y: 0, w: 2e6, h: 1 } }, { region: { x: 0, y: 0, w: 1, h: 1, z: 1 } }, { other: 1 }]) {
      expect(parsePortablePresentation({ version: 1, facts: {}, framing })).toMatchObject({ problems: [{ kind: 'framing' }] })
    }
  })

  it('never lets an archive key name an inherited property', () => {
    for (const key of ['__proto__', 'constructor', 'prototype', 'has space', '']) {
      const value = JSON.parse(`{"version":1,"facts":{"focus":{${JSON.stringify(key)}:{"restore":${JSON.stringify(rect)}}}}}`)
      expect(parsePortablePresentation(value)).toEqual({ status: 'malformed' })
    }
    const sizing = JSON.parse(`{"version":1,"facts":{},"sizing":{"__proto__":{"focusRestore":true}}}`)
    const read = parsePortablePresentation(sizing)
    expect(read).toMatchObject({ status: 'valid', problems: [{ kind: 'sizing', panelId: '*' }] })
    expect(({} as any).focusRestore).toBeUndefined()
  })
})

describe('putting a received presentation under the new panel ids', () => {
  const rect = { x: 280, y: -300, w: 460, h: 720, rotation: 0 }
  const presentation = {
    version: 1 as const,
    facts: {
      fullScreen: { panelId: 'src-music', restore: { ...rect, w: 520 } },
      focus: { 'src-music': { restore: rect }, 'src-video-a': { restore: rect } },
      searchCollapse: { 'src-music': { restoreHeight: 720 } },
    },
    sizing: { 'src-music': { focusRestore: true as const }, 'src-video-b': { current: rect } },
    framing: { region: { x: 1, y: 2, w: 3, h: 4 } },
  }

  it('moves every reference by the exact map, panels of one type kept apart, and leaves the input alone', () => {
    const before = JSON.stringify(presentation)
    const map = new Map([['src-music', 'new-music'], ['src-video-a', 'new-video-a'], ['src-video-b', 'new-video-b']])
    const out = remapPortablePresentation(presentation, map)
    expect(out).toEqual({
      recovery: {
        version: 1,
        facts: {
          fullScreen: { panelId: 'new-music', restore: { ...rect, w: 520 } },
          focus: { 'new-music': { restore: rect }, 'new-video-a': { restore: rect } },
          searchCollapse: { 'new-music': { restoreHeight: 720 } },
        },
        provenance: { 'new-music': { focusRestore: true }, 'new-video-b': { current: rect } },
      },
      framing: { region: { x: 1, y: 2, w: 3, h: 4 } },
      unmapped: [],
    })
    expect(JSON.stringify(presentation)).toBe(before)
    out.recovery.facts.focus!['new-music'].restore.w = 1
    expect(presentation.facts.focus['src-music'].restore.w).toBe(460)
  })

  it('drops what belongs to a panel left out of the import (a second singleton), and never moves it to another panel', () => {
    const map = new Map([['src-music', 'new-music'], ['src-video-a', 'new-video-a']])
    const out = remapPortablePresentation(presentation, map)
    expect(out.unmapped).toEqual(['src-video-b'])
    expect(out.recovery.provenance).toEqual({ 'new-music': { focusRestore: true } })
    const none = remapPortablePresentation(presentation, new Map())
    expect(none.recovery).toEqual({ version: 1, facts: {} })
    expect(none.unmapped.sort()).toEqual(['src-music', 'src-video-a', 'src-video-b'])
  })

  it('is the identity for a board reopened under its own ids', () => {
    const ids = ['src-music', 'src-video-a', 'src-video-b']
    const out = remapPortablePresentation(presentation, new Map(ids.map((id) => [id, id])))
    expect(out.recovery.facts).toEqual(presentation.facts)
    expect(out.recovery.provenance).toEqual(presentation.sizing)
  })
})

describe('capturing a saved board\'s presentation for sharing', () => {
  it('takes the facts and sizing saved with the document, adds the framing, and reports a focus with nothing to undo it', () => {
    const { document, music: shape } = documentWith((shapes) => {
      const target = shapes.find((s) => s.props.panel.type === 'spotify')!
      target.props = { ...target.props, w: 520, h: 210, focusView: true }
    })
    const framing = { region: { x: 0, y: 0, w: 100, h: 100 } }
    const missing = captureSharedPresentation(document, { status: 'valid', recovery: { version: 1, facts: {} } }, framing)
    expect(missing).toEqual({ presentation: { version: 1, facts: {}, framing }, incomplete: [shape.props.panelId] })
    const restore = { x: 280, y: -300, w: 460, h: 720, rotation: 0 }
    const facts = { focus: { [shape.props.panelId]: { restore } } }
    const kept = captureSharedPresentation(document, { status: 'valid', recovery: { version: 1, facts, provenance: { [shape.props.panelId]: { focusRestore: true } } } })
    expect(kept).toEqual({ presentation: { version: 1, facts, sizing: { [shape.props.panelId]: { focusRestore: true } } }, incomplete: [] })
  })

  it('shares no presentation for a recovery it cannot read, and says which panels that leaves', () => {
    const { document, music: shape } = documentWith((shapes) => {
      const target = shapes.find((s) => s.props.panel.type === 'spotify')!
      target.props = { ...target.props, w: 520, h: 210, focusView: true }
    })
    expect(captureSharedPresentation(document, { status: 'unsupported-version', version: 7 })).toEqual({ incomplete: [shape.props.panelId], unreadable: true })
    expect(captureSharedPresentation(document, { status: 'malformed' })).toEqual({ incomplete: [shape.props.panelId], unreadable: true })
  })
})

// ------------------------------------------------ composition protection

describe('protected composition in the local recovery (Policy B)', () => {
  const rect = { x: 280, y: -300, w: 460, h: 320, rotation: 0 }

  it('is read beside provenance, strictly, and absent means nothing protected', () => {
    const value = { version: 1, facts: {}, provenance: { 'music-1': { focusRestore: true } }, composition: { 'music-1': { current: rect, fullScreenRestore: true } } }
    expect(parseLocalPresentationRecovery(value)).toEqual({ status: 'valid', recovery: value })
    expect(parseLocalPresentationRecovery({ version: 1, facts: {} })).toEqual({ status: 'valid', recovery: { version: 1, facts: {} } })
    for (const composition of ['x', { 'music-1': { current: { x: 1 } } }, { 'music-1': { other: true } }, { 'music-1': { focusRestore: 'yes' } }]) {
      expect(parseLocalPresentationRecovery({ version: 1, facts: {}, composition })).toEqual({ status: 'malformed' })
    }
    expect(parseLocalPresentationRecovery(JSON.parse('{"version":1,"facts":{},"composition":{"__proto__":{"focusRestore":true}}}'))).toEqual({ status: 'malformed' })
  })

  it('is captured with the facts, for present panels only, and kept by validation only for panels whose facts fit', () => {
    const music = { panelId: 'music-1', type: 'spotify' as const, focusView: false, ...rect, visible: true }
    const captured = captureLocalPresentationRecovery({ status: 'valid', state: {} }, [music], {}, { 'music-1': { current: rect }, 'gone-1': { current: rect } })
    expect(captured).toEqual({ version: 1, facts: {}, composition: { 'music-1': { current: rect } } })
    const checked = validateRecoveryForPanels({ version: 1, facts: { focus: { 'music-1': { restore: rect } } }, composition: { 'music-1': { current: rect, focusRestore: true } } }, [music])
    // A focus entry for a panel not in focus view does not fit: the panel's protection goes with it.
    expect(checked).toMatchObject({ dropped: ['music-1'], composition: {} })
  })

  it('a received board protects each Music panel\'s rectangles, set by hand or not, except full screen\'s own and panels whose facts were dropped', () => {
    const { document, music: shape } = documentWith((shapes) => {
      const target = shapes.find((s) => s.props.panel.type === 'spotify')!
      target.props = { ...target.props, w: 520, h: 163, focusView: true }
    })
    const id = shape.props.panelId
    const current = rectOf(document.store[shape.id] as PanelShape)
    const facts = { focus: { [id]: { restore: rect } } }
    expect(protectReceivedComposition(document, { facts, provenance: {}, dropped: [] })).toEqual({ [id]: { current, focusRestore: true } })
    // Set by hand as well (R.2): still protected -- the mark set by hand stops the app's fitting; protection also keeps
    // playing music from reshaping the rectangle once given back. Both are kept.
    expect(protectReceivedComposition(document, { facts, provenance: { [id]: { focusRestore: true } }, dropped: [] })).toEqual({ [id]: { current, focusRestore: true } })
    expect(protectReceivedComposition(document, { facts, provenance: { [id]: { current, focusRestore: true } }, dropped: [] })).toEqual({ [id]: { current, focusRestore: true } })
    expect(protectReceivedComposition(document, { facts: {}, provenance: {}, dropped: [id] })).toEqual({})
    // In full screen (R.7): the window-filling rectangle is never protected; the ones beneath are, set by hand or not.
    const fullScreen = { fullScreen: { panelId: id, restore: big }, focus: { [id]: { restore: rect } } }
    expect(protectReceivedComposition(document, { facts: fullScreen, provenance: { [id]: { fullScreenRestore: true } }, dropped: [] })).toEqual({ [id]: { focusRestore: true, fullScreenRestore: true } })
    expect(protectReceivedComposition(document, { facts: { fullScreen: { panelId: id, restore: rect } }, provenance: {}, dropped: [] })).toEqual({ [id]: { fullScreenRestore: true } })
  })
})
