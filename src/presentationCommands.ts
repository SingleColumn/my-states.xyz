import type { Editor, IndexKey, JsonValue, TLShapeId } from 'tldraw'
import { getCanonicalPanelLayout, getPanelFocusViewSize } from './panelLayout'
import { getDefaultPanelSize } from './panelGeometry'
import type { PanelShape, PanelShapeProps } from './panelShapeSchema'
import { isPanelShape } from './panelStore'
import type { PrepareOptions, PresentationChange } from './presentationPublication'
import {
  enterFocusView,
  enterFullScreen,
  enterSearchCollapse,
  focusViewResizes,
  readPresentationRestoration,
  resolveFullScreenExit,
  resolvePresentationExit,
  resolveSearchShow,
  restorablePanelFromShape,
  restorationMetaValue,
  withoutPanels,
  withoutStaleEntries,
  type PresentationRestorationState,
  type RestorablePanel,
  type RestorationRead,
  type RestoreRect,
} from './presentationRestoration'

/**
 * The app's presentation commands -- full screen, focus view, hide and show,
 * restoring a size, resetting the layout -- worked out as one grouped change
 * each: the panels' new records and the restoration facts that go with them.
 *
 * Each `plan…` function is pure. It reads a snapshot of the board
 * (`readCommandInputs`) and returns either the change to publish through
 * publishPresentation (presentationPublication.ts) or why it cannot be made.
 * Nothing here writes anything, so a refused command changes nothing -- not
 * the board, not the facts, not a deleted panel's dormant entry.
 *
 * Every plan starts from the facts without dormant entries (entries for
 * panels no longer on the page). That tidy-up is part of the change it
 * belongs to, and only happens if that change is published.
 */

export interface CommandPanel extends RestorablePanel {
  shapeId: TLShapeId
  /** False for a panel inside a group, whose coordinates are not page coordinates. */
  onPage: boolean
  /** The index that brings it to the front, or undefined when it already is in front. */
  frontIndex: IndexKey | undefined
  /** The record's own lock (the app locks a panel only to hide it). Optional: commands that do not need it leave it out of fixtures. */
  locked?: boolean
  /** Inside a group that is locked, or whose ancestor is. Publication refuses to write such a panel. */
  ancestorLocked?: boolean
}

export interface CommandInputs {
  facts: RestorationRead
  panels: CommandPanel[]
}

export type CommandRefusal =
  /** The panel is not on the board. */
  | 'missing-panel'
  /** The panel is hidden. */
  | 'hidden'
  /** The panel is inside a group. */
  | 'nested'
  /** The stored facts are malformed: an ordinary command will not guess. A reset clears them. */
  | 'invalid-restoration-state'
  /** Leaving full screen, but the rectangle to go back to does not fit the panel. A reset clears it. */
  | 'restore-unavailable'
  /** Nothing to do for this panel (leaving a presentation it is not in). */
  | 'not-applicable'

export type CommandPlan =
  | {
      status: 'ready'
      name: string
      changes: PresentationChange[]
      meta: JsonValue | undefined
      options: PrepareOptions
      /**
       * The person has asked for a new size for these panels (Restore default
       * size, Reset panel layout, Show search): a received composition is not
       * carried onto what the command writes, even where the result happens to
       * equal it (App.tsx, carryMarks). A size set by hand is unaffected.
       */
      releasesComposition?: true
      /**
       * A layout arrangement (arrangement.ts). `participants` get new ordinary
       * rectangles the arrangement chose: no size set by hand or composition
       * is given back to them from a remembered rectangle. The Music panels in
       * `establishesComposition` (panel ids) become protected composition once
       * the change is published (App.tsx, establishComposition).
       */
      arrangement?: { participants: readonly string[]; establishesComposition: readonly string[] }
    }
  | { status: 'refused'; reason: CommandRefusal }

