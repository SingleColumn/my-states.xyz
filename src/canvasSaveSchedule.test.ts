import { describe, expect, it } from 'vitest'
import { CANVAS_SAVE_DEBOUNCE_MS, CANVAS_SAVE_MAX_WAIT_MS, createCanvasSaveScheduler, type SchedulerClock } from './canvasSaveSchedule'
import { boundedSaveDelay, captureDelay } from './noteSaveSchedule'

/** A manual clock: time moves only when the test says so, and due timers then run in order. */
function manualClock() {
  let now = 0
  let next = 1
  const timers = new Map<number, { at: number; run: () => void }>()
  const clock: SchedulerClock = {
    now: () => now,
    setTimeout: (run, ms) => { const id = next++; timers.set(id, { at: now + ms, run }); return id },
    clearTimeout: (id) => { if (id !== undefined) timers.delete(id) },
  }
  const advance = (ms: number) => {
    const until = now + ms
    for (;;) {
      const due = [...timers].filter(([, t]) => t.at <= until).sort((a, b) => a[1].at - b[1].at)[0]
      if (!due) break
      timers.delete(due[0]); now = due[1].at; due[1].run()
    }
    now = until
  }
  return { clock, advance, pending: () => timers.size, now: () => now }
}

function setUp() {
  const time = manualClock()
  const captures: number[] = []
  const scheduler = createCanvasSaveScheduler(() => { captures.push(time.now()); scheduler.settle() }, time.clock)
  return { ...time, scheduler, captures }
}

describe('Canvas save scheduling (P3B)', () => {
  it('a single change is captured 150 ms later', () => {
    const t = setUp()
    t.scheduler.change()
    t.advance(149); expect(t.captures).toEqual([])
    t.advance(1); expect(t.captures).toEqual([CANVAS_SAVE_DEBOUNCE_MS])
    expect(t.pending()).toBe(0)
  })

  it('changes within 150 ms push the capture back, but never past 1 s after the first', () => {
    const t = setUp()
    for (let i = 0; i < 60; i++) { t.scheduler.change(); t.advance(40) }   // 2.4 s of continuous activity
    expect(t.captures).toEqual([1000, 2000])
    // The deadline was not restarted by each change: captures at 1 s intervals from each interval's first change.
    t.advance(CANVAS_SAVE_MAX_WAIT_MS)
    expect(t.captures).toEqual([1000, 2000, 2400 - 40 + 150])
  })

  it('after a capture the next change starts a new interval', () => {
    const t = setUp()
    t.scheduler.change(); t.advance(150)
    t.advance(5000)
    t.scheduler.change(); t.advance(150)
    expect(t.captures).toEqual([150, 5300])
  })

  it('a capture made sooner (a completed gesture, a flush) settles the deadline: no duplicate', () => {
    const t = setUp()
    t.scheduler.change(); t.advance(50)
    t.scheduler.settle()
    t.advance(2000)
    expect(t.captures).toEqual([])
    expect(t.scheduler.pending).toBe(false)
  })

  it('cancel drops a deadline (a board load, the editor going) and the interval with it', () => {
    const t = setUp()
    for (let i = 0; i < 9; i++) { t.scheduler.change(); t.advance(100) }   // 900 ms of activity, nothing due yet
    expect(t.captures).toEqual([])
    t.scheduler.cancel()
    t.advance(500)
    expect(t.captures).toEqual([])
    // A later change starts afresh: its own 150 ms, not the old interval's 1 s deadline.
    t.scheduler.change(); t.advance(149); expect(t.captures).toEqual([]); t.advance(1)
    expect(t.captures).toEqual([1550])
  })

  it('a deadline whose capture was refused (unsafe, loading) leaves no stale interval behind', () => {
    const time = manualClock()
    const fired: number[] = []
    // As saveNow does when it may not capture: it settles without capturing.
    const scheduler = createCanvasSaveScheduler(() => { fired.push(time.now()); scheduler.settle() }, time.clock)
    scheduler.change(); time.advance(150)
    scheduler.change(); time.advance(149)
    expect(fired).toEqual([150])
    time.advance(1)
    expect(fired).toEqual([150, 300])
  })

  it('a gesture in progress is saved only by the maximum wait, never at a pause in it', () => {
    const t = setUp()
    // A slow drag: a move every 200 ms (longer than the 150 ms delay) for 2.5 s.
    for (let i = 0; i < 13; i++) { t.scheduler.change(true); t.advance(200) }
    expect(t.captures).toEqual([1000, 2000])
    // An ordinary change after the gesture: the trailing delay again.
    t.scheduler.change(false); t.advance(150)
    expect(t.captures).toEqual([1000, 2000, 2750])
  })

  it('the shared delay helper keeps Writing\'s timing exactly as it was', () => {
    expect(captureDelay(0, 0)).toBe(250)
    expect(captureDelay(1900, 0)).toBe(100)
    expect(captureDelay(2500, 0)).toBe(0)
    expect(boundedSaveDelay(0, 0, 150, 1000)).toBe(150)
    expect(boundedSaveDelay(950, 0, 150, 1000)).toBe(50)
  })
})
