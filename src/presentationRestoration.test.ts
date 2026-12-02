import './test/setup'
import { describe, expect, it } from 'vitest'
import {
  checkRestorationState,
  enterFocusView,
  enterFullScreen,
  enterSearchCollapse,
  fullScreenMemoryFor,
  hydrateRestorationState,
  normaliseRestorationState,
  parseRestorationState,
  resolveFocusExit,
  resolveFullScreenExit,
  resolveOrdinaryGeometry,
  resolvePresentationExit,
  resolveSearchShow,
  restorationStatesEqual,
  withoutPanels,
  withoutStaleEntries,
  type PresentationRestorationState,
  type RestorablePanel,
} from './presentationRestoration'

// Shapes in the app's units: Music focus view is 520x210; ordinary minimum 320x260.
const notes: RestorablePanel = { panelId: 'notes-1', type: 'notes', focusView: false, x: -220, y: -300, w: 460, h: 720, rotation: 0, visible: true }
const music: RestorablePanel = { panelId: 'music-1', type: 'spotify', focusView: false, x: 280, y: -300, w: 460, h: 720, rotation: 0, visible: true }
const images: RestorablePanel = { panelId: 'images-1', type: 'slideshow', focusView: false, x: -720, y: -300, w: 460, h: 720, rotation: 0, visible: true }
const fullScreenRect = { x: -737, y: -397, w: 1493, h: 897, rotation: 0 }
const focusRect = { x: 280, y: -300, w: 520, h: 210, rotation: 0 }
const R = (panel: RestorablePanel) => ({ x: panel.x, y: panel.y, w: panel.w, h: panel.h, rotation: panel.rotation })
const at = (panel: RestorablePanel, rect: { x: number; y: number; w: number; h: number }, focusView = panel.focusView): RestorablePanel => ({ ...panel, ...rect, focusView })

describe('parsing stored restoration facts', () => {
  it('reads nothing stored as an empty, valid state', () => {
    expect(parseRestorationState(undefined)).toEqual({ status: 'valid', state: {} })
    expect(parseRestorationState({})).toEqual({ status: 'valid', state: {} })
  })

  it('reads full screen and focus entries', () => {
    const value = { fullScreen: { panelId: 'notes-1', restore: R(notes) }, focus: { 'music-1': { restore: R(music) } } }
    expect(parseRestorationState(value)).toEqual({ status: 'valid', state: value })
  })

  it('reports malformed values instead of repairing them', () => {
    for (const value of [
      null,
      [],
      { other: 1 },
      { fullScreen: { panelId: 'notes-1' } },
      { fullScreen: { panelId: '', restore: R(notes) } },
      { fullScreen: { panelId: 'notes-1', restore: { ...R(notes), w: Number.NaN } } },
      { fullScreen: { panelId: 'notes-1', restore: { x: 0, y: 0, w: 1, h: 1 } } },
      { fullScreen: { panelId: 'notes-1', restore: R(notes), extra: true } },
      { focus: { 'music-1': { restore: R(music), note: 'x' } } },
      { focus: [] },
    ]) {
      expect(parseRestorationState(value).status, JSON.stringify(value)).toBe('invalid')
    }
  })
})

describe('checking facts against the panels', () => {
  it('accepts a full-screen entry whose rectangle the panel can go back to', () => {
    expect(checkRestorationState({ fullScreen: { panelId: 'notes-1', restore: R(notes) } }, [at(notes, fullScreenRect)])).toEqual([])
  })

  it('reports an entry for a panel that is not on the page as stale', () => {
    expect(checkRestorationState({ fullScreen: { panelId: 'gone', restore: R(notes) } }, [notes])).toEqual([{ kind: 'stale', panelId: 'gone' }])
    expect(checkRestorationState({ focus: { gone: { restore: R(music) } } }, [music])).toEqual([{ kind: 'stale', panelId: 'gone' }])
  })

  it('judges a rectangle by the presentation it is going back to, not the current one', () => {
    const focused = at(music, focusRect, true)
    // Under full screen, a focused Music panel goes back to its focus-view size: 520x210 is fine there...
    expect(checkRestorationState({ fullScreen: { panelId: 'music-1', restore: focusRect } }, [at(focused, fullScreenRect, true)])).toEqual([])
    // ...and a focus entry going back to a Music height fitted to its player
    // (the search put away) may be below the hand-resizing minimum (Step 4).
    expect(checkRestorationState({ focus: { 'music-1': { restore: focusRect } } }, [focused])).toEqual([])
    // And an ordinary rectangle under full screen of an unfocused panel must meet the ordinary minimum.
    expect(checkRestorationState({ fullScreen: { panelId: 'notes-1', restore: { ...R(notes), w: 100 } } }, [at(notes, fullScreenRect)])).toEqual([{ kind: 'invalid-rect', panelId: 'notes-1', detail: 'below-minimum' }])
  })

  it('allows a focus entry only for a focus view that resizes, while it is on', () => {
    expect(checkRestorationState({ focus: { 'images-1': { restore: R(images) } } }, [at(images, R(images), true)])).toEqual([{ kind: 'focus-not-resizing', panelId: 'images-1' }])
    expect(checkRestorationState({ focus: { 'music-1': { restore: R(music) } } }, [music])).toEqual([{ kind: 'focus-not-active', panelId: 'music-1' }])
  })
})

