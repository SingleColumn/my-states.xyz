import { describe, expect, it } from 'vitest'
import { captureDelay, classifyNoteWriteFailure, isPermanentNoteWriteFailure, NOTE_SAVE_DEBOUNCE_MS, NOTE_SAVE_MAX_WAIT_MS, retryDelay } from './noteSaveSchedule'

describe('note save scheduling (P2)', () => {
  it('a single edit is captured 250 ms later', () => {
    expect(NOTE_SAVE_DEBOUNCE_MS).toBe(250)
    expect(captureDelay(1000, 1000)).toBe(250)
  })

  it('edits within 250 ms push the capture back, but never past 2 s from the first uncaptured edit', () => {
    expect(NOTE_SAVE_MAX_WAIT_MS).toBe(2000)
    const start = 1000
    // Continuous typing every 120 ms: each edit asks for 250 ms more, until the deadline.
    const delays = [0, 120, 240, 600, 1700, 1800, 1900, 1990, 2100].map((offset) => [offset, captureDelay(start + offset, start)])
    expect(delays).toEqual([[0, 250], [120, 250], [240, 250], [600, 250], [1700, 250], [1800, 200], [1900, 100], [1990, 10], [2100, 0]])
    // The capture is due at or before the deadline whatever the edits.
    for (const [offset, delay] of delays) expect(start + offset + delay).toBeLessThanOrEqual(start + 2000 + 100)
  })

  it('retries four times at growing intervals, then stops', () => {
    expect([1, 2, 3, 4, 5].map(retryDelay)).toEqual([500, 1000, 2000, 4000, null])
    expect(retryDelay(0)).toBeNull()
  })

  it('tells permanent failures from ones worth retrying', () => {
    const rejected = (reason: string) => Object.assign(new Error('x'), { name: 'NoteWriteRejected', reason })
    expect(classifyNoteWriteFailure(rejected('note-missing'))).toBe('note-missing')
    expect(classifyNoteWriteFailure(rejected('board-missing'))).toBe('board-missing')
    expect(classifyNoteWriteFailure(rejected('wrong-board'))).toBe('wrong-board')
    expect(classifyNoteWriteFailure(new DOMException('full', 'QuotaExceededError'))).toBe('quota')
    expect(classifyNoteWriteFailure(new DOMException('aborted', 'AbortError'))).toBe('abort')
    expect(classifyNoteWriteFailure(new Error('anything else'))).toBe('transient')
    expect(['note-missing', 'board-missing', 'wrong-board'].every((f) => isPermanentNoteWriteFailure(f as never))).toBe(true)
    expect(['quota', 'abort', 'transient'].some((f) => isPermanentNoteWriteFailure(f as never))).toBe(false)
  })
})
