import { react, useValue, type Editor, type JsonObject } from 'tldraw'
import { forgetFullScreen, readFullScreen, rememberFullScreen, type FullScreenMemory } from './fullScreenMemory'
import { checkPanelGeometry, getPanelFocusViewSize, getPanelMinimumSize } from './panelLayout'
import type { PanelShape } from './panelShapeSchema'
import { isPanelShape } from './panelStore'
import { canSaveCanvas } from './canvasSafety'
import type { PanelType } from './types'
import { deepEqual } from './utils'

/**
 * What it takes to undo a panel's temporary presentation: the rectangle it
 * goes back to when full screen or focus view is left.
 *
 * The panel's current rectangle lives on its tldraw shape. This holds only
 * what the shape cannot: where the panel was before. It is kept in the page's
 * session state (`instance_page_state.meta`, under PRESENTATION_META_KEY) so
 * that a change of presentation and the memory of where to go back to are
 * one record change, undone and redone together by tldraw's own history.
 *
 * Session state is not saved with the board and is wiped whenever a board is
 * opened (tldraw's loadSnapshot rebuilds the page state from scratch). The one
 * fact that should survive a reload -- which panel was full screen and its
 * earlier rectangle -- is projected into the browser's existing full-screen
 * memory (fullScreenMemory.ts) and read back when the board is opened.
 *
 * Entries are keyed by the panel's own id (`panelId`), the id the app's panel
 * commands and the browser memory already use.
 *
 * Three treatments exist, stacked in one fixed order (lowest first):
 *  - Music's search put away ("search collapse"): the panel is fitted to its
 *    player, and the height it had with the search is remembered. Only the
 *    height changes, so only a height is kept. The entry being there is what
 *    puts the search away; there is no separate flag;
 *  - focus view that resizes the panel (Music only; other focus views change
 *    nothing on the shape, so there is nothing to remember);
 *  - full screen, for one panel at a time.
 *  Full screen may sit on a focus view or on a collapsed search; a focus view
 *  may sit on a collapsed search. Entering focus view from full screen ends
 *  full screen and remembers the size from before it.
 *
 * The transitions and resolvers above the editor-reading section are pure.
 * Nothing here makes undo steps: changes are handed to
 * presentationPublication.ts with the shape changes they belong with.
 */

/** The key under the page state's `meta` that this app's presentation facts live in. */
export const PRESENTATION_META_KEY = 'myStatesPresentation'

export interface RestoreRect {
  x: number
  y: number
  w: number
  h: number
  /** The existing browser memory includes the panel's rotation. */
  rotation: number
}

export interface PresentationRestorationState {
  /** The one panel shown full screen, and the rectangle it had before. */
  fullScreen?: { panelId: string; restore: RestoreRect }
  /** Panels in a resizing focus view, and the rectangle each had before. */
  focus?: Record<string, { restore: RestoreRect }>
  /**
   * Music panels whose search is put away, and the height each had with the
   * search showing. Only the height: putting the search away changes nothing
   * else on the shape.
   */
  searchCollapse?: Record<string, { restoreHeight: number }>
}

/** A panel as the functions below need to see it. */
export interface RestorablePanel {
  panelId: string
  type: PanelType
  focusView: boolean
  x: number
  y: number
  w: number
  h: number
  rotation: number
  /** A hidden panel is never the visible full-screen panel. */
  visible: boolean
}

export function restorablePanelFromShape(shape: PanelShape): RestorablePanel {
  return {
    panelId: shape.props.panelId,
    type: shape.props.panel.type,
    focusView: shape.props.focusView,
    x: shape.x,
    y: shape.y,
    w: shape.props.w,
    h: shape.props.h,
    rotation: shape.rotation,
    visible: shape.props.visible,
  }
}

const rectOf = (panel: RestorablePanel): RestoreRect => ({ x: panel.x, y: panel.y, w: panel.w, h: panel.h, rotation: panel.rotation })

/** Whether this kind of panel changes size in focus view (and so needs a rectangle remembered). */
export function focusViewResizes(type: PanelType): boolean {
  return getPanelFocusViewSize(type) !== null
}

// ---------------------------------------------------------------- validation

export type RestorationProblem =
  | { kind: 'malformed'; detail: string }
  | { kind: 'stale'; panelId: string }
  | { kind: 'invalid-rect'; panelId: string; detail: string }
  | { kind: 'focus-not-resizing'; panelId: string }
  | { kind: 'focus-not-active'; panelId: string }
  | { kind: 'search-collapse-not-music'; panelId: string }