describe('pure state changes', () => {
  it('drops one panel without touching another', () => {
    const state: PresentationRestorationState = { fullScreen: { panelId: 'notes-1', restore: R(notes) }, focus: { 'music-1': { restore: R(music) } } }
    expect(withoutPanels(state, ['notes-1'])).toEqual({ focus: { 'music-1': { restore: R(music) } } })
    expect(withoutPanels(state, ['music-1'])).toEqual({ fullScreen: { panelId: 'notes-1', restore: R(notes) } })
    expect(withoutPanels(state, ['notes-1', 'music-1'])).toEqual({})
  })

  it('drops entries for panels no longer on the page', () => {
    const state: PresentationRestorationState = { fullScreen: { panelId: 'gone', restore: R(notes) }, focus: { 'music-1': { restore: R(music) } } }
    expect(withoutStaleEntries(state, [music])).toEqual({ focus: { 'music-1': { restore: R(music) } } })
  })

  it('treats an empty focus map and no focus map as the same state', () => {
    expect(normaliseRestorationState({ focus: {} })).toEqual({})
    expect(restorationStatesEqual({ focus: {} }, {})).toBe(true)
    expect(restorationStatesEqual({ fullScreen: { panelId: 'notes-1', restore: R(notes) } }, {})).toBe(false)
  })

  it('remembers where a panel was when it goes full screen, one panel at a time', () => {
    const entered = enterFullScreen({}, notes)
    expect(entered).toEqual({ status: 'ok', state: { fullScreen: { panelId: 'notes-1', restore: R(notes) } }, focusView: false })
    if (entered.status !== 'ok') return
    expect(enterFullScreen(entered.state, notes)).toEqual({ status: 'already-active' })
    expect(enterFullScreen(entered.state, images)).toEqual({ status: 'other-panel-full-screen', panelId: 'notes-1' })
  })

  it('remembers where Music was when its focus view resizes it; other focus views remember nothing', () => {
    expect(enterFocusView({}, music)).toEqual({ status: 'ok', state: { focus: { 'music-1': { restore: R(music) } } }, focusView: true })
    expect(enterFocusView({}, images)).toEqual({ status: 'focus-does-not-resize' })
  })

  it('entering focus view from full screen ends full screen and keeps the rectangle from before it', () => {
    const fullScreen: PresentationRestorationState = { fullScreen: { panelId: 'music-1', restore: R(music) } }
    expect(enterFocusView(fullScreen, at(music, fullScreenRect))).toEqual({ status: 'ok', state: { focus: { 'music-1': { restore: R(music) } } }, focusView: true })
  })
})

