import './test/setup'
import { describe, expect, it } from 'vitest'
import type { IndexKey, TLShapeId } from 'tldraw'
import { planClearMusic, planFocusToggle, planFullScreenToggle, planHide, planHideSearch, planResetLayout, planRestoreDefault, planShow, planShowSearch, planStartingExpansion, type CommandInputs, type CommandPanel } from './presentationCommands'
import type { PresentationRestorationState } from './presentationRestoration'

// The planners are pure: these check what each command would publish, and
// that a refused command plans nothing. The browser tests
// (presentation-integration.spec.ts) check the same commands end to end.

const panel = (panelId: string, type: CommandPanel['type'], x: number, extra: Partial<CommandPanel> = {}): CommandPanel => ({
  panelId, type, focusView: false, x, y: -300, w: 460, h: 720, rotation: 0, visible: true,
  shapeId: `shape:${panelId}` as TLShapeId, onPage: true, frontIndex: 'a9' as IndexKey, ...extra,
})
const notes = panel('notes-1', 'notes', -220)
const music = panel('music-1', 'spotify', 280, { h: 280 })
const images = panel('images-1', 'slideshow', -720)
const window = { x: -737, y: -397, w: 1493, h: 897 }
const viewport = { minX: -800, maxX: 800, inset: 12 }
const inputs = (state: PresentationRestorationState, panels: CommandPanel[] = [notes, music, images]): CommandInputs => ({ facts: { status: 'valid', state }, panels })
const R = (p: CommandPanel) => ({ x: p.x, y: p.y, w: p.w, h: p.h, rotation: p.rotation })

