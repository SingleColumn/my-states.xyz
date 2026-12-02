import './test/setup'
import type { TLStoreSnapshot } from 'tldraw'
import { describe, expect, it } from 'vitest'
import { documentFromDraft } from './panelStore'
import {
  captureLocalPresentationRecovery,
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
    expect(result).toEqual({ facts, provenance: {}, dropped: [], unreadable: false })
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