describe('resolving the way back', () => {
  it('leaves full screen to the remembered rectangle', () => {
    const state: PresentationRestorationState = { fullScreen: { panelId: 'notes-1', restore: R(notes) } }
    expect(resolveFullScreenExit(state, at(notes, fullScreenRect))).toEqual({ status: 'resolved', rect: R(notes), focusView: false, state: {} })
    expect(resolveFullScreenExit({}, notes)).toEqual({ status: 'not-active' })
  })

  it('leaves focus view to the remembered rectangle', () => {
    const state: PresentationRestorationState = { focus: { 'music-1': { restore: R(music) } } }
    expect(resolveFocusExit(state, at(music, focusRect, true))).toEqual({ status: 'resolved', rect: R(music), focusView: false, state: {} })
  })

  it('a focus view that does not resize leaves the rectangle as it is', () => {
    expect(resolveFocusExit({}, at(images, R(images), true))).toEqual({ status: 'resolved', rect: R(images), focusView: false, state: {} })
  })

  it('reports a resizing focus view with no remembered rectangle as missing, never inventing one', () => {
    expect(resolveFocusExit({}, at(music, focusRect, true))).toEqual({ status: 'missing', partial: null })
    expect(resolveOrdinaryGeometry({}, at(music, focusRect, true))).toEqual({ status: 'missing', partial: null })
  })

  it('focus view then full screen: full screen comes off first, then focus view, back to the ordinary rectangle', () => {
    // R -> focus F -> full screen S
    const focused = enterFocusView({}, music)
    if (focused.status !== 'ok') throw new Error('focus')
    const inFocus = at(music, focusRect, true)
    const fullScreen = enterFullScreen(focused.state, inFocus)
    if (fullScreen.status !== 'ok') throw new Error('full screen')
    expect(fullScreen.state).toEqual({ fullScreen: { panelId: 'music-1', restore: focusRect }, focus: { 'music-1': { restore: R(music) } } })
    expect(checkRestorationState(fullScreen.state, [at(music, fullScreenRect, true)])).toEqual([])
    const inFullScreen = at(music, fullScreenRect, true)
    // Leaving focus view while full screen is on top is not a single step.
    expect(resolveFocusExit(fullScreen.state, inFullScreen)).toEqual({ status: 'full-screen-on-top' })
    // Leaving full screen gives back the focus view, still remembering R beneath it.
    const exitFullScreen = resolveFullScreenExit(fullScreen.state, inFullScreen)
    expect(exitFullScreen).toEqual({ status: 'resolved', rect: focusRect, focusView: true, state: { focus: { 'music-1': { restore: R(music) } } } })
    // Then leaving focus view gives back R.
    if (exitFullScreen.status !== 'resolved') return
    expect(resolveFocusExit(exitFullScreen.state, at(music, focusRect, true))).toEqual({ status: 'resolved', rect: R(music), focusView: false, state: {} })
    // The ordinary rectangle, in one resolution: R.
    expect(resolveOrdinaryGeometry(fullScreen.state, inFullScreen)).toEqual({ status: 'resolved', rect: R(music), focusView: false, state: {} })
  })

  it('full screen over a focus view with no remembered rectangle undoes what it can and says what is missing', () => {
    const state: PresentationRestorationState = { fullScreen: { panelId: 'music-1', restore: focusRect } }
    expect(resolveOrdinaryGeometry(state, at(music, fullScreenRect, true))).toEqual({ status: 'missing', partial: { rect: focusRect, state: {} } })
  })

  it('an ordinary panel resolves to nothing to undo; another panel\'s entries are kept', () => {
    const state: PresentationRestorationState = { focus: { 'music-1': { restore: R(music) } } }
    expect(resolveOrdinaryGeometry(state, notes)).toEqual({ status: 'not-active' })
    const other: PresentationRestorationState = { fullScreen: { panelId: 'notes-1', restore: R(notes) }, focus: { 'music-1': { restore: R(music) } } }
    expect(resolveFullScreenExit(other, at(notes, fullScreenRect))).toMatchObject({ state: { focus: { 'music-1': { restore: R(music) } } } })
  })
})

