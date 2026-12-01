import type { Editor } from 'tldraw'

/**
 * Whether the canvas can still be trusted for editing.
 *
 * Almost always it can. The exception is a presentation change that failed
 * in a way the app could not fully recover from: tldraw's undo history may
 * then hold a change that was rejected, or the board's records may not be
 * known to be what they were before. Continuing would risk bringing that
 * rejected change back through undo or redo, or saving it.
 *
 * In that state the canvas stops changing until the page is reloaded:
 * no moving or resizing, no panel commands, no automatic resizing, no
 * canvas undo or redo, and, when the records themselves cannot be
 * trusted, no saving of the board either. Writing carries on, because
 * notes are kept and saved separately from the canvas.
 *
 * It lasts for the life of the page: a reload is the way out.
 */
export type CanvasSafety =
  | { status: 'ok' }
  | { status: 'unsafe'; reason: string; persistenceSuspended: boolean }

/** What a refused request is told while the canvas is stopped. */
export const CANVAS_PAUSED_MESSAGE = 'The canvas is paused after a problem arranging your panels, so this cannot be changed now. Reload the page to continue. Your writing is not affected.'

const BOARD_CHANGE_PAUSED_MESSAGE = 'The canvas is paused after a problem arranging your panels. Reload the page before opening, adding or removing boards. Your writing is not affected.'

let safety: CanvasSafety = { status: 'ok' }

/**
 * Opening, creating, deleting, duplicating or importing a board would put
 * another board on a stopped canvas: it would open read-only, could not
 * start a note, and would be the board a reload brings back instead of
 * the one that failed. So those wait for the reload too.
 */
export function assertBoardsCanChange() {
  if (safety.status === 'unsafe') throw new Error(BOARD_CHANGE_PAUSED_MESSAGE)
}
const listeners = new Set<() => void>()

export function getCanvasSafety(): CanvasSafety {
  return safety
}

export function subscribeCanvasSafety(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

/** False once the canvas has stopped accepting changes. */
export function canChangeCanvas(): boolean {
  return safety.status === 'ok'
}

/** Whether the board's document may be saved. */
export function canSaveCanvas(): boolean {
  return safety.status === 'ok' || !safety.persistenceSuspended
}

/**
 * Stops the canvas changing. Once persistence is suspended it stays
 * suspended: a later, milder failure must not lift it again.
 */
export function enterUnsafeCanvasMode(editor: Editor | null, reason: string, persistenceSuspended: boolean) {
  const alreadySuspended = safety.status === 'unsafe' && safety.persistenceSuspended
  safety = { status: 'unsafe', reason, persistenceSuspended: persistenceSuspended || alreadySuspended }
  // tldraw's read-only mode is what stops the canvas: its tools stop
  // editing, its own commands refuse to create, change or delete shapes,
  // and its undo and redo shortcuts switch off. The guard installed below
  // keeps it on.
  try {
    editor?.updateInstanceState({ isReadonly: true })
  } catch {
    // The guard still applies at the next change of the instance record.
  }
  for (const listener of listeners) listener()
}

/**
 * Keeps the canvas read-only while it is unsafe. Several parts of the app
 * switch read-only off when they finish (a board operation, Moment View,
 * opening a board), so rather than teach each of them about this state,
 * the instance record is held read-only at the one place every change to
 * it passes through.
 */
export function installCanvasSafetyGuard(editor: Editor): () => void {
  return editor.sideEffects.registerBeforeChangeHandler('instance', (_previous, next) => (
    safety.status === 'unsafe' && !next.isReadonly ? { ...next, isReadonly: true } : next
  ))
}

/** For tests only. */
export function resetCanvasSafetyForTests() {
  safety = { status: 'ok' }
  for (const listener of listeners) listener()
}
