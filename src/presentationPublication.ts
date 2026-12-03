import type { Editor, IndexKey, JsonValue, TLInstancePageState, TLPageId, TLRecord, TLShapeId } from 'tldraw'
import { canChangeCanvas, enterUnsafeCanvasMode } from './canvasSafety'
import { checkPanelGeometry } from './panelLayout'
import type { PanelShape, PanelShapeProps } from './panelShapeSchema'
import { getPanelShape, isPanelShape, visibilityPatch } from './panelStore'
import { deepEqual } from './utils'
import { PRESENTATION_META_KEY, checkRestorationState, parseRestorationState, restorablePanelFromShape } from './presentationRestoration'

/**
 * One grouped change to how a board's panels are presented -- several
 * panels moved, resized, shown or hidden together, plus the page's
 * presentation facts -- written as a single undo step.
 *
 * Ordinary edits go through `writePanelShape`. This path exists for changes
 * that touch several panels at once and must never land half-way:
 *
 *   prepare   read the current records and build every final record
 *   validate  check the whole change before anything is written
 *   publish   one history stopping point, then one `store.put`
 *
 * `store.put` is used, not `editor.updateShapes`, because a failure inside
 * `editor.run` crashes the editor and unmounts the canvas, while a failure
 * in `store.put` is returned here and can be dealt with in place. The cost
 * is that `store.put` does not apply tldraw's read-only and lock rules, so
 * `validatePresentation` applies the app's own versions of them.
 *
 * If the write fails anyway, tldraw rolls the records back but can keep the
 * rejected change in its undo history, where a later redo would bring it
 * back. The containment below therefore clears the canvas undo history,
 * which is a deliberate, disclosed loss, and stops the canvas entirely if
 * it cannot show that everything is consistent again (see canvasSafety.ts).
 */

export { PRESENTATION_META_KEY }

export interface PresentationChange {
  panelId: string
  x?: number
  y?: number
  w?: number
  h?: number
  visible?: boolean
  /** Focus view on or off. Its remembered rectangle, if any, goes in the restoration facts of the same change. */
  focusView?: boolean
  /** Rotation to write. Only a presentation command giving back a remembered rectangle, or a reset, changes it. */
  rotation?: number
  /** Stacking order: an index from editor.getHighestIndexForParent to bring the panel to the front. */
  index?: IndexKey
  /**
   * The panel's type and configuration, replaced whole. Only for a change
   * whose configuration and presentation must land together (clearing a
   * Music panel's music ends its collapsed search). The type cannot change.
   */
  panel?: PanelShapeProps['panel']
}

/**
 * What kind of change this is, which decides the rules for panels that are
 * rotated, grouped or locked.
 *
 * - arrangement (the default; layout presets): upright, page-level panels
 *   only, because their rectangles are worked out in page coordinates.
 * - presentation (full screen, focus view, hide and show, restoring a size):
 *   rotated panels are allowed, since these commands keep or give back the
 *   rotation exactly; grouped panels are still refused, since a full-screen
 *   rectangle is in page coordinates and a grouped panel's are not.
 * - reset (reset panel layout): anything goes for the panels it resets --
 *   rotation, an intentional lock, grouping -- because putting every panel
 *   back as it started is the point; the geometry and record checks still apply.
 */
export type PresentationMode = 'arrangement' | 'presentation' | 'reset'

export interface PrepareOptions {
  mode?: PresentationMode
  /** The selection after the change. Without it, only panels being hidden leave the selection. */
  selectedShapeIds?: readonly TLShapeId[]
}

export type PresentationRejection =
  | 'canvas-unsafe'
  | 'editor-changed'
  | 'board-changed'
  | 'page-changed'
  | 'read-only'
  | 'busy'
  | 'stale'
  | 'missing-panel'
  | 'duplicate-panel'
  | 'nested'
  | 'rotated'
  | 'invalid-geometry'
  | 'locked'
  | 'hidden-unlocked'
  | 'invalid-record'
  | 'capture-failed'
  | 'invalid-restoration'
  | 'panel-type-changed'

export type PresentationResult =
  | { status: 'published'; followUpError?: unknown }
  | { status: 'unchanged' }
  | { status: 'rejected'; reason: PresentationRejection }
  | { status: 'contained'; error: unknown }
  | { status: 'unsafe'; error: unknown; reason: string }

export interface PreparedPresentation {
  readonly editor: Editor
  readonly boardId: string | null
  readonly pageId: TLPageId
  /** The records exactly as read: both the freshness check and the rollback check compare against these. */
  readonly originals: ReadonlyMap<TLShapeId, PanelShape>
  readonly originalPageState: TLInstancePageState
  readonly shapes: readonly PanelShape[]
  readonly pageState: TLInstancePageState
  readonly problem: PresentationRejection | null
  readonly mode: PresentationMode
}