describe('full screen', () => {
  it('on: remembers the rectangle, takes the window and comes to the front', () => {
    expect(planFullScreenToggle(inputs({}), 'notes-1', window)).toEqual({
      status: 'ready', name: 'expand panel', options: { mode: 'presentation' },
      changes: [{ panelId: 'notes-1', ...window, index: 'a9' }],
      meta: { fullScreen: { panelId: 'notes-1', restore: R(notes) } },
    })
  })

  it('off: back to the remembered rectangle, rotation included', () => {
    const tilted = panel('notes-1', 'notes', -220, { ...window, rotation: 0.3 })
    const plan = planFullScreenToggle(inputs({ fullScreen: { panelId: 'notes-1', restore: { ...R(notes), rotation: 0.3 } } }, [tilted, music]), 'notes-1', window)
    expect(plan).toMatchObject({ status: 'ready', changes: [{ panelId: 'notes-1', ...R(notes), rotation: 0.3 }], meta: {} })
  })

  it('on another panel: the first goes back and the second expands, in one change', () => {
    const expanded = panel('notes-1', 'notes', window.x, { ...window, frontIndex: undefined })
    const plan = planFullScreenToggle(inputs({ fullScreen: { panelId: 'notes-1', restore: R(notes) } }, [expanded, music, images]), 'images-1', window)
    expect(plan).toMatchObject({
      status: 'ready',
      changes: [{ panelId: 'notes-1', ...R(notes) }, { panelId: 'images-1', ...window, index: 'a9' }],
      meta: { fullScreen: { panelId: 'images-1', restore: R(images) } },
    })
  })

  it('plans the switch as one change, so a first panel that cannot go back stops the whole switch at publication', () => {
    // The planner hands back the remembered rectangle as it is; publication checks every
    // record in the change together (see the browser test), so an unusable one refuses both.
    const expanded = panel('notes-1', 'notes', window.x, { ...window })
    const plan = planFullScreenToggle(inputs({ fullScreen: { panelId: 'notes-1', restore: { ...R(notes), w: 10 } } }, [expanded, images]), 'images-1', window)
    expect(plan).toMatchObject({ status: 'ready', changes: [{ panelId: 'notes-1', w: 10 }, { panelId: 'images-1' }] })
  })

  it('refuses hidden, grouped, missing panels and malformed facts', () => {
    expect(planFullScreenToggle(inputs({}, [{ ...notes, visible: false }]), 'notes-1', window)).toEqual({ status: 'refused', reason: 'hidden' })
    expect(planFullScreenToggle(inputs({}, [{ ...notes, onPage: false }]), 'notes-1', window)).toEqual({ status: 'refused', reason: 'nested' })
    // Hide and Show write only visibility, lock and stacking, so a grouped panel can be hidden and shown (Step 6C);
    // hiding a grouped panel that is full screen would write a rectangle, and is refused.
    expect(planHide(inputs({}, [{ ...notes, onPage: false }]), 'notes-1')).toMatchObject({ status: 'ready', changes: [{ panelId: 'notes-1', visible: false }], meta: undefined })
    expect(planShow(inputs({}, [{ ...notes, onPage: false, visible: false }]), 'notes-1')).toMatchObject({ status: 'ready', changes: [{ panelId: 'notes-1', visible: true }] })
    expect(planHide(inputs({ fullScreen: { panelId: 'notes-1', restore: R(notes) } }, [{ ...notes, onPage: false }]), 'notes-1')).toEqual({ status: 'refused', reason: 'nested' })
    expect(planFullScreenToggle(inputs({}), 'nope', window)).toEqual({ status: 'refused', reason: 'missing-panel' })
    expect(planFullScreenToggle({ facts: { status: 'invalid', problems: [] }, panels: [notes] }, 'notes-1', window)).toEqual({ status: 'refused', reason: 'invalid-restoration-state' })
  })

  it('refuses every ordinary command when the facts as a whole are malformed; only Reset layout goes ahead', () => {
    const malformed: CommandInputs = { facts: { status: 'invalid', problems: [] }, panels: [notes, { ...music, focusView: true }, images, { ...panel('video-1', 'video', 900), visible: false }] }
    const refusal = { status: 'refused', reason: 'invalid-restoration-state' }
    expect(planFullScreenToggle(malformed, 'notes-1', window)).toEqual(refusal)
    expect(planFocusToggle(malformed, 'music-1', viewport)).toEqual(refusal)
    expect(planFocusToggle(malformed, 'images-1', viewport)).toEqual(refusal)
    expect(planRestoreDefault(malformed, 'notes-1', 'canonical')).toEqual(refusal)
    expect(planRestoreDefault(malformed, 'music-1', 'in-place')).toEqual(refusal)
    expect(planHide(malformed, 'notes-1')).toEqual(refusal)
    expect(planShow(malformed, 'video-1')).toEqual(refusal)
    expect(planResetLayout(malformed)).toMatchObject({ status: 'ready', meta: null })
  })

  it('does not refuse because of an unrelated dormant entry', () => {
    const dormant = { fullScreen: { panelId: 'gone', restore: R(notes) } }
    expect(planRestoreDefault(inputs(dormant), 'images-1', 'canonical')).toMatchObject({ status: 'ready', meta: {} })
    expect(planShow(inputs(dormant, [{ ...images, visible: false }]), 'images-1')).toMatchObject({ status: 'ready' })
  })

  it('drops a deleted panel’s dormant entry as part of the change', () => {
    const plan = planFullScreenToggle(inputs({ fullScreen: { panelId: 'gone', restore: R(notes) }, focus: { gone: { restore: R(music) } } }), 'notes-1', window)
    expect(plan).toMatchObject({ status: 'ready', meta: { fullScreen: { panelId: 'notes-1', restore: R(notes) } } })
    expect((plan as { meta: object }).meta).not.toHaveProperty('focus')
  })
})

