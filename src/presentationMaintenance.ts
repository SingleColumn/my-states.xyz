import { react, type Editor } from 'tldraw'
import { canChangeCanvas, enterUnsafeCanvasMode } from './canvasSafety'
import { checkPanelGeometry } from './panelLayout'
import type { PanelShape } from './panelShapeSchema'
import { getPanelShape } from './panelStore'
import { runAsPresentationWrite, type PresentationRuntime } from './presentationPublication'
import { getActiveFullScreenPanelId } from './presentationRestoration'
import { deepEqual } from './utils'

/**
 * Keeping a temporary presentation fitted to its surroundings (Step 4,
 * category C): a full-screen panel filling the window as the window, camera
 * or toolbar change; a focused or search-collapsed Music panel following its
 * player as the canvas zooms.
 *
 * These heights and rectangles carry no decision of the person's: they are
 * worked out again from the surroundings whenever those change, and what the
 * panel goes back to afterwards is kept exactly in the restoration facts.
 * So they are written outside the undo history, and undo or redo putting an
 * older one back is simply corrected again.
 *
 * Written through `store.mergeRemoteChanges`, the store's public way to write
 * without the undo history taking it in (tldraw records only the store's own
 * 'user' changes), rather than `editor.run`, which turns any failure into a
 * crash of the editor. A failure here is contained: the write is checked to
 * have been rolled back, and the canvas stops if it cannot be shown to have
 * been. The undo history is never involved, so it is never cleared.
 *
 * Never run inside another write: callers schedule it after the change that
 * prompted it has finished (a microtask), and mergeRemoteChanges refuses to
 * run inside an atomic operation in any case.
 */

export type MaintenanceResult = 'written' | 'unchanged' | 'refused' | 'contained' | 'unsafe'

export interface MaintenanceContext {
  runtime: PresentationRuntime
  /** The board the editor shows is still the one this belongs to, and is not being loaded. */
  isCurrent(): boolean
}

/** Whether the canvas may be changed by the app itself now: writable, safe, and no drag, resize or rotation under way. */
export function canMaintain(editor: Editor, context: MaintenanceContext): boolean {
  if (!canChangeCanvas() || !context.isCurrent() || editor.getIsReadonly()) return false
  // A gesture cancelled with Escape rolls back to where it started and would
  // take this write with it; the maintenance runs again when the gesture ends.
  return editor.isIn('select.idle') || editor.isIn('hand')
}

/** Writes a maintained rectangle or height to one panel, outside the undo history. */
export function writeMaintainedGeometry(editor: Editor, context: MaintenanceContext, panelId: string, next: { x?: number; y?: number; w?: number; h?: number }): MaintenanceResult {
  if (!canMaintain(editor, context)) return 'refused'
  const shape = getPanelShape(editor, panelId)
  if (!shape || shape.isLocked || !shape.props.visible || shape.parentId !== editor.getCurrentPageId()) return 'refused'
  const record: PanelShape = { ...shape, x: next.x ?? shape.x, y: next.y ?? shape.y, props: { ...shape.props, w: next.w ?? shape.props.w, h: next.h ?? shape.props.h } }
  if (deepEqual(record, shape)) return 'unchanged'
  if (checkPanelGeometry(shape.props.panel.type, shape.props.focusView, { x: record.x, y: record.y, w: record.props.w, h: record.props.h }, { allowFittedHeight: true })) return 'refused'
  try {
    editor.store.schema.validateRecord(editor.store, record, 'updateRecord', shape)
  } catch {
    return 'refused'
  }

  let saveCaptured: (() => void) | null = null
  try {
    saveCaptured = context.runtime.captureUnsavedBoard?.() ?? null
  } catch {
    return 'refused'
  }
  try {
    runAsPresentationWrite(() => editor.store.mergeRemoteChanges(() => editor.store.put([record])))
    return 'written'
  } catch {
    let restored = false
    try {
      restored = deepEqual(editor.getShape(shape.id), shape)
    } catch {
      restored = false
    }
    if (restored) return 'contained'
    if (saveCaptured) {
      try { saveCaptured() } catch { /* saving stops either way */ }
    }
    enterUnsafeCanvasMode(editor, 'maintenance-not-restored', true)
    return 'unsafe'
  }
}

export interface FullScreenMaintenanceOptions extends MaintenanceContext {
  /** The full-screen rectangle for the window and camera now (the same calculation the command uses). Read reactively. */
  boundsFor(editor: Editor): { x: number; y: number; w: number; h: number }
}

/**
 * Keeps the full-screen panel filling the window: whenever the full-screen
 * panel, its record, the window, the camera, the toolbar, read-only or the
 * current tool changes, the rectangle is worked out again and written if it
 * differs. Equality is exact: the same calculation on the same inputs gives
 * the same numbers, so a stable window writes nothing.
 */
export function startFullScreenMaintenance(editor: Editor, options: FullScreenMaintenanceOptions): () => void {
  let scheduled = false
  let stopped = false
  // A write that failed and was rolled back is not tried again for the same
  // record and rectangle: the rollback is itself a change that wakes this up,
  // and retrying would loop. Any new input (window, camera, record) tries again.
  let failed: { shape: PanelShape; key: string } | null = null
  const run = () => {
    scheduled = false
    if (stopped) return
    const panelId = getActiveFullScreenPanelId(editor)
    if (!panelId) return
    const shape = getPanelShape(editor, panelId)
    if (!shape) return
    const bounds = options.boundsFor(editor)
    if (shape.x === bounds.x && shape.y === bounds.y && shape.props.w === bounds.w && shape.props.h === bounds.h) return
    const key = JSON.stringify(bounds)
    if (failed && failed.shape === shape && failed.key === key) return
    const result = writeMaintainedGeometry(editor, options, panelId, bounds)
    failed = result === 'contained' ? { shape, key } : null
  }
  const stop = react('full-screen maintenance', () => {
    // Everything the rectangle, or whether it may be written, depends on.
    const panelId = getActiveFullScreenPanelId(editor)
    if (panelId) getPanelShape(editor, panelId)
    if (panelId) options.boundsFor(editor)
    editor.getIsReadonly()
    editor.isIn('select.idle')
    if (!panelId || scheduled) return
    scheduled = true
    queueMicrotask(run)
  })
  return () => { stopped = true; stop() }
}