export type RestorationRead =
  | { status: 'valid'; state: PresentationRestorationState }
  | { status: 'invalid'; problems: RestorationProblem[] }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseRect(value: unknown): RestoreRect | null {
  if (!isRecord(value)) return null
  const keys = Object.keys(value).sort().join(',')
  if (keys !== 'h,rotation,w,x,y') return null
  const { x, y, w, h, rotation } = value
  if (![x, y, w, h, rotation].every((n) => typeof n === 'number' && Number.isFinite(n))) return null
  return { x: x as number, y: y as number, w: w as number, h: h as number, rotation: rotation as number }
}

/**
 * Checks the shape of stored restoration facts, without any panels. Never
 * repairs: a value that is not exactly right is reported, not cleaned.
 */
export function parseRestorationState(value: unknown): RestorationRead {
  if (value === undefined) return { status: 'valid', state: {} }
  if (!isRecord(value)) return { status: 'invalid', problems: [{ kind: 'malformed', detail: 'not an object' }] }
  const problems: RestorationProblem[] = []
  for (const key of Object.keys(value)) {
    if (key !== 'fullScreen' && key !== 'focus' && key !== 'searchCollapse') problems.push({ kind: 'malformed', detail: `unknown field "${key}"` })
  }
  const state: PresentationRestorationState = {}
  if (value.fullScreen !== undefined) {
    const entry = value.fullScreen
    const restore = isRecord(entry) ? parseRect(entry.restore) : null
    if (!isRecord(entry) || typeof entry.panelId !== 'string' || !entry.panelId || !restore || Object.keys(entry).length !== 2) {
      problems.push({ kind: 'malformed', detail: 'fullScreen' })
    } else {
      state.fullScreen = { panelId: entry.panelId, restore }
    }
  }
  if (value.focus !== undefined) {
    if (!isRecord(value.focus)) {
      problems.push({ kind: 'malformed', detail: 'focus' })
    } else {
      const entries: Array<[string, { restore: RestoreRect }]> = []
      for (const [panelId, entry] of Object.entries(value.focus)) {
        const restore = isRecord(entry) ? parseRect(entry.restore) : null
        // "__proto__" is never a panel id (those are "panel-…"), and as a key
        // on a plain object it would change the object instead of adding an
        // entry, so the facts checked would differ from the facts stored.
        if (panelId === '__proto__' || !restore || !isRecord(entry) || Object.keys(entry).length !== 1) problems.push({ kind: 'malformed', detail: `focus.${panelId}` })
        else entries.push([panelId, { restore }])
      }
      // fromEntries makes every key an entry of the map, whatever its name.
      if (entries.length) state.focus = Object.fromEntries(entries)
    }
  }
  if (value.searchCollapse !== undefined) {
    if (!isRecord(value.searchCollapse)) {
      problems.push({ kind: 'malformed', detail: 'searchCollapse' })
    } else {
      const entries: Array<[string, { restoreHeight: number }]> = []
      for (const [panelId, entry] of Object.entries(value.searchCollapse)) {
        const height = isRecord(entry) ? entry.restoreHeight : undefined
        if (panelId === '__proto__' || !isRecord(entry) || Object.keys(entry).length !== 1 || typeof height !== 'number' || !Number.isFinite(height) || height <= 0) {
          problems.push({ kind: 'malformed', detail: `searchCollapse.${panelId}` })
        } else entries.push([panelId, { restoreHeight: height }])
      }
      if (entries.length) state.searchCollapse = Object.fromEntries(entries)
    }
  }
  return problems.length ? { status: 'invalid', problems } : { status: 'valid', state }
}

/**
 * Checks restoration facts against the panels on the page.
 *
 * - stale: an entry for a panel that is not on the page (a deleted panel;
 *   undoing the deletion brings it back, so readers ignore it rather than
 *   treat the whole state as broken);
 * - invalid-rect: a rectangle the panel could not be given back. The minimum
 *   that applies is the one for the presentation being returned to: under
 *   full screen, the focus view's size if the panel is focused; under focus
 *   view, the ordinary size. Never clamped;
 * - focus entries only for panels whose focus view resizes them, and only
 *   while that focus view is on;
 * - search-collapse entries only for Music panels, with a height the panel
 *   could be given back (at least its ordinary minimum).
 */