/** What the app provides that this module cannot know itself. */
export interface PresentationRuntime {
  currentBoardId(): string | null
  /**
   * Takes a copy of the board if it has a change not yet saved, and returns
   * the way to save that copy (or null). Used only if the write fails and
   * board saving has to stop: then the earlier work is not lost. Reads only.
   */
  captureUnsavedBoard?(): (() => void) | null
  /** Brings state kept outside the store (the selected-panel mirror) back in line. Must not write the store. */
  reconcileDerivedState?(): void
  /** Work that follows a successful write. Its failure does not undo the write. */
  afterPublish?(): void
  /** Tells the person the change was not applied and canvas undo was cleared. */
  onContained?(): void
}

/**
 * Builds the complete final records for a change. Reads only.
 *
 * A change prepared now and published later (after a confirmation, say)
 * must be prepared again just before publishing: undoing an intervening
 * edit puts the very same record objects back, so an old preparation can
 * look current when it is not.
 */
export function preparePresentation(
  editor: Editor,
  boardId: string | null,
  changes: readonly PresentationChange[],
  /**
   * The page's presentation restoration facts after this change (see
   * presentationRestoration.ts): undefined leaves them as they are, null
   * removes them.
   */
  presentationMeta?: JsonValue | null,
  options: PrepareOptions = {},
): PreparedPresentation {
  const originalPageState = editor.getCurrentPageState()
  const originals = new Map<TLShapeId, PanelShape>()
  const shapes: PanelShape[] = []
  const hidden = new Set<TLShapeId>()
  const seen = new Set<string>()
  let problem: PresentationRejection | null = null

  for (const change of changes) {
    if (seen.has(change.panelId)) problem ??= 'duplicate-panel'
    seen.add(change.panelId)
    const shape = getPanelShape(editor, change.panelId)
    if (!shape) {
      problem ??= 'missing-panel'
      continue
    }
    const visible = change.visible ?? shape.props.visible
    const visibility = visibilityPatch(visible)
    if (!visible) hidden.add(shape.id)
    originals.set(shape.id, shape)
    shapes.push({
      ...shape,
      x: change.x ?? shape.x,
      rotation: change.rotation ?? shape.rotation,
      index: change.index ?? shape.index,
      y: change.y ?? shape.y,
      isLocked: visibility.isLocked,
      props: { ...shape.props, w: change.w ?? shape.props.w, h: change.h ?? shape.props.h, focusView: change.focusView ?? shape.props.focusView, panel: change.panel ?? shape.props.panel, ...visibility.props },
    })
    if (change.panel && change.panel.type !== shape.props.panel.type) problem ??= 'panel-type-changed'
  }

  const pageState: TLInstancePageState = {
    ...originalPageState,
    // A panel that is about to be hidden cannot stay selected.
    selectedShapeIds: options.selectedShapeIds ? [...options.selectedShapeIds] : originalPageState.selectedShapeIds.filter((id) => !hidden.has(id)),
    meta: metaWith(originalPageState.meta, presentationMeta),
  }

  return { editor, boardId, pageId: editor.getCurrentPageId(), originals, originalPageState, shapes, pageState, problem, mode: options.mode ?? 'arrangement' }
}

/** The page meta with this app's presentation facts replaced or removed; every other key kept. */
function metaWith(meta: TLInstancePageState['meta'], presentationMeta: JsonValue | null | undefined): TLInstancePageState['meta'] {
  if (presentationMeta === undefined) return meta
  const next = { ...meta }
  if (presentationMeta === null) delete next[PRESENTATION_META_KEY]
  else next[PRESENTATION_META_KEY] = presentationMeta
  return next
}