describe('browser memory', () => {
  const memory = { panelId: 'notes-1', restore: { panelId: 'notes-1', x: -220, y: -300, w: 460, h: 720, rotation: 0 } }

  it('turns existing full-screen memory into restoration facts', () => {
    expect(hydrateRestorationState(memory, [at(notes, fullScreenRect)])).toEqual({ status: 'hydrated', state: { fullScreen: { panelId: 'notes-1', restore: R(notes) } } })
  })

  it('accepts memory written before rotation was recorded', () => {
    const { rotation: _rotation, ...withoutRotation } = memory.restore
    expect(hydrateRestorationState({ ...memory, restore: withoutRotation }, [at(notes, fullScreenRect)]).status).toBe('hydrated')
  })

  it('discards memory for a panel the board no longer has, or a rectangle the panel cannot have', () => {
    expect(hydrateRestorationState(memory, [music])).toEqual({ status: 'discarded', state: {}, reason: 'panel-missing' })
    expect(hydrateRestorationState({ ...memory, restore: { ...memory.restore, w: 50 } }, [at(notes, fullScreenRect)])).toEqual({ status: 'discarded', state: {}, reason: 'invalid-rect' })
    expect(hydrateRestorationState(null, [notes])).toEqual({ status: 'none', state: {} })
    // A hidden panel is never full screen: memory naming one is left over from a refused removal.
    expect(hydrateRestorationState(memory, [{ ...at(notes, R(notes)), visible: false }])).toEqual({ status: 'discarded', state: {}, reason: 'panel-hidden' })
  })

  it('projects only full screen, in the existing memory format', () => {
    expect(fullScreenMemoryFor({ fullScreen: { panelId: 'notes-1', restore: R(notes) }, focus: { 'music-1': { restore: R(music) } } })).toEqual(memory)
    expect(fullScreenMemoryFor({ focus: { 'music-1': { restore: R(music) } } })).toBeNull()
  })
})

describe('values that must not slip through', () => {
  it('refuses a focus key that would change the map instead of adding an entry', () => {
    const value = JSON.parse(`{"focus":{"__proto__":{"restore":{"x":0,"y":0,"w":460,"h":720,"rotation":0}}}}`)
    expect(Object.keys(value.focus)).toEqual(['__proto__'])
    expect(parseRestorationState(value)).toEqual({ status: 'invalid', problems: [{ kind: 'malformed', detail: 'focus.__proto__' }] })
  })

  it('keeps every valid focus key as an entry of the map', () => {
    const read = parseRestorationState({ focus: { 'music-1': { restore: R(music) } } })
    expect(read.status === 'valid' && Object.keys(read.state.focus ?? {})).toEqual(['music-1'])
  })

  // Full screen and focus view keep a rotated panel's rotation and give it back
  // exactly (the unmodified app does, verified before Step 3), so a rotated
  // rectangle is one that can be given back. Layout changes refuse rotated
  // panels separately, in arrangement mode.
  it('accepts a rotated rectangle, which full screen gives back exactly', () => {
    const rotated = { ...at(notes, fullScreenRect), rotation: 0.3 }
    expect(checkRestorationState({ fullScreen: { panelId: 'notes-1', restore: { ...R(notes), rotation: 0.3 } } }, [rotated])).toEqual([])
  })

  it('discards browser memory whose rotation is not a number, and keeps a rotated one', () => {
    const base = { panelId: 'notes-1', restore: { panelId: 'notes-1', x: -220, y: -300, w: 460, h: 720 } }
    const asString = { ...base, restore: { ...base.restore, rotation: '0' as unknown as number } }
    const tilted = { ...base, restore: { ...base.restore, rotation: 0.3 } }
    expect(hydrateRestorationState(asString, [at(notes, fullScreenRect)])).toEqual({ status: 'discarded', state: {}, reason: 'invalid-rect' })
    expect(hydrateRestorationState(tilted, [{ ...at(notes, fullScreenRect), rotation: 0.3 }])).toEqual({ status: 'hydrated', state: { fullScreen: { panelId: 'notes-1', restore: { ...R(notes), rotation: 0.3 } } } })
    expect(hydrateRestorationState(base, [at(notes, fullScreenRect)]).status).toBe('hydrated')
  })
})