export function checkRestorationState(state: PresentationRestorationState, panels: readonly RestorablePanel[]): RestorationProblem[] {
  const byId = new Map(panels.map((panel) => [panel.panelId, panel]))
  const problems: RestorationProblem[] = []
  if (state.fullScreen) {
    const panel = byId.get(state.fullScreen.panelId)
    if (!panel) problems.push({ kind: 'stale', panelId: state.fullScreen.panelId })
    else {
      const issue = checkRestoreRect(panel.type, panel.focusView && focusViewResizes(panel.type), state.fullScreen.restore)
      if (issue) problems.push({ kind: 'invalid-rect', panelId: panel.panelId, detail: issue })
    }
  }
  for (const [panelId, entry] of Object.entries(state.focus ?? {})) {
    const panel = byId.get(panelId)
    if (!panel) { problems.push({ kind: 'stale', panelId }); continue }
    if (!focusViewResizes(panel.type)) { problems.push({ kind: 'focus-not-resizing', panelId }); continue }
    if (!panel.focusView) { problems.push({ kind: 'focus-not-active', panelId }); continue }
    const issue = checkRestoreRect(panel.type, false, entry.restore)
    if (issue) problems.push({ kind: 'invalid-rect', panelId, detail: issue })
  }
  for (const [panelId, entry] of Object.entries(state.searchCollapse ?? {})) {
    const panel = byId.get(panelId)
    if (!panel) { problems.push({ kind: 'stale', panelId }); continue }
    if (panel.type !== 'spotify') { problems.push({ kind: 'search-collapse-not-music', panelId }); continue }
    if (entry.restoreHeight < getPanelMinimumSize(panel.type, false).h) problems.push({ kind: 'invalid-rect', panelId, detail: 'below-minimum' })
  }
  return problems
}

/**
 * Whether a remembered rectangle can be given back: at least the minimum of
 * the presentation it returns to. Any finite rotation is accepted (the parser
 * has already refused one that is not a number): full screen and focus view
 * keep a rotated panel's rotation and give it back exactly, as they always
 * have. Layout changes are what refuse rotated panels, and they do that on
 * the panel itself (presentationPublication.ts, arrangement mode).
 */
function checkRestoreRect(type: PanelType, focusView: boolean, rect: RestoreRect): string | null {
  // A remembered rectangle is one the panel had: for Music, possibly a height
  // the app fitted to its player.
  return checkPanelGeometry(type, focusView, rect, { allowFittedHeight: true })
}

/** The canonical form: no empty `focus` or `searchCollapse`, nothing else. Equal states have equal canonical forms. */
export function normaliseRestorationState(state: PresentationRestorationState): PresentationRestorationState {
  const next: PresentationRestorationState = {}
  if (state.fullScreen) next.fullScreen = state.fullScreen
  if (state.focus && Object.keys(state.focus).length) next.focus = state.focus
  if (state.searchCollapse && Object.keys(state.searchCollapse).length) next.searchCollapse = state.searchCollapse
  return next
}

export function restorationStatesEqual(left: PresentationRestorationState, right: PresentationRestorationState): boolean {
  return deepEqual(normaliseRestorationState(left), normaliseRestorationState(right))
}

/** Restoration facts as a value for the page state's meta (a plain JSON object). */
export function restorationMetaValue(state: PresentationRestorationState): JsonObject {
  return normaliseRestorationState(state) as unknown as JsonObject
}

// ------------------------------------------------------- pure state changes

/** Drops every entry for these panels (a panel leaving the board, say). */
export function withoutPanels(state: PresentationRestorationState, panelIds: Iterable<string>): PresentationRestorationState {
  const gone = new Set(panelIds)
  const next: PresentationRestorationState = {}
  if (state.fullScreen && !gone.has(state.fullScreen.panelId)) next.fullScreen = state.fullScreen
  const focus = Object.fromEntries(Object.entries(state.focus ?? {}).filter(([panelId]) => !gone.has(panelId)))
  if (Object.keys(focus).length) next.focus = focus
  const searchCollapse = Object.fromEntries(Object.entries(state.searchCollapse ?? {}).filter(([panelId]) => !gone.has(panelId)))
  if (Object.keys(searchCollapse).length) next.searchCollapse = searchCollapse
  return next
}

/**
 * Start each presentation command with these live facts, before checking
 * conflicts or resolving geometry. A deleted full-screen panel would
 * otherwise occupy the single full-screen slot. Only publish the resulting
 * facts with the command's change so undo restores the dormant entries too.
 */