describe('focus view', () => {
  it('Music on: remembers, takes 520x210 in view and comes to the front', () => {
    const nearEdge = panel('music-1', 'spotify', 500, { h: 280 })
    expect(planFocusToggle(inputs({}, [nearEdge]), 'music-1', viewport)).toMatchObject({
      status: 'ready', changes: [{ panelId: 'music-1', x: 800 - 12 - 520, y: -300, w: 520, h: 210, focusView: true, index: 'a9' }],
      meta: { focus: { 'music-1': { restore: R(nearEdge) } } },
    })
  })

  it('Music off while full screen is on top leaves both', () => {
    const expanded = panel('music-1', 'spotify', window.x, { ...window, focusView: true })
    const focused = { x: 280, y: -300, w: 520, h: 210, rotation: 0 }
    const plan = planFocusToggle(inputs({ fullScreen: { panelId: 'music-1', restore: focused }, focus: { 'music-1': { restore: R(music) } } }, [expanded]), 'music-1', viewport)
    expect(plan).toMatchObject({ status: 'ready', changes: [{ panelId: 'music-1', ...R(music), focusView: false }], meta: {} })
  })

  it('Music off without a remembered rectangle: default size where it stands', () => {
    const focused = panel('music-1', 'spotify', 100, { w: 520, h: 210, focusView: true })
    expect(planFocusToggle(inputs({}, [focused]), 'music-1', viewport)).toMatchObject({
      status: 'ready', changes: [{ panelId: 'music-1', x: 100, y: -300, w: 460, h: 720, focusView: false }], meta: {},
    })
  })

  it('Images only switches the view and leaves the facts alone', () => {
    expect(planFocusToggle(inputs({ fullScreen: { panelId: 'images-1', restore: R(images) } }), 'images-1', viewport)).toEqual({
      status: 'ready', name: 'enter focus view', changes: [{ panelId: 'images-1', focusView: true }], meta: undefined, options: { mode: 'presentation' },
    })
  })
})

describe('restore, reset, hide and show', () => {
  it('restoring a default size clears only that panel’s facts', () => {
    const state = { fullScreen: { panelId: 'notes-1', restore: R(notes) }, focus: { 'music-1': { restore: R(music) } } }
    expect(planRestoreDefault(inputs(state), 'images-1', 'in-place')).toMatchObject({ changes: [{ panelId: 'images-1', x: -720, y: -300, w: 460, h: 720, focusView: false }], meta: state })
    expect(planRestoreDefault(inputs(state), 'music-1', 'canonical')).toMatchObject({ meta: { fullScreen: state.fullScreen } })
    // A default size is the person's new size: a received composition is not carried onto it (section R.3).
    expect(planRestoreDefault(inputs(state), 'music-1', 'canonical')).toMatchObject({ releasesComposition: true })
    expect(planRestoreDefault(inputs(state), 'images-1', 'in-place')).toMatchObject({ releasesComposition: true })
    expect(planResetLayout(inputs(state))).toMatchObject({ releasesComposition: true })
  })

  it('resetting the layout clears all facts, selection and rotation, in reset mode', () => {
    const plan = planResetLayout({ facts: { status: 'invalid', problems: [] }, panels: [{ ...notes, rotation: 0.3, visible: false }] })
    expect(plan).toMatchObject({ meta: null, options: { mode: 'reset', selectedShapeIds: [] }, changes: [{ panelId: 'notes-1', rotation: 0, visible: true, focusView: false }] })
  })

  it('hiding the full-screen panel ends full screen; hiding another keeps the facts', () => {
    const expanded = panel('notes-1', 'notes', window.x, { ...window })
    const state = { fullScreen: { panelId: 'notes-1', restore: R(notes) } }
    expect(planHide(inputs(state, [expanded, music]), 'notes-1')).toMatchObject({ changes: [{ panelId: 'notes-1', ...R(notes), visible: false }], meta: {}, options: { selectedShapeIds: [] } })
    expect(planHide(inputs(state, [expanded, music]), 'music-1')).toMatchObject({ changes: [{ panelId: 'music-1', visible: false }], meta: undefined })
  })

  it('showing a panel brings it to the front', () => {
    expect(planShow(inputs({}, [{ ...notes, visible: false }]), 'notes-1')).toMatchObject({ changes: [{ panelId: 'notes-1', visible: true, index: 'a9' }] })
  })
})

