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
const listeners = new Set<() => void>()

/**
 * A board whose saved presentation was written by a newer version of the
 * app (Stage 1, Step 5): this version cannot read it, and a save from here
 * would pair a changed document with presentation facts that no longer
 * describe it. So, while that board is open, its canvas is held as it was
 * saved -- nothing on it changes and nothing of it is saved. Unlike the
 * unsafe state above, nothing has gone wrong: the board can be looked at,
 * exported, duplicated and left for another board, and writing carries on.
 * "Reset panel layout" is the deliberate way to edit it here (App.tsx); it
 * replaces what this version cannot read.
 */
let compatibilityHold: string | null = null

/** What a refused request is told while a board is held for a newer version. */
export const NEWER_VERSION_HOLD_MESSAGE = 'This board was last saved by a newer version of my-states, and this version cannot read all of its layout. To keep that layout safe, the canvas is not changed or saved here. You can still look at it, export it and write in your notes. To edit it here anyway, use "Reset panel layout".'

/** The message for a request refused because the canvas cannot change now. */
export function canvasPausedMessage(): string {
  return safety.status === 'ok' && compatibilityHold !== null ? NEWER_VERSION_HOLD_MESSAGE : CANVAS_PAUSED_MESSAGE
}

/** The board held for a newer version, if any. */
export function getCompatibilityHold(): string | null {
  return compatibilityHold
}

/**
 * Holds the open board (see compatibilityHold), or releases it (null).
 * Released before another board is loaded and when the person resets the
 * layout. Holding turns read-only on (the guard below keeps it on).
 * Releasing leaves read-only as it is: a board operation in progress holds
 * the canvas read-only as its input pause and lifts it itself; the reset
 * that continues editing lifts it explicitly (App.tsx).
 */
export function setCompatibilityHold(editor: Editor | null, boardId: string | null) {
  compatibilityHold = boardId
  try {
    if (boardId !== null) editor?.updateInstanceState({ isReadonly: true })
  } catch {
    // The guard still applies at the next change of the instance record.
  }
  for (const listener of listeners) listener()
}

/**
 * Opening, creating, deleting, duplicating or importing a board would put
 * another board on a stopped canvas: it would open read-only, could not
 * start a note, and would be the board a reload brings back instead of
 * the one that failed. So those wait for the reload too.
 */
export function assertBoardsCanChange() {
  if (safety.status === 'unsafe') throw new Error(BOARD_CHANGE_PAUSED_MESSAGE)
}

export function getCanvasSafety(): CanvasSafety {
  return safety
}

export function subscribeCanvasSafety(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

/** False once the canvas has stopped accepting changes, or while the open board is held for a newer version. */
export function canChangeCanvas(): boolean {
  return safety.status === 'ok' && compatibilityHold === null
}

/** Whether the board's document may be saved. Never while it is held for a newer version. */
export function canSaveCanvas(): boolean {
  if (compatibilityHold !== null) return false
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
    (safety.status === 'unsafe' || compatibilityHold !== null) && !next.isReadonly ? { ...next, isReadonly: true } : next
  ))
}

/** For tests only. */
export function resetCanvasSafetyForTests() {
  safety = { status: 'ok' }
  compatibilityHold = null
  for (const listener of listeners) listener()
}