/** A snapshot of what the commands need, read from the editor. Reads only. */
export function readCommandInputs(editor: Editor): CommandInputs {
  const pageId = editor.getCurrentPageId()
  const panels = editor.getCurrentPageShapes().filter(isPanelShape).map((shape) => {
    const panel = shape as PanelShape
    const siblings = editor.getSortedChildIdsForParent(panel.parentId)
    const atFront = siblings[siblings.length - 1] === panel.id
    return {
      ...restorablePanelFromShape(panel),
      shapeId: panel.id,
      onPage: panel.parentId === pageId,
      frontIndex: atFront ? undefined : editor.getHighestIndexForParent(panel.parentId),
      locked: panel.isLocked,
      ancestorLocked: panel.parentId !== pageId && editor.isShapeOrAncestorLocked(editor.getShape(panel.parentId)),
    }
  })
  return { facts: readPresentationRestoration(editor), panels }
}

const refused = (reason: CommandRefusal): CommandPlan => ({ status: 'refused', reason })
const rectChange = (panelId: string, rect: RestoreRect): PresentationChange => ({ panelId, x: rect.x, y: rect.y, w: rect.w, h: rect.h, rotation: rect.rotation })
const meta = (state: PresentationRestorationState) => restorationMetaValue(state)

/** The facts to start from (dormant entries dropped), or null when they are malformed. */
function startingFacts(inputs: CommandInputs): PresentationRestorationState | null {
  return inputs.facts.status === 'valid' ? withoutStaleEntries(inputs.facts.state, inputs.panels) : null
}

/** The panel a command acts on, or why it cannot. */
function eligiblePanel(inputs: CommandInputs, panelId: string): CommandPanel | CommandRefusal {
  const panel = inputs.panels.find((candidate) => candidate.panelId === panelId)
  if (!panel) return 'missing-panel'
  if (!panel.onPage) return 'nested'
  if (!panel.visible) return 'hidden'
  return panel
}

/**
 * Full screen on or off for a panel.
 *
 * - Off: back to the remembered rectangle (rotation included); a focus view
 *   underneath stays.
 * - On: remembers the current rectangle, takes the full-screen rectangle and
 *   comes to the front. If another panel is full screen, that panel goes back
 *   to its own rectangle in the same change; if it cannot, nothing happens.
 *
 * `fullScreenRect` is the window's rectangle in page units, as the app
 * already works it out. Rotation is kept, as it always has been.
 */
export function planFullScreenToggle(inputs: CommandInputs, panelId: string, fullScreenRect: { x: number; y: number; w: number; h: number }): CommandPlan {
  const target = eligiblePanel(inputs, panelId)
  if (typeof target === 'string') return refused(target)
  let state = startingFacts(inputs)
  if (!state) return refused('invalid-restoration-state')

  if (state.fullScreen?.panelId === panelId) {
    const exit = resolveFullScreenExit(state, target)
    if (exit.status !== 'resolved') return refused('restore-unavailable')
    return { status: 'ready', name: 'restore panel size', changes: [rectChange(panelId, exit.rect)], meta: meta(exit.state), options: { mode: 'presentation' } }
  }

  const changes: PresentationChange[] = []
  if (state.fullScreen) {
    // Another panel is full screen: it goes back first, in this same change.
    const other = inputs.panels.find((panel) => panel.panelId === state!.fullScreen!.panelId)!
    const exit = resolveFullScreenExit(state, other)
    if (exit.status !== 'resolved') return refused('restore-unavailable')
    changes.push(rectChange(other.panelId, exit.rect))
    state = exit.state
  }
  const entered = enterFullScreen(state, target)
  if (entered.status !== 'ok') return refused('not-applicable')
  changes.push({ panelId, x: fullScreenRect.x, y: fullScreenRect.y, w: fullScreenRect.w, h: fullScreenRect.h, index: target.frontIndex })
  return { status: 'ready', name: 'expand panel', changes, meta: meta(entered.state), options: { mode: 'presentation' } }
}

export interface FocusViewport {
  /** The visible part of the page. */
  minX: number
  maxX: number
  /** Kept between the panel and the window edge, in page units. */
  inset: number
}