export function withoutStaleEntries(state: PresentationRestorationState, panels: readonly RestorablePanel[]): PresentationRestorationState {
  const present = new Set(panels.map((panel) => panel.panelId))
  const stale = [state.fullScreen?.panelId, ...Object.keys(state.focus ?? {}), ...Object.keys(state.searchCollapse ?? {})].filter((id): id is string => !!id && !present.has(id))
  return withoutPanels(state, stale)
}

export type ActivationResult =
  | { status: 'ok'; state: PresentationRestorationState; focusView: boolean }
  | { status: 'already-active' }
  | { status: 'other-panel-full-screen'; panelId: string }
  | { status: 'focus-does-not-resize' }

/**
 * Full screen for this panel: remembers where it is now. One panel at a
 * time; a second one is refused here rather than quietly replacing the first
 * (the caller decides whether to end the first in the same change).
 */
export function enterFullScreen(state: PresentationRestorationState, panel: RestorablePanel): ActivationResult {
  if (state.fullScreen?.panelId === panel.panelId) return { status: 'already-active' }
  if (state.fullScreen) return { status: 'other-panel-full-screen', panelId: state.fullScreen.panelId }
  return { status: 'ok', state: normaliseRestorationState({ ...state, fullScreen: { panelId: panel.panelId, restore: rectOf(panel) } }), focusView: panel.focusView }
}

/**
 * Resizing focus view for this panel. If the panel is full screen, full
 * screen ends and the rectangle from before it is the one focus view gives
 * back (the app's existing behaviour).
 */
export function enterFocusView(state: PresentationRestorationState, panel: RestorablePanel): ActivationResult {
  if (!focusViewResizes(panel.type)) return { status: 'focus-does-not-resize' }
  if (panel.focusView) return { status: 'already-active' }
  const fromFullScreen = state.fullScreen?.panelId === panel.panelId ? state.fullScreen.restore : null
  const next: PresentationRestorationState = { ...state, focus: { ...(state.focus ?? {}), [panel.panelId]: { restore: fromFullScreen ?? rectOf(panel) } } }
  if (fromFullScreen) delete next.fullScreen
  return { status: 'ok', state: normaliseRestorationState(next), focusView: true }
}

/**
 * Putting a Music panel's search away. The height remembered is the one the
 * panel has with the search showing: its own height, or, under full screen,
 * the height of the rectangle full screen gives back. Not offered in a
 * resizing focus view, where focus already hides the search.
 */
export function enterSearchCollapse(state: PresentationRestorationState, panel: RestorablePanel): { status: 'ok'; state: PresentationRestorationState } | { status: 'already-active' } | { status: 'not-applicable' } {
  if (panel.type !== 'spotify' || (panel.focusView && focusViewResizes(panel.type))) return { status: 'not-applicable' }
  if (state.searchCollapse?.[panel.panelId]) return { status: 'already-active' }
  const restoreHeight = state.fullScreen?.panelId === panel.panelId ? state.fullScreen.restore.h : panel.h
  return { status: 'ok', state: normaliseRestorationState({ ...state, searchCollapse: { ...(state.searchCollapse ?? {}), [panel.panelId]: { restoreHeight } } }) }
}

/**
 * Showing a Music panel's search again: the panel gets back the larger of
 * the height it has now and the height it had with the search (a panel made
 * taller meanwhile keeps what it was given). Under full screen, the full
 * screen rectangle stays and the rectangle it gives back gets that height
 * instead. Not offered while a resizing focus view hides the search.
 */
export function resolveSearchShow(state: PresentationRestorationState, panel: RestorablePanel): { status: 'resolved'; rect: RestoreRect; state: PresentationRestorationState } | { status: 'not-active' } | { status: 'focus-on-top' } {
  const entry = state.searchCollapse?.[panel.panelId]
  if (!entry) return { status: 'not-active' }
  const remaining = { ...(state.searchCollapse ?? {}) }
  delete remaining[panel.panelId]
  const withoutEntry: PresentationRestorationState = { ...state, searchCollapse: remaining }
  if (state.fullScreen?.panelId === panel.panelId) {
    const restore = state.fullScreen.restore
    return { status: 'resolved', rect: rectOf(panel), state: normaliseRestorationState({ ...withoutEntry, fullScreen: { panelId: panel.panelId, restore: { ...restore, h: Math.max(restore.h, entry.restoreHeight) } } }) }
  }
  if (panel.focusView && focusViewResizes(panel.type)) return { status: 'focus-on-top' }
  return { status: 'resolved', rect: { ...rectOf(panel), h: Math.max(panel.h, entry.restoreHeight) }, state: normaliseRestorationState(withoutEntry) }
}