/** Null when the change may be written; otherwise why not. Reads only. */
export function validatePresentation(editor: Editor, prepared: PreparedPresentation, runtime: PresentationRuntime): PresentationRejection | null {
  if (!canChangeCanvas()) return 'canvas-unsafe'
  if (prepared.problem) return prepared.problem
  if (prepared.editor !== editor) return 'editor-changed'
  if (runtime.currentBoardId() !== prepared.boardId || prepared.boardId === null) return 'board-changed'
  if (editor.getCurrentPageId() !== prepared.pageId) return 'page-changed'
  if (editor.getIsReadonly()) return 'read-only'
  // A drag, resize or rotation in progress rolls back to where it started
  // if it is cancelled, and would take this change with it.
  if (!(editor.isIn('select.idle') || editor.isIn('hand'))) return 'busy'
  if (editor.getCurrentPageState() !== prepared.originalPageState) return 'stale'

  for (const shape of prepared.shapes) {
    const original = prepared.originals.get(shape.id)!
    if (editor.getShape(shape.id) !== original) return 'stale'
    if (!isPanelShape(shape)) return 'invalid-record'
    // Coordinates of a grouped panel are its group's, not page coordinates: a
    // change that writes them is refused. Visibility, lock and stacking alone
    // (Hide and Show) are allowed, unless the group is locked.
    if (shape.parentId !== prepared.pageId && prepared.mode !== 'reset') {
      if (shape.x !== original.x || shape.y !== original.y || shape.rotation !== original.rotation || shape.props.w !== original.props.w || shape.props.h !== original.props.h || shape.props.focusView !== original.props.focusView) return 'nested'
      if (editor.isShapeOrAncestorLocked(editor.getShape(shape.parentId))) return 'locked'
    }
    // An arrangement writes upright rectangles only. Hiding a rotated panel
    // (a layout hides every panel it does not place) changes no geometry.
    const geometryChanged = shape.x !== original.x || shape.y !== original.y || shape.rotation !== original.rotation || shape.props.w !== original.props.w || shape.props.h !== original.props.h
    if (prepared.mode === 'arrangement' && geometryChanged && (shape.rotation !== 0 || original.rotation !== 0)) return 'rotated'
    // A presentation command gives back or fits geometry the app produced, which
    // for Music may be a height fitted below the hand-resizing minimum; an
    // arrangement (layout preset) keeps every minimum.
    // (A panel an arrangement only hides keeps the size it has, fitted or not.)
    const sizeChanged = shape.props.w !== original.props.w || shape.props.h !== original.props.h
    if (checkPanelGeometry(shape.props.panel.type, shape.props.focusView, { x: shape.x, y: shape.y, w: shape.props.w, h: shape.props.h }, { allowFittedHeight: prepared.mode === 'presentation' || (prepared.mode === 'arrangement' && !sizeChanged) })) return 'invalid-geometry'
    // The app locks a panel only to hide it. A shown panel that is locked
    // was locked on purpose and is left alone; a hidden one that is not
    // locked is inconsistent and is reported rather than quietly repaired.
    if (prepared.mode !== 'reset') {
      if (original.isLocked && original.props.visible) return 'locked'
      if (!original.isLocked && !original.props.visible) return 'hidden-unlocked'
    }
  }

  // Restoration facts must fit the panels as they will be after this change.
  // Facts that change are judged whole (commands start from
  // withoutStaleEntries before resolving their change). Facts that do not
  // change are still judged for every panel this change touches: turning a
  // focus view off while its entry stays, say, would leave shape and facts
  // disagreeing. Entries for untouched panels -- a deleted panel's dormant
  // entry, for one -- are left alone.
  const nextFacts = prepared.pageState.meta[PRESENTATION_META_KEY]
  const factsChange = !deepEqual(nextFacts, prepared.originalPageState.meta[PRESENTATION_META_KEY])
  const read = parseRestorationState(nextFacts)
  if (read.status !== 'valid') {
    if (factsChange) return 'invalid-restoration'
  } else {
    const changed = new Map(prepared.shapes.map((shape) => [shape.id, shape]))
    const touched = new Set(prepared.shapes.map((shape) => shape.props.panelId))
    const panels = editor.getCurrentPageShapes().filter(isPanelShape).map((shape) => restorablePanelFromShape(changed.get(shape.id) ?? (shape as PanelShape)))
    const problems = checkRestorationState(read.state, panels)
    if (problems.some((problem) => factsChange || ('panelId' in problem && touched.has(problem.panelId)))) return 'invalid-restoration'
  }

  const records: Array<[TLRecord, TLRecord]> = [
    ...prepared.shapes.map((shape) => [shape, prepared.originals.get(shape.id)!] as [TLRecord, TLRecord]),
    [prepared.pageState, prepared.originalPageState],
  ]
  for (const [record, before] of records) {
    try {
      editor.store.schema.validateRecord(editor.store, record, 'updateRecord', before)
    } catch {
      return 'invalid-record'
    }
  }
  return null
}

export function isPresentationNoOp(prepared: PreparedPresentation): boolean {
  return deepEqual(prepared.pageState, prepared.originalPageState)
    && prepared.shapes.every((shape) => deepEqual(shape, prepared.originals.get(shape.id)))
}

let presentationWrites = 0

/**
 * True while one of the app's own presentation writes is under way: a
 * command, its measured height, or maintenance. Store side effects use it to
 * tell those apart from the person's own edits (App.tsx, sizes set by hand).
 */
