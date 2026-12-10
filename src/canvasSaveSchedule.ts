import { boundedSaveDelay } from './noteSaveSchedule'

/**
 * When the Canvas is next captured for saving (Persistence P3B).
 *
 * A trailing delay of 150 ms after the latest change, bounded by a maximum
 * wait of 1 s from the first change not yet captured, so sustained activity (a
 * long drag, continuous panning) cannot put every save off. A completed
 * gesture is saved at once instead (App.tsx). The next change after a capture
 * starts a new interval.
 *
 * During a gesture still in progress (a panel being dragged, resized or
 * rotated) a change does not schedule the trailing capture: its intermediate
 * positions are not a finished action, and a slow or hesitating drag would
 * otherwise be saved at every pause. Only the maximum wait applies then, and
 * the completed gesture is saved at once.
 *
 * These are scheduling targets under normal operation, not durability
 * guarantees: a busy or throttled page, a slow or failing write, or the page
 * ending can all stretch the real interval.
 *
 * Changes are reported from the synchronous dirty-state boundary (the board
 * record side effects, canvasPersistence.ts), not from tldraw's store
 * listener, which runs an animation frame later and not at all in a hidden
 * tab: the interval starts when the change actually happens.
 */
export const CANVAS_SAVE_DEBOUNCE_MS = 150
export const CANVAS_SAVE_MAX_WAIT_MS = 1000

export interface SchedulerClock {
  now(): number
  setTimeout(callback: () => void, ms: number): number
  clearTimeout(id: number | undefined): void
}

const browserClock: SchedulerClock = {
  now: () => performance.now(),
  setTimeout: (callback, ms) => window.setTimeout(callback, ms),
  clearTimeout: (id) => window.clearTimeout(id),
}

export interface CanvasSaveScheduler {
  /** A change that will need saving was made now; `inGesture` when a gesture is still in progress. */
  change(inGesture?: boolean): void
  /** A capture has just covered every change so far: the interval ends. */
  settle(): void
  /** Forget any pending deadline (the board is being replaced, or the editor goes). */
  cancel(): void
  /** Whether a deadline is pending. */
  readonly pending: boolean
}

/** `due` runs when the deadline comes; it is expected to capture (and then call `settle`). */
export function createCanvasSaveScheduler(due: () => void, clock: SchedulerClock = browserClock): CanvasSaveScheduler {
  let timer: number | undefined
  let unsavedSince: number | null = null
  const clear = () => { clock.clearTimeout(timer); timer = undefined }
  return {
    change(inGesture = false) {
      const now = clock.now()
      if (unsavedSince === null) unsavedSince = now
      clear()
      const delay = inGesture
        ? Math.max(0, unsavedSince + CANVAS_SAVE_MAX_WAIT_MS - now)
        : boundedSaveDelay(now, unsavedSince, CANVAS_SAVE_DEBOUNCE_MS, CANVAS_SAVE_MAX_WAIT_MS)
      timer = clock.setTimeout(() => { timer = undefined; due() }, delay)
    },
    settle() { clear(); unsavedSince = null },
    cancel() { clear(); unsavedSince = null },
    get pending() { return timer !== undefined },
  }
}
