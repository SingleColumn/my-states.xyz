/**
 * When a note's writing is next captured for saving (Persistence P2).
 *
 * A trailing debounce of 250 ms after the latest edit, bounded by a maximum
 * wait of 2 s from the first edit not yet captured. Continuous typing can
 * push the trailing save back, but never past the deadline, which is set by
 * the first unsaved edit and only cleared when a capture is taken. The next
 * edit after a capture starts a new interval.
 *
 * These are scheduling targets under normal operation: a busy main thread, a
 * throttled background tab or a failing write can make the real interval
 * longer, and nothing here makes a write durable by itself.
 */
export const NOTE_SAVE_DEBOUNCE_MS = 250
export const NOTE_SAVE_MAX_WAIT_MS = 2000

/** Bounded automatic retry of a failed note write: four attempts, then wait for the person or the next edit. */
export const NOTE_SAVE_RETRY_DELAYS_MS = [500, 1000, 2000, 4000] as const

/**
 * Milliseconds from `now` until a capture is due: `debounceMs` after the
 * latest change, but never later than `maxWaitMs` after the first change not
 * yet captured (`unsavedSince`). Shared by the Writing and Canvas schedulers,
 * each with its own timing (P3B).
 */
export function boundedSaveDelay(now: number, unsavedSince: number, debounceMs: number, maxWaitMs: number): number {
  return Math.max(0, Math.min(now + debounceMs, unsavedSince + maxWaitMs) - now)
}

/** Milliseconds from `now` until the capture is due, given when the unsaved interval began. */
export function captureDelay(now: number, unsavedSince: number): number {
  return boundedSaveDelay(now, unsavedSince, NOTE_SAVE_DEBOUNCE_MS, NOTE_SAVE_MAX_WAIT_MS)
}

/** The delay before retry number `attempt` (1-based), or null once the attempts are used up. */
export function retryDelay(attempt: number): number | null {
  return attempt >= 1 && attempt <= NOTE_SAVE_RETRY_DELAYS_MS.length ? NOTE_SAVE_RETRY_DELAYS_MS[attempt - 1] : null
}

/** What kind of failure a note write met: whether trying again later can help. */
export type NoteWriteFailure = 'transient' | 'abort' | 'quota' | 'note-missing' | 'board-missing' | 'wrong-board'

export function classifyNoteWriteFailure(error: unknown): NoteWriteFailure {
  if (error && typeof error === 'object' && 'reason' in error && (error as { name?: string }).name === 'NoteWriteRejected') {
    const reason = (error as { reason: string }).reason
    if (reason === 'note-missing' || reason === 'board-missing' || reason === 'wrong-board') return reason
  }
  const name = error && typeof error === 'object' && 'name' in error ? String((error as { name: unknown }).name) : ''
  if (name === 'QuotaExceededError') return 'quota'
  if (name === 'AbortError') return 'abort'
  return 'transient'
}

/** Failures no retry can fix: the note or its board is gone, or the note moved. */
export const isPermanentNoteWriteFailure = (failure: NoteWriteFailure) => failure === 'note-missing' || failure === 'board-missing' || failure === 'wrong-board'