/**
 * Focus view on or off for a panel.
 *
 * Focus views that do not resize the panel (Images, Video) only switch the
 * flag; full screen, if on, stays. Music's focus view resizes it:
 * - On: remembers the ordinary rectangle (the one from before full screen,
 *   if full screen is on; full screen ends), takes the focus-view size where
 *   the panel is, slides it back into view and brings it to the front.
 * - Off: back to the ordinary rectangle, leaving full screen too if it is on
 *   top. If where it was before is not known (focus view entered before a
 *   reload), the panel takes its default size where it stands -- under
 *   full screen, where it stood before full screen -- as it always has.
 */
export function planFocusToggle(inputs: CommandInputs, panelId: string, viewport: FocusViewport): CommandPlan {
  const target = eligiblePanel(inputs, panelId)
  if (typeof target === 'string') return refused(target)

  // Malformed facts as a whole: no ordinary command reads past them, even one
  // that would not touch them. Reset panel layout is the way out.
  if (inputs.facts.status !== 'valid') return refused('invalid-restoration-state')

  if (!focusViewResizes(target.type)) {
    return { status: 'ready', name: target.focusView ? 'leave focus view' : 'enter focus view', changes: [{ panelId, focusView: !target.focusView }], meta: undefined, options: { mode: 'presentation' } }
  }

  const state = startingFacts(inputs)
  if (!state) return refused('invalid-restoration-state')

  if (!target.focusView) {
    const entered = enterFocusView(state, target)
    if (entered.status !== 'ok') return refused('not-applicable')
    const size = getPanelFocusViewSize(target.type)!
    // The panel changes width in place, so one near the window's right edge
    // would run off it: slide it back until it is in view.
    const x = Math.max(viewport.minX + viewport.inset, Math.min(target.x, viewport.maxX - viewport.inset - size.w))
    return {
      status: 'ready',
      name: 'enter focus view',
      changes: [{ panelId, x, y: target.y, w: size.w, h: size.h, focusView: true, index: target.frontIndex }],
      meta: meta(entered.state),
      options: { mode: 'presentation' },
    }
  }

  // Full screen and focus view are left; a collapsed search below them stays.
  const ordinary = resolvePresentationExit(state, target)
  if (ordinary.status === 'resolved') {
    return { status: 'ready', name: 'leave focus view', changes: [{ ...rectChange(panelId, ordinary.rect), focusView: false }], meta: meta(ordinary.state), options: { mode: 'presentation' } }
  }
  if (ordinary.status === 'missing') {
    // Not known where it was: default size where it stands (or stood before full screen).
    const base = ordinary.partial?.rect ?? { x: target.x, y: target.y, w: target.w, h: target.h, rotation: target.rotation }
    const size = getDefaultPanelSize(target.type)
    const next = withoutPanels(ordinary.partial?.state ?? state, [panelId])
    return { status: 'ready', name: 'leave focus view', changes: [{ ...rectChange(panelId, { ...base, w: size.w, h: size.h }), focusView: false }], meta: meta(next), options: { mode: 'presentation' } }
  }
  return refused('not-applicable')
}

/**
 * "Restore panel to default size" (header) and "Reset the selected panel"
 * (toolbar): out of full screen and focus view, with the panel's facts gone,
 * in one change. The first goes to the panel's canonical place and size; the
 * second keeps where it is and takes the default size. Rotation is kept, as
 * before. These are the way out when this panel's own facts are unusable;
 * when the facts as a whole are malformed they are refused, and Reset panel
 * layout (which clears every fact) is the way out.
 */
export function planRestoreDefault(inputs: CommandInputs, panelId: string, place: 'canonical' | 'in-place'): CommandPlan {
  const target = eligiblePanel(inputs, panelId)
  if (typeof target === 'string') return refused(target)
  const start = startingFacts(inputs)
  if (!start) return refused('invalid-restoration-state')
  const size = getDefaultPanelSize(target.type)
  const canonical = getCanonicalPanelLayout(target.type)
  const rect = place === 'canonical' ? { x: canonical.x, y: canonical.y } : { x: target.x, y: target.y }
  return {
    status: 'ready',
    name: 'restore panel to default size',
    changes: [{ panelId, ...rect, w: size.w, h: size.h, focusView: false }],
    meta: meta(withoutPanels(start, [panelId])),
    options: { mode: 'presentation' },
    releasesComposition: true,
  }
}