// ---------------------------------------------------------------- resolution

export type RestorationResolution =
  /** The geometry and facts after leaving the treatment. */
  | { status: 'resolved'; rect: RestoreRect; focusView: boolean; state: PresentationRestorationState }
  /** The panel is not in this treatment. */
  | { status: 'not-active' }
  /** Full screen must be left first: it sits on top of the focus view. */
  | { status: 'full-screen-on-top' }
  /**
   * The panel is in a resizing focus view but where it was before is not
   * known (focus view entered before a reload, for example). No rectangle
   * is invented; the caller falls back to its existing manual recovery.
   * `partial` holds what could be undone above it (full screen), if anything.
   */
  | { status: 'missing'; partial: { rect: RestoreRect; state: PresentationRestorationState } | null }

/** Leaving full screen. Focus view, if under it, stays. */
export function resolveFullScreenExit(state: PresentationRestorationState, panel: RestorablePanel): RestorationResolution {
  if (state.fullScreen?.panelId !== panel.panelId) return { status: 'not-active' }
  const next = { ...state }
  delete next.fullScreen
  return { status: 'resolved', rect: state.fullScreen.restore, focusView: panel.focusView, state: normaliseRestorationState(next) }
}

/** Leaving focus view. A focus view that does not resize gives back the rectangle the panel already has. */
export function resolveFocusExit(state: PresentationRestorationState, panel: RestorablePanel): RestorationResolution {
  if (!panel.focusView) return { status: 'not-active' }
  if (state.fullScreen?.panelId === panel.panelId) return { status: 'full-screen-on-top' }
  if (!focusViewResizes(panel.type)) return { status: 'resolved', rect: rectOf(panel), focusView: false, state: normaliseRestorationState(state) }
  const entry = state.focus?.[panel.panelId]
  if (!entry) return { status: 'missing', partial: null }
  return { status: 'resolved', rect: entry.restore, focusView: false, state: withoutFocusEntry(state, panel.panelId) }
}

/**
 * The panel's rectangle under full screen and focus view: full screen is
 * undone first (it is always on top), then a resizing focus view. A focus
 * view that does not resize leaves the rectangle as it is and is kept. A
 * collapsed Music search, below both, stays as it is: this is what leaving
 * focus view gives back.
 */
export function resolvePresentationExit(state: PresentationRestorationState, panel: RestorablePanel): RestorationResolution {
  let rect = rectOf(panel)
  let next = normaliseRestorationState(state)
  let changed = false
  if (next.fullScreen?.panelId === panel.panelId) {
    rect = next.fullScreen.restore
    next = { ...next }
    delete next.fullScreen
    next = normaliseRestorationState(next)
    changed = true
  }
  if (panel.focusView && focusViewResizes(panel.type)) {
    const entry = next.focus?.[panel.panelId]
    if (!entry) return { status: 'missing', partial: changed ? { rect, state: next } : null }
    return { status: 'resolved', rect: entry.restore, focusView: false, state: withoutFocusEntry(next, panel.panelId) }
  }
  return changed ? { status: 'resolved', rect, focusView: panel.focusView, state: next } : { status: 'not-active' }
}

/**
 * The panel's ordinary rectangle under every temporary treatment: full
 * screen, then focus view, then a collapsed Music search, whose height comes
 * back by the same rule as showing the search (the larger of the two). This
 * is what a layout change would start from. Missing memory is reported, never
 * invented.
 */
export function resolveOrdinaryGeometry(state: PresentationRestorationState, panel: RestorablePanel): RestorationResolution {
  const above = resolvePresentationExit(state, panel)
  if (above.status === 'missing' || above.status === 'full-screen-on-top') return above
  const rect = above.status === 'resolved' ? above.rect : rectOf(panel)
  const next = above.status === 'resolved' ? above.state : normaliseRestorationState(state)
  const focusView = above.status === 'resolved' ? above.focusView : panel.focusView
  const entry = next.searchCollapse?.[panel.panelId]
  if (!entry) return above
  const remaining = { ...(next.searchCollapse ?? {}) }
  delete remaining[panel.panelId]
  return { status: 'resolved', rect: { ...rect, h: Math.max(rect.h, entry.restoreHeight) }, focusView, state: normaliseRestorationState({ ...next, searchCollapse: remaining }) }
}

