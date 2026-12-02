import type { Editor, TLRecord } from 'tldraw'
import { getPanelShape } from './panelStore'
import { preparePresentation, publishPresentation, type PresentationRuntime } from './presentationPublication'

/**
 * The second half of a command whose result can only be measured once it
 * has been drawn: Music's focus view and putting its search away fit the
 * panel to its player, and what the player needs is known only after the
 * panel is laid out in its new state.
 *
 * The command publishes its change first (one undo step, through
 * presentationPublication.ts). This then, in the same synchronous call:
 *
 *   1. draws the new state (`render`, React's flushSync),
 *   2. measures the height the panel needs (`measure`),
 *   3. publishes that height without a new history stopping point, so it
 *      joins the command's own step.
 *
 * What makes the height belong to that step, and not to whatever happens to
 * be open:
 *  - it runs only straight after the command's own successful publication,
 *    in the same call, so no user input can be handled in between (a page's
 *    JavaScript runs to completion);
 *  - every record write in between is watched (store side effects, all
 *    record types), and so is every new history stopping point: tldraw
 *    3.15.6 makes them only through Editor.markHistoryStoppingPoint and the
 *    deprecated Editor.mark, which are shadowed on the editor instance for
 *    the length of the window (public methods; no history internals read).
 *    Either abandons the height, and the command's own change stands
 *    without it;
 *  - the panel and the page state must still be the very records the command
 *    left (reference equality), checked again by the publication helper's
 *    own freshness check.
 *
 * Failure boundaries are separate. The command's change is already
 * published; a height that cannot be measured, is not needed or is refused
 * leaves it as it is. A height whose write fails is contained by the helper:
 * the records go back to the command's result, and the canvas undo history
 * is cleared, as for any failed publication, because the failed write may
 * have reached the open step. The board as it was after the command (with any
 * earlier unsaved work) is what capture-first protects.
 */

export type MeasuredHeightResult =
  /** Measured, written, part of the command's step. */
  | { status: 'applied'; h: number }
  /** The panel already has the measured height. */
  | { status: 'not-needed' }
  /** Nothing could be measured (not drawn, no player, wrong state drawn, full screen). */
  | { status: 'unavailable' }
  /** Something was written between the command and the measurement; the height is not added. */
  | { status: 'skipped'; detail: 'intervening-change' | 'intervening-mark' | 'stale' }
  /** The publication helper refused the height (validation). */
  | { status: 'rejected'; reason: string }
  /** The write failed and was contained: command's change kept, undo history cleared. */
  | { status: 'failed'; error: unknown }
  /** The write failed and could not be shown to be contained: the canvas stopped. */
  | { status: 'unsafe'; error: unknown }

/** Calls `onWrite` for any record created, changed or deleted until the returned function is called. */
function watchRecordWrites(editor: Editor, onWrite: () => void): () => void {
  const store = editor.store
  const disposers = (Object.keys(store.schema.types) as TLRecord['typeName'][]).flatMap((typeName) => [
    store.sideEffects.registerAfterCreateHandler(typeName, onWrite),
    store.sideEffects.registerAfterChangeHandler(typeName, onWrite),
    store.sideEffects.registerAfterDeleteHandler(typeName, onWrite),
  ])
  return () => disposers.forEach((dispose) => dispose())
}

/** Calls `onMark` for any history stopping point made until the returned function is called. */
function watchStoppingPoints(editor: Editor, onMark: () => void): () => void {
  const instance = editor as unknown as Record<'markHistoryStoppingPoint' | 'mark', (...args: unknown[]) => unknown>
  const restore: Array<() => void> = []
  for (const name of ['markHistoryStoppingPoint', 'mark'] as const) {
    const own = Object.prototype.hasOwnProperty.call(instance, name)
    const original = instance[name]
    instance[name] = (...args: unknown[]) => { onMark(); return original.apply(editor, args) }
    restore.push(() => { if (own) instance[name] = original; else delete instance[name] })
  }
  return () => restore.forEach((undo) => undo())
}

/**
 * Call only straight after the command for this panel has been published,
 * in the same call. `measure` returns the height the panel needs as drawn
 * after `render`, or undefined when it cannot tell.
 */
export function publishMeasuredHeight(
  editor: Editor,
  runtime: PresentationRuntime,
  panelId: string,
  render: () => void,
  measure: (currentHeight: number) => number | undefined,
): MeasuredHeightResult {
  const shape = getPanelShape(editor, panelId)
  const pageState = editor.getCurrentPageState()
  if (!shape) return { status: 'unavailable' }

  let written = false
  let marked = false
  const stopWatching = watchRecordWrites(editor, () => { written = true })
  const stopWatchingMarks = watchStoppingPoints(editor, () => { marked = true })
  let measured: number | undefined
  try {
    render()
    measured = measure(shape.props.h)
  } catch {
    measured = undefined
  } finally {
    stopWatchingMarks()
    stopWatching()
  }
  if (written) return { status: 'skipped', detail: 'intervening-change' }
  if (marked) return { status: 'skipped', detail: 'intervening-mark' }
  if (getPanelShape(editor, panelId) !== shape || editor.getCurrentPageState() !== pageState) return { status: 'skipped', detail: 'stale' }
  if (measured === undefined || !Number.isFinite(measured)) return { status: 'unavailable' }
  const h = Math.round(measured)
  if (h === shape.props.h) return { status: 'not-needed' }

  const prepared = preparePresentation(editor, runtime.currentBoardId(), [{ panelId, h }], undefined, { mode: 'presentation' })
  const result = publishPresentation(editor, prepared, 'fit panel', runtime, { joinOpenStep: true })
  switch (result.status) {
    case 'published': return { status: 'applied', h }
    case 'unchanged': return { status: 'not-needed' }
    case 'rejected': return { status: 'rejected', reason: result.reason }
    case 'contained': return { status: 'failed', error: result.error }
    case 'unsafe': return { status: 'unsafe', error: result.error }
  }
}