/**
 * "Reset panel layout": every panel back to its canonical place and size,
 * upright, shown, unlocked, out of focus view; nothing selected; all facts
 * cleared, malformed ones included. One change.
 */
export function planResetLayout(inputs: CommandInputs): CommandPlan {
  const changes = inputs.panels.map((panel): PresentationChange => {
    const layout = getCanonicalPanelLayout(panel.type)
    return { panelId: panel.panelId, x: layout.x, y: layout.y, w: layout.w, h: layout.h, rotation: 0, visible: true, focusView: false }
  })
  return { status: 'ready', name: 'reset panel layout', changes, meta: null, options: { mode: 'reset', selectedShapeIds: [] }, releasesComposition: true }
}

/**
 * Hiding a panel. A full-screen panel leaves full screen as it goes (it
 * could not be the full-screen panel while nobody can see it, and showing
 * it again should show the ordinary panel); a focus view stays, and its
 * remembered rectangle with it. Nothing stays selected, as before.
 *
 * A panel inside a group can be hidden (Step 6C): hiding writes only its
 * visibility and lock, never its coordinates, which are its group's. Leaving
 * full screen would write a rectangle, so a grouped full-screen panel is
 * still refused; a locked group is refused at publication.
 */
export function planHide(inputs: CommandInputs, panelId: string): CommandPlan {
  const target = inputs.panels.find((candidate) => candidate.panelId === panelId)
  if (!target) return refused('missing-panel')
  if (!target.visible) return refused('hidden')
  const state = startingFacts(inputs)
  if (!state) return refused('invalid-restoration-state')
  if (state.fullScreen?.panelId === panelId) {
    if (!target.onPage) return refused('nested')
    const exit = resolveFullScreenExit(state, target)
    if (exit.status !== 'resolved') return refused('restore-unavailable')
    return { status: 'ready', name: 'hide panel', changes: [{ ...rectChange(panelId, exit.rect), visible: false }], meta: meta(exit.state), options: { mode: 'presentation', selectedShapeIds: [] } }
  }
  return { status: 'ready', name: 'hide panel', changes: [{ panelId, visible: false }], meta: undefined, options: { mode: 'presentation', selectedShapeIds: [] } }
}

/**
 * Showing a hidden panel: shown, unlocked and in front, as before. In a group,
 * in front of the group's other shapes; its coordinates are not touched.
 */
export function planShow(inputs: CommandInputs, panelId: string): CommandPlan {
  const panel = inputs.panels.find((candidate) => candidate.panelId === panelId)
  if (!panel) return refused('missing-panel')
  if (inputs.facts.status !== 'valid') return refused('invalid-restoration-state')
  return { status: 'ready', name: 'show panel', changes: [{ panelId, visible: true, index: panel.frontIndex }], meta: undefined, options: { mode: 'presentation' } }
}

/**
 * Putting a Music panel's search away (D2). The change is the fact alone: the
 * entry makes the search hidden, and remembers the height the panel has with
 * the search. Fitting the panel to what is left is measured once the panel
 * has been drawn without the search, and joins this same step
 * (App.tsx, runMeasuredCommand). The caller decides whether the search can be
 * put away at all (music must be chosen; see musicPanelView.ts).
 */
export function planHideSearch(inputs: CommandInputs, panelId: string): CommandPlan {
  const target = eligiblePanel(inputs, panelId)
  if (typeof target === 'string') return refused(target)
  const state = startingFacts(inputs)
  if (!state) return refused('invalid-restoration-state')
  const entered = enterSearchCollapse(state, target)
  if (entered.status === 'not-applicable') return refused('not-applicable')
  // Already put away: nothing to change, and no undo step.
  const next = entered.status === 'ok' ? entered.state : state
  return { status: 'ready', name: 'hide search', changes: [], meta: meta(next), options: { mode: 'presentation' } }
}