/** The Music panels whose search is put away, as the authoritative records say. */
export function getSearchCollapsedPanelIds(editor: Editor): ReadonlySet<string> {
  const read = readPresentationRestoration(editor)
  if (read.status !== 'valid' || !read.state.searchCollapse) return new Set()
  const present = new Set(readRestorablePanels(editor).filter((panel) => panel.type === 'spotify').map((panel) => panel.panelId))
  return new Set(Object.keys(read.state.searchCollapse).filter((panelId) => present.has(panelId)))
}

function withoutFocusEntry(state: PresentationRestorationState, panelId: string): PresentationRestorationState {
  const focus = { ...(state.focus ?? {}) }
  delete focus[panelId]
  return normaliseRestorationState({ ...state, focus })
}

// ------------------------------------------------------ reading the editor

/** The panels on the current page, as restoration sees them. */
export function readRestorablePanels(editor: Editor): RestorablePanel[] {
  return editor.getCurrentPageShapes().filter(isPanelShape).map((shape) => restorablePanelFromShape(shape as PanelShape))
}

/** The restoration facts on the current page, checked for shape only. */
export function readPresentationRestoration(editor: Editor): RestorationRead {
  return parseRestorationState(editor.getCurrentPageState().meta[PRESENTATION_META_KEY])
}

/**
 * The panel shown full screen, as the authoritative records say. Null when
 * none is, when the facts are invalid, or when the panel has been deleted.
 */
export function getActiveFullScreenPanelId(editor: Editor): string | null {
  const read = readPresentationRestoration(editor)
  if (read.status !== 'valid' || !read.state.fullScreen) return null
  const panelId = read.state.fullScreen.panelId
  return readRestorablePanels(editor).some((panel) => panel.panelId === panelId && panel.visible) ? panelId : null
}

/** React: the full-screen panel, following the records through edits, undo and redo. */
export function useActiveFullScreenPanelId(editor: Editor | null): string | null {
  return useValue('active full-screen panel', () => (editor ? getActiveFullScreenPanelId(editor) : null), [editor])
}

/**
 * Calls `listener` with the current restoration facts whenever they change,
 * however they changed (a publication, undo, redo, a rolled-back failure).
 * It only observes: it must not be used to write the store.
 */
export function observePresentationRestoration(editor: Editor, listener: (read: RestorationRead) => void): () => void {
  let last: RestorationRead | undefined
  return react('presentation restoration', () => {
    const read = readPresentationRestoration(editor)
    if (last && deepEqual(last, read)) return
    last = read
    listener(read)
  })
}

// ----------------------------------------- browser memory: hydration and projection

export type HydrationResult =
  | { status: 'none'; state: PresentationRestorationState }
  | { status: 'hydrated'; state: PresentationRestorationState }
  | { status: 'discarded'; state: PresentationRestorationState; reason: 'panel-missing' | 'panel-hidden' | 'invalid-rect' }

/**
 * Restoration facts for a board just opened, from what this browser
 * remembers about it. Pure. Only full screen is remembered across a reload
 * (as before); focus view's earlier rectangle never was. Memory that does not
 * fit the board as loaded is discarded, not adjusted.
 */
export function hydrateRestorationState(memory: FullScreenMemory | null, panels: readonly RestorablePanel[]): HydrationResult {
  if (!memory) return { status: 'none', state: {} }
  const panel = panels.find((candidate) => candidate.panelId === memory.panelId)
  if (!panel) return { status: 'discarded', state: {}, reason: 'panel-missing' }
  // A hidden panel is never the full-screen panel (hiding ends full screen),
  // so memory naming one is left over from a removal the browser refused.
  if (!panel.visible) return { status: 'discarded', state: {}, reason: 'panel-hidden' }
  // The memory reader checks x, y, w and h only. The rectangle goes through
  // the same check as stored facts, so a rotation that is not a number is
  // refused here rather than accepted now and rejected later. Memory written
  // before rotation was recorded has none, which means upright.
  const { x, y, w, h } = memory.restore
  const restore = parseRect({ x, y, w, h, rotation: memory.restore.rotation === undefined ? 0 : memory.restore.rotation })
  if (!restore) return { status: 'discarded', state: {}, reason: 'invalid-rect' }
  const state: PresentationRestorationState = { fullScreen: { panelId: panel.panelId, restore } }
  if (checkRestorationState(state, panels).length) return { status: 'discarded', state: {}, reason: 'invalid-rect' }
  return { status: 'hydrated', state }
}