describe('Music search, expansion and clearing (Step 4)', () => {
  const tall = panel('music-1', 'spotify', 280)
  const collapsed = panel('music-1', 'spotify', 280, { h: 320 })
  const entry = { searchCollapse: { 'music-1': { restoreHeight: 720 } } }

  it('hide search is the fact alone (its fitted height is measured into the same step); already hidden is no change', () => {
    expect(planHideSearch(inputs({}, [tall]), 'music-1')).toEqual({ status: 'ready', name: 'hide search', changes: [], meta: entry, options: { mode: 'presentation' } })
    expect(planHideSearch(inputs(entry, [collapsed]), 'music-1')).toMatchObject({ changes: [], meta: entry })
    expect(planHideSearch(inputs({}, [{ ...tall, focusView: true }]), 'music-1')).toEqual({ status: 'refused', reason: 'not-applicable' })
    expect(planHideSearch(inputs({}, [notes]), 'notes-1')).toEqual({ status: 'refused', reason: 'not-applicable' })
  })

  it('show search gives back the larger height in one step; under full screen, to the rectangle it gives back', () => {
    expect(planShowSearch(inputs(entry, [collapsed]), 'music-1')).toMatchObject({ changes: [{ panelId: 'music-1', h: 720 }], meta: {} })
    // Already tall enough: the height is written unchanged, so the step releases a received composition
    // the same way whether or not the panel grows (section R.4).
    expect(planShowSearch(inputs(entry, [{ ...collapsed, h: 800 }]), 'music-1')).toMatchObject({ changes: [{ panelId: 'music-1', h: 800 }], meta: {}, releasesComposition: true })
    const full = panel('music-1', 'spotify', window.x, { ...window })
    expect(planShowSearch(inputs({ ...entry, fullScreen: { panelId: 'music-1', restore: R(collapsed) } }, [full]), 'music-1')).toMatchObject({ changes: [{ panelId: 'music-1', h: window.h }], meta: { fullScreen: { panelId: 'music-1', restore: { ...R(collapsed), h: 720 } } }, releasesComposition: true })
    expect(planShowSearch(inputs({}, [collapsed]), 'music-1')).toEqual({ status: 'refused', reason: 'not-applicable' })
  })

  it('leaving focus view goes back to the collapsed panel, collapse kept', () => {
    const focused = panel('music-1', 'spotify', 280, { w: 520, h: 163, focusView: true })
    const state = { ...entry, focus: { 'music-1': { restore: R(collapsed) } } }
    expect(planFocusToggle(inputs(state, [focused]), 'music-1', viewport)).toMatchObject({ changes: [{ ...R(collapsed), focusView: false }], meta: entry })
  })

  it('first use grows a panel still at its starting height, as its own step; otherwise nothing', () => {
    const short = panel('music-1', 'spotify', 280, { h: 280 })
    expect(planStartingExpansion(inputs({}, [short]), 'music-1', 280, 720)).toMatchObject({ status: 'ready', changes: [{ panelId: 'music-1', h: 720 }] })
    expect(planStartingExpansion(inputs({}, [tall]), 'music-1', 280, 720)).toEqual({ status: 'refused', reason: 'not-applicable' })
    expect(planStartingExpansion(inputs({}, [{ ...short, focusView: true }]), 'music-1', 280, 720)).toEqual({ status: 'refused', reason: 'not-applicable' })
  })

  it('clearing the music ends a collapsed search in the same change', () => {
    const cleared = { type: 'spotify', config: { playlist: { id: null, uri: null, name: null, url: null }, track: null } } as never
    expect(planClearMusic(inputs(entry, [collapsed]), 'music-1', cleared)).toMatchObject({ changes: [{ panelId: 'music-1', panel: cleared, h: 720 }], meta: {} })
    expect(planClearMusic(inputs({}, [tall]), 'music-1', cleared)).toMatchObject({ changes: [{ panelId: 'music-1', panel: cleared }], meta: {} })
  })

  it('malformed facts refuse every new command', () => {
    const malformed: CommandInputs = { facts: { status: 'invalid', problems: [] }, panels: [collapsed] }
    for (const plan of [planHideSearch(malformed, 'music-1'), planShowSearch(malformed, 'music-1'), planStartingExpansion(malformed, 'music-1', 280, 720), planClearMusic(malformed, 'music-1', {} as never)]) {
      expect(plan).toEqual({ status: 'refused', reason: 'invalid-restoration-state' })
    }
  })
})