/**
 * Showing a Music panel's search again (D2, D5, D6): the panel, or under full
 * screen the rectangle full screen gives back, gets the larger of its height
 * and the height it had with the search; the entry goes. One step. Refused
 * while focus view hides the search (no control is offered there).
 */
export function planShowSearch(inputs: CommandInputs, panelId: string): CommandPlan {
  const target = eligiblePanel(inputs, panelId)
  if (typeof target === 'string') return refused(target)
  const state = startingFacts(inputs)
  if (!state) return refused('invalid-restoration-state')
  const shown = resolveSearchShow(state, target)
  if (shown.status !== 'resolved') return refused('not-applicable')
  // The height is written even when it does not change, so the panel's record
  // is a new one in this step whether or not the panel grows: what the step
  // releases (a received composition) is then released the same way in both
  // cases, and undo puts the earlier record, and what it carried, back.
  const changes: PresentationChange[] = [{ panelId, h: shown.rect.h }]
  return { status: 'ready', name: 'show search', changes, meta: meta(shown.state), options: { mode: 'presentation' }, releasesComposition: true }
}

/**
 * The height a Music panel was measured to need, after a command that
 * changed what it shows (focus view, putting the search away). Published as
 * part of that command's step; see App.tsx runMeasuredCommand.
 */
export function planFittedHeight(inputs: CommandInputs, panelId: string, h: number): CommandPlan {
  const target = eligiblePanel(inputs, panelId)
  if (typeof target === 'string') return refused(target)
  if (inputs.facts.status !== 'valid') return refused('invalid-restoration-state')
  return { status: 'ready', name: 'fit panel', changes: target.h === h ? [] : [{ panelId, h }], meta: undefined, options: { mode: 'presentation' } }
}

/**
 * A new panel starts short and grows to its ordinary height when it is first
 * used (D8): a meaningful change of its own, so an undo step. Only a panel
 * still exactly at its starting height, not in focus view, is grown, keeping
 * its top edge. Called for a genuine new event (the first letters typed),
 * never because a panel in use happens to be short: undoing the growth must
 * not bring it straight back.
 */
export function planStartingExpansion(inputs: CommandInputs, panelId: string, startingHeight: number, defaultHeight: number): CommandPlan {
  const target = eligiblePanel(inputs, panelId)
  if (typeof target === 'string') return refused(target)
  if (inputs.facts.status !== 'valid') return refused('invalid-restoration-state')
  if (target.focusView || target.h !== startingHeight) return refused('not-applicable')
  return { status: 'ready', name: 'expand panel', changes: [{ panelId, h: defaultHeight }], meta: undefined, options: { mode: 'presentation' } }
}

/**
 * Clearing a Music panel's music. With no music the search is always shown,
 * so a collapsed search ends in the same step: the entry goes and the panel
 * gets the height it had with the search (the show-search rule), under full
 * screen on the rectangle full screen gives back. Without a collapsed
 * search, only the configuration changes.
 */
export function planClearMusic(inputs: CommandInputs, panelId: string, panel: PanelShapeProps['panel']): CommandPlan {
  const target = eligiblePanel(inputs, panelId)
  if (typeof target === 'string') return refused(target)
  const state = startingFacts(inputs)
  if (!state) return refused('invalid-restoration-state')
  const shown = resolveSearchShow(state, target)
  if (shown.status === 'resolved') {
    return { status: 'ready', name: 'remove music', changes: [{ panelId, panel, ...(shown.rect.h === target.h ? {} : { h: shown.rect.h }) }], meta: meta(shown.state), options: { mode: 'presentation' } }
  }
  // Focus view on top: its own rectangle is left alone; the entry goes with the music.
  const without = withoutSearchCollapse(state, panelId)
  return { status: 'ready', name: 'remove music', changes: [{ panelId, panel }], meta: meta(without), options: { mode: 'presentation' } }
}

function withoutSearchCollapse(state: PresentationRestorationState, panelId: string): PresentationRestorationState {
  if (!state.searchCollapse?.[panelId]) return state
  const remaining = { ...state.searchCollapse }
  delete remaining[panelId]
  return { ...state, searchCollapse: remaining }
}