/** The browser memory the facts call for: full screen only, in the existing format. */
export function fullScreenMemoryFor(state: PresentationRestorationState): FullScreenMemory | null {
  if (!state.fullScreen) return null
  const { panelId, restore } = state.fullScreen
  return { panelId, restore: { panelId, x: restore.x, y: restore.y, w: restore.w, h: restore.h, rotation: restore.rotation } }
}

/**
 * LIFECYCLE ONLY. Writes the restoration facts for a board that has just
 * been opened, outside the undo history. Meant to run inside the board-open
 * step, before that step clears the history, so it never becomes an undo
 * step. Board open already uses editor.run to load the snapshot. A failure
 * inside editor.run can crash the editor, so user changes must instead use
 * publishPresentation and its failure containment.
 */
export function initialiseRestorationState(editor: Editor, state: PresentationRestorationState) {
  const pageState = editor.getCurrentPageState()
  const meta = { ...pageState.meta }
  const value = normaliseRestorationState(state)
  if (Object.keys(value).length) meta[PRESENTATION_META_KEY] = restorationMetaValue(value)
  else delete meta[PRESENTATION_META_KEY]
  if (deepEqual(meta, pageState.meta)) return
  editor.run(() => editor.store.put([{ ...pageState, meta }]), { history: 'ignore' })
}

export interface ProjectionOptions {
  /** The board open now; the projection stops writing once it differs. */
  currentBoardId(): string | null
  /**
   * True while a board is being loaded into the editor. Loading wipes the
   * page state before the app has moved on to the new board's id, so during
   * that moment the outgoing board looks as if it had no full-screen panel.
   * Nothing is written then.
   */
  isBoardLoading?(): boolean
  /** Told when the browser refused the write (storage full, say). The canvas change stands. */
  /** A write ('remember') or removal ('forget') the browser refused. */
  onWriteFailed?(failure: ProjectionFailure): void
}

/**
 * Keeps this browser's full-screen memory for `boardId` in line with the
 * restoration facts, until stopped. Start it after the board's facts are
 * initialised and stop it before another board is opened (as well as
 * passing `isBoardLoading`). The flag covers the load itself. Stopping the
 * observer prevents it from resuming if the same board is opened again.
 *
 * It reads the records as they are, never a change notice, so a change that
 * was rolled back cannot be written. It writes nothing while board saving is
 * suspended (the records are not trusted then) or once another board is open.
 */
export interface ProjectionFailure { kind: 'remember' | 'forget' }

export function startFullScreenMemoryProjection(editor: Editor, boardId: string, options: ProjectionOptions): () => void {
  let lastWritten: string | undefined
  let stopped = false
  const stop = react('full-screen memory projection', () => {
    const read = readPresentationRestoration(editor)
    const panels = readRestorablePanels(editor)
    if (stopped || options.isBoardLoading?.() || options.currentBoardId() !== boardId || !canSaveCanvas()) return
    if (read.status !== 'valid') return
    // Only facts that hold for the panels as they are: a deleted panel's
    // dormant entry, a hidden panel, or a rectangle that no longer fits is
    // never written as something a reload would bring back.
    const live = withoutStaleEntries(read.state, panels)
    const usable = checkRestorationState(live, panels).length === 0 && panels.some((panel) => panel.panelId === live.fullScreen?.panelId && panel.visible)
    const memory = usable ? fullScreenMemoryFor(live) : null
    const key = JSON.stringify(memory)
    if (key === lastWritten) return
    const ok = memory ? rememberFullScreen(boardId, memory) : forgetFullScreen(boardId)
    if (ok) lastWritten = key
    // Not recorded as written, so the next time the facts or panels change
    // the same value is tried again.
    else options.onWriteFailed?.({ kind: memory ? 'remember' : 'forget' })
  })
  return () => { stopped = true; stop() }
}

/** For Step 3's board-open step: the facts for `boardId` from this browser's memory. */
export function readHydratedRestorationState(boardId: string, panels: readonly RestorablePanel[]): HydrationResult {
  return hydrateRestorationState(readFullScreen(boardId), panels)
}
