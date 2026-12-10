import type { RecordsDiff, TLInstancePageState, TLRecord, TLStore } from 'tldraw'
import { PRESENTATION_META_KEY } from './presentationRestoration'
import { deepEqual } from './utils'

/** What a board keeps: every document record (shapes, pages, bindings,
 * assets, the document itself) plus the camera. The camera is session-scoped
 * in tldraw, but a board reopens where it was left, so its moves count.
 * Hover, cursor, selection and the read-only flag live on the other session
 * records (`instance`, `instance_page_state`, `pointer`) and are not part of
 * a board; a change to only those must not write the board again. */
export function isBoardRecordType(store: TLStore, typeName: TLRecord['typeName']): boolean {
  return typeName === 'camera' || store.scopedTypes.document.has(typeName)
}

/** What the store has told the saver since the page loaded. Diagnostic only:
 * the Developer panel report shows it so "hover and selection do not write
 * the board" can be seen to hold, not just trusted. */
export const saveActivity = { storeUpdates: 0, boardUpdates: 0, writes: 0 }

export function diffChangesBoard(store: TLStore, diff: RecordsDiff<TLRecord>): boolean {
  const touches = (records: Record<string, TLRecord>) =>
    Object.values(records).some((record) => isBoardRecordType(store, record.typeName))
  return touches(diff.added)
    || touches(diff.removed)
    || Object.values(diff.updated).some(([, next]) => isBoardRecordType(store, next.typeName))
}

/**
 * Whether a change touched the board's presentation facts (the page's
 * restoration metadata). Since Step 5 they are saved with the board, so a
 * change to them alone -- the search put away with no geometry change, its
 * undo -- is a change to save. Other session state (selection, hover) is not.
 */
export function presentationFactsChanged(previous: TLInstancePageState, next: TLInstancePageState): boolean {
  return !deepEqual(previous.meta[PRESENTATION_META_KEY], next.meta[PRESENTATION_META_KEY])
}

export function diffChangesPresentation(diff: RecordsDiff<TLRecord>): boolean {
  return Object.values(diff.updated).some(([previous, next]) => next.typeName === 'instance_page_state' && presentationFactsChanged(previous as TLInstancePageState, next as TLInstancePageState))
}

/**
 * Whether the board has changed since it was last saved, known at once.
 *
 * The saver hears about changes a frame late (see below), so it cannot say
 * whether a change made a moment ago is still unsaved. Before a grouped
 * presentation change, the app saves any such change first: if the grouped
 * change then fails in a way that stops board saving, the earlier valid
 * work has already been handed to storage.
 *
 * A change rolled back by a failed transaction may still leave the flag
 * set; that costs one extra save, never a missed one.
 */
export function createUnsavedCanvasTracker(store: TLStore, onChange?: (unsaved: boolean) => void) {
  let unsaved = false
  // P3B: reported at once, from inside the store transaction, so the save
  // schedule and the save status start when the change actually happens (the
  // store listener only hears of it an animation frame later).
  const markUnsaved = () => { unsaved = true; onChange?.(true) }
  const unregister = (Object.keys(store.schema.types) as TLRecord['typeName'][])
    .filter((typeName) => isBoardRecordType(store, typeName))
    .flatMap((typeName) => [
      store.sideEffects.registerAfterCreateHandler(typeName, markUnsaved),
      store.sideEffects.registerAfterChangeHandler(typeName, markUnsaved),
      store.sideEffects.registerAfterDeleteHandler(typeName, markUnsaved),
    ])
  // The presentation facts are saved with the board (Step 5).
  unregister.push(store.sideEffects.registerAfterChangeHandler('instance_page_state', (previous, next) => {
    if (presentationFactsChanged(previous, next)) markUnsaved()
  }))
  return {
    hasUnsavedChanges: () => unsaved,
    markSaved: () => { unsaved = false; onChange?.(false) },
    dispose: () => unregister.forEach((dispose) => dispose()),
  }
}

/** Store.listen waits for an animation frame. Hidden tabs may never deliver
 * one, including when commands or lookups change a document already hidden.
 * Observe completed atomic operations and snapshot after the transaction,
 * coalescing synchronous changes without depending on a frame or timer.
 * The operation-complete handler carries no diff, so the record types the
 * board keeps mark the operation as one worth saving as they change. */
export function registerHiddenCanvasPersistence(
  store: TLStore,
  shouldSave: () => boolean,
  save: () => void,
) {
  let changed = false
  let pending = false
  let disposed = false
  const markChanged = () => { changed = true }
  const unregisterChanges = (Object.keys(store.schema.types) as TLRecord['typeName'][])
    .filter((typeName) => isBoardRecordType(store, typeName))
    .flatMap((typeName) => [
      store.sideEffects.registerAfterCreateHandler(typeName, markChanged),
      store.sideEffects.registerAfterChangeHandler(typeName, markChanged),
      store.sideEffects.registerAfterDeleteHandler(typeName, markChanged),
    ])
  unregisterChanges.push(store.sideEffects.registerAfterChangeHandler('instance_page_state', (previous, next) => {
    if (presentationFactsChanged(previous, next)) changed = true
  }))
  const unregister = store.sideEffects.registerOperationCompleteHandler(() => {
    const touchedBoard = changed
    changed = false
    if (!touchedBoard || pending || !shouldSave()) return
    pending = true
    queueMicrotask(() => {
      pending = false
      if (!disposed && shouldSave()) save()
    })
  })
  return () => {
    disposed = true
    unregister()
    unregisterChanges.forEach((unregisterChange) => unregisterChange())
  }
}