describe('search put away (Step 4)', () => {
  const tall = { ...music, h: 720 }
  const collapsed = { ...music, h: 320 }
  it('parses and checks a search-collapse entry; malformed ones are reported, never repaired', () => {
    expect(parseRestorationState({ searchCollapse: { 'music-1': { restoreHeight: 720 } } })).toEqual({ status: 'valid', state: { searchCollapse: { 'music-1': { restoreHeight: 720 } } } })
    for (const bad of [{ searchCollapse: 3 }, { searchCollapse: { 'music-1': { restoreHeight: 'tall' } } }, { searchCollapse: { 'music-1': { restoreHeight: 0 } } }, { searchCollapse: { 'music-1': { restoreHeight: 720, extra: 1 } } }]) {
      expect(parseRestorationState(bad).status).toBe('invalid')
    }
    expect(checkRestorationState({ searchCollapse: { 'notes-1': { restoreHeight: 720 } } }, [notes])).toEqual([{ kind: 'search-collapse-not-music', panelId: 'notes-1' }])
    expect(checkRestorationState({ searchCollapse: { 'music-1': { restoreHeight: 100 } } }, [music])).toEqual([{ kind: 'invalid-rect', panelId: 'music-1', detail: 'below-minimum' }])
    expect(checkRestorationState({ searchCollapse: { gone: { restoreHeight: 720 } } }, [music])).toEqual([{ kind: 'stale', panelId: 'gone' }])
    expect(withoutStaleEntries({ searchCollapse: { gone: { restoreHeight: 720 } } }, [music])).toEqual({})
    expect(withoutPanels({ searchCollapse: { 'music-1': { restoreHeight: 720 } } }, ['music-1'])).toEqual({})
    expect(normaliseRestorationState({ searchCollapse: {} })).toEqual({})
  })

  it('remembers the height with the search, or under full screen the height full screen gives back', () => {
    expect(enterSearchCollapse({}, tall)).toEqual({ status: 'ok', state: { searchCollapse: { 'music-1': { restoreHeight: 720 } } } })
    expect(enterSearchCollapse({ fullScreen: { panelId: 'music-1', restore: R(tall) } }, at(tall, fullScreenRect))).toMatchObject({ state: { searchCollapse: { 'music-1': { restoreHeight: 720 } } } })
    expect(enterSearchCollapse({ searchCollapse: { 'music-1': { restoreHeight: 720 } } }, collapsed)).toEqual({ status: 'already-active' })
    expect(enterSearchCollapse({}, { ...tall, focusView: true })).toEqual({ status: 'not-applicable' })
    expect(enterSearchCollapse({}, notes)).toEqual({ status: 'not-applicable' })
  })

  it('showing gives back the larger height; under full screen the rectangle it gives back gets it', () => {
    const state = { searchCollapse: { 'music-1': { restoreHeight: 720 } } }
    expect(resolveSearchShow(state, collapsed)).toEqual({ status: 'resolved', rect: { ...R(collapsed), h: 720 }, state: {} })
    expect(resolveSearchShow(state, { ...collapsed, h: 800 })).toMatchObject({ rect: { h: 800 } })
    const underFull = { ...state, fullScreen: { panelId: 'music-1', restore: R(collapsed) } }
    expect(resolveSearchShow(underFull, at(collapsed, fullScreenRect))).toEqual({ status: 'resolved', rect: R(at(collapsed, fullScreenRect)), state: { fullScreen: { panelId: 'music-1', restore: { ...R(collapsed), h: 720 } } } })
    expect(resolveSearchShow(state, { ...collapsed, focusView: true })).toEqual({ status: 'focus-on-top' })
    expect(resolveSearchShow({}, collapsed)).toEqual({ status: 'not-active' })
  })

  it('ordinary geometry goes through full screen, focus view and the collapsed search; leaving focus keeps the collapse', () => {
    const C = R(collapsed)
    const F = { x: 280, y: -300, w: 520, h: 163, rotation: 0 }
    const state = { searchCollapse: { 'music-1': { restoreHeight: 720 } }, focus: { 'music-1': { restore: C } }, fullScreen: { panelId: 'music-1', restore: F } }
    const full = at({ ...music, focusView: true }, fullScreenRect, true)
    expect(resolveOrdinaryGeometry(state, full)).toEqual({ status: 'resolved', rect: { ...C, h: 720 }, focusView: false, state: {} })
    expect(resolvePresentationExit(state, full)).toEqual({ status: 'resolved', rect: C, focusView: false, state: { searchCollapse: { 'music-1': { restoreHeight: 720 } } } })
    // A collapsed panel enlarged by hand keeps its height (the show rule).
    expect(resolveOrdinaryGeometry({ searchCollapse: { 'music-1': { restoreHeight: 720 } } }, { ...music, h: 800 })).toMatchObject({ rect: { h: 800 } })
    // Missing focus memory is reported, not invented.
    expect(resolveOrdinaryGeometry({ searchCollapse: { 'music-1': { restoreHeight: 720 } } }, { ...music, focusView: true, h: 163, w: 520 }).status).toBe('missing')
  })
})
