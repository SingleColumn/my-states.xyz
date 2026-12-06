import { unresolvedRecoveryCopies } from './noteRecovery'

/**
 * What the person is told about recovered writing (P2): a short notice when
 * unsaved writing was put back, a warning when it could not be copied for
 * recovery, and how many copies are kept for them to retrieve. An external
 * store, so only the control that shows it re-renders.
 */
export interface RecoveryNoticeState {
  /** Notes whose unsaved writing was put back this visit, for a one-off notice. */
  recovered: number
  /** Copies kept because they could not be applied safely. */
  unresolved: number
  /** A new conflict was found this visit: worth saying once. */
  newConflict: boolean
  /** Recovered writing could not be put back because storage refused it (P2F): kept, and worth saying. */
  restoreFailed: boolean
  warning: string | null
}

let state: RecoveryNoticeState = { recovered: 0, unresolved: 0, newConflict: false, restoreFailed: false, warning: null }
const listeners = new Set<() => void>()
const publish = (next: Partial<RecoveryNoticeState>) => {
  state = { ...state, ...next }
  listeners.forEach((listener) => listener())
}

export const recoveryNotices = {
  get: () => state,
  subscribe(listener: () => void) {
    listeners.add(listener)
    return () => { listeners.delete(listener) }
  },
  announceRecovered(count: number) { publish({ recovered: state.recovered + count }) },
  announceRestoreFailed() { publish({ restoreFailed: true }) },
  /** Counts the kept copies again; `found` says a conflict was found just now. */
  refreshConflicts(found = false) {
    const unresolved = unresolvedRecoveryCopies().length
    publish({ unresolved, newConflict: state.newConflict || (found && unresolved > 0) })
  },
  warn(message: string) { publish({ warning: message }) },
  dismissRecovered() { publish({ recovered: 0 }) },
  dismissConflictNotice() { publish({ newConflict: false, restoreFailed: false }) },
  dismissWarning() { publish({ warning: null }) },
}