export function isPresentationWriteInProgress(): boolean {
  return presentationWrites > 0
}

/** Runs one of the app's own presentation writes (see isPresentationWriteInProgress). */
export function runAsPresentationWrite<T>(fn: () => T): T {
  presentationWrites += 1
  try {
    return fn()
  } finally {
    presentationWrites -= 1
  }
}

export interface PublishOptions {
  /**
   * Write without a new history stopping point, so the change joins the step
   * that is open. ONLY for the measured follow-up of a command this app has
   * just published itself, in the same synchronous call, with nothing written
   * in between (App.tsx runMeasuredCommand establishes all three). Everything
   * else -- validation, capture-first, the bare store.put, containment -- is
   * unchanged. If the write fails, containment clears the undo history as
   * for any failed publication; the earlier, already published change stays.
   */
  joinOpenStep?: boolean
}

export function publishPresentation(editor: Editor, prepared: PreparedPresentation, name: string, runtime: PresentationRuntime, options: PublishOptions = {}): PresentationResult {
  const rejection = validatePresentation(editor, prepared, runtime)
  if (rejection) return { status: 'rejected', reason: rejection }
  if (isPresentationNoOp(prepared)) return { status: 'unchanged' }

  // Kept in memory only, and handed to storage only if the write below
  // fails in a way that stops board saving (see containment).
  let saveCapturedBoard: (() => void) | null
  try {
    saveCapturedBoard = runtime.captureUnsavedBoard?.() ?? null
  } catch {
    return { status: 'rejected', reason: 'capture-failed' }
  }

  try {
    // Never inside editor.run or another transaction: a stopping point
    // made inside one can lose earlier undo history if that transaction
    // fails.
    if (!options.joinOpenStep) editor.markHistoryStoppingPoint(name)
    runAsPresentationWrite(() => editor.store.put([...prepared.shapes, prepared.pageState]))
  } catch (error) {
    return containPublicationFailure(editor, prepared, error, runtime, saveCapturedBoard)
  }

  try {
    runtime.afterPublish?.()
  } catch (followUpError) {
    // The board did change, and its undo step is intact: a failure in
    // the follow-up work is not a failure of the change itself.
    return { status: 'published', followUpError }
  }
  return { status: 'published' }
}

/**
 * Runs when marking the stopping point or writing the records threw.
 * There is no way to tell from outside whether tldraw's undo history took
 * in the rejected change, so the history is cleared in every case.
 */
function containPublicationFailure(
  editor: Editor,
  prepared: PreparedPresentation,
  error: unknown,
  runtime: PresentationRuntime,
  saveCapturedBoard: (() => void) | null,
): PresentationResult {
  const unsafe = (reason: string, persistenceSuspended: boolean): PresentationResult => {
    if (persistenceSuspended && saveCapturedBoard) {
      // The board as it was just before this change, with any earlier
      // unsaved work, is still trustworthy: hand it to storage before
      // saving stops.
      try {
        saveCapturedBoard()
      } catch {
        // Saving stops either way; the last stored board is kept.
      }
    }
    enterUnsafeCanvasMode(editor, reason, persistenceSuspended)
    return { status: 'unsafe', error, reason }
  }

  // 1. The records are back to what was read. tldraw rolls back every
  //    record a failed write touched, so the ones this change set out to
  //    write, and the page state, are the ones to check.
  let recordsRestored = false
  try {
    recordsRestored = runtime.currentBoardId() === prepared.boardId
      && editor.getCurrentPageId() === prepared.pageId
      && deepEqual(editor.getCurrentPageState(), prepared.originalPageState)
      && [...prepared.originals].every(([id, original]) => deepEqual(editor.getShape(id), original))
  } catch {
    recordsRestored = false
  }
  if (!recordsRestored) return unsafe('records-not-restored', true)

  // 2. Undo history that may hold the rejected change.
  let historyCleared = false
  try {
    editor.clearHistory()
    historyCleared = !editor.getCanUndo() && !editor.getCanRedo()
  } catch {
    historyCleared = false
  }
  if (!historyCleared) return unsafe('history-not-cleared', false)

  // 3. State kept outside the store, set while the write was under way.
  try {
    runtime.reconcileDerivedState?.()
  } catch {
    return unsafe('derived-state-not-reconciled', false)
  }

  // No check of tldraw's crash state here: it is internal, and a failure in
  // a bare store.put does not set it (only editor.run does).

  try {
    runtime.onContained?.()
  } catch {
    // Telling the person is best effort; the canvas is consistent either way.
  }
  return { status: 'contained', error }
}
