import type { Note, RecoveredFrom } from './types'
import { committedIdentity, createRevision, createToken } from './noteRevision'
import { noteTitleFromMarkdown } from './noteTitle'

/**
 * A temporary local copy of writing not yet saved (Persistence P2, hardened
 * in P2F).
 *
 * When the page is hidden or left, an IndexedDB write started then may never
 * finish (P1 report, G). So each note with writing not yet confirmed saved is
 * also written, synchronously, to localStorage. It is not a second note store:
 * it records uncommitted writing *relative to the committed version it was
 * made from*, and is removed once that writing is confirmed saved.
 *
 * Every capture is **immutable** and has a key of its own:
 *
 *   mic:note-recovery:v2:<noteId>:<writerId>:<captureId>
 *
 * written once and never rewritten. Another page can therefore remove a
 * capture it has read, or mark it, without ever touching different writing:
 * newer writing always has a different key (P2F report, C: with one mutable
 * key per page, a starting page could delete or overwrite a capture written
 * after it read the key). A page replaces its own capture by writing the new
 * one first and only then removing the old one, so a refused write leaves the
 * earlier capture in place.
 *
 * Whether a capture could not be applied is kept beside it, under its own key
 * (`mic:note-recovery-state:v2:<captureKey suffix>`), never inside it.
 *
 * Captures from P2 (`mic:note-recovery:v1:<noteId>:<writerId>`) are still
 * read, applied when safe, and offered for retrieval; nothing writes them now.
 *
 * The copy holds the note's Markdown, which carries everything the editor can
 * hold (P2 report, G: verified by round trip). It never leaves the browser.
 */

export const RECOVERY_KEY_PREFIX = 'mic:note-recovery:v2:'
export const LEGACY_RECOVERY_KEY_PREFIX = 'mic:note-recovery:v1:'
export const RECOVERY_STATE_PREFIX = 'mic:note-recovery-state:v2:'

/** This page's identity as a writer of recovery copies: new on every page load. */
export const WRITER_ID = createToken('writer')

export type RecoveryCaptureEvent = 'hidden' | 'pagehide'

export interface NoteRecoveryRecord {
  version: 2
  /** This capture. Part of its key; never reused. */
  captureId: string
  /** The page that wrote it. */
  writerId: string
  /** That page's editing of the note it was captured from (generations are ordered only within it). */
  lineageId: string
  boardId: string
  noteId: string
  /** The committed version the page last knew the note to be. */
  baseRevision: string
  /** Versions the page captured for saving and may have committed, but had not seen confirmed. */
  pendingRevisions: string[]
  /** Order of edits within the lineage. */
  generation: number
  capturedAt: number
  /** The lifecycle event the capture was taken at. Describes this capture only; recovery does not depend on it. */
  capturedOn: RecoveryCaptureEvent
  title: string
  markdown: string
}

/** A P2 capture (version 1), still read so its writing is never lost. */
interface LegacyRecoveryRecord {
  version: 1
  recoveryId: string
  writerId: string
  boardId: string
  noteId: string
  baseRevision: string
  pendingRevisions: string[]
  generation: number
  capturedAt: number
  final: boolean
  title: string
  markdown: string
  conflict?: RecoveryState
}

export type RecoveryConflictReason = 'changed' | 'competing' | 'deleted-note' | 'deleted-board' | 'unreadable' | 'restore-failed'

export interface RecoveryState { reason: RecoveryConflictReason; detectedAt: number }

export const recoveryKey = (record: Pick<NoteRecoveryRecord, 'noteId' | 'writerId' | 'captureId'>) => `${RECOVERY_KEY_PREFIX}${record.noteId}:${record.writerId}:${record.captureId}`

const stateKeyOf = (captureKey: string) => captureKey.startsWith(RECOVERY_KEY_PREFIX)
  ? `${RECOVERY_STATE_PREFIX}${captureKey.slice(RECOVERY_KEY_PREFIX.length)}`
  : `${RECOVERY_STATE_PREFIX}legacy:${captureKey.slice(LEGACY_RECOVERY_KEY_PREFIX.length)}`

const isString = (value: unknown): value is string => typeof value === 'string'
const isStringList = (value: unknown): value is string[] => Array.isArray(value) && value.every(isString)

export function parseRecoveryRecord(raw: string | null): NoteRecoveryRecord | null {
  if (!raw) return null
  try {
    const value = JSON.parse(raw) as Partial<NoteRecoveryRecord> & Partial<LegacyRecoveryRecord>
    if (value.version === 2) {
      if (![value.captureId, value.writerId, value.lineageId, value.boardId, value.noteId, value.baseRevision, value.title, value.markdown].every(isString)) return null
      if (!isStringList(value.pendingRevisions) || typeof value.generation !== 'number' || typeof value.capturedAt !== 'number') return null
      if (value.capturedOn !== 'hidden' && value.capturedOn !== 'pagehide') return null
      return value as NoteRecoveryRecord
    }
    if (value.version === 1) {
      if (![value.recoveryId, value.writerId, value.boardId, value.noteId, value.baseRevision, value.title, value.markdown].every(isString)) return null
      if (!isStringList(value.pendingRevisions) || typeof value.generation !== 'number' || typeof value.capturedAt !== 'number' || typeof value.final !== 'boolean') return null
      // A P2 page kept one copy per note: its whole editing of the note is one lineage.
      return {
        version: 2, captureId: value.recoveryId!, writerId: value.writerId!, lineageId: `legacy:${value.writerId}`,
        boardId: value.boardId!, noteId: value.noteId!, baseRevision: value.baseRevision!, pendingRevisions: value.pendingRevisions,
        generation: value.generation, capturedAt: value.capturedAt, capturedOn: value.final ? 'pagehide' : 'hidden', title: value.title!, markdown: value.markdown!,
      }
    }
    return null
  } catch {
    return null
  }
}

function parseState(raw: string | null): RecoveryState | null {
  if (!raw) return null
  try {
    const value = JSON.parse(raw) as Partial<RecoveryState>
    return isString(value.reason) && typeof value.detectedAt === 'number' ? value as RecoveryState : null
  } catch {
    return null
  }
}

export interface StoredRecovery {
  key: string
  /** Exactly what is stored, as read: what the person is shown, and what a discard must still find. */
  raw: string
  record: NoteRecoveryRecord | null
  /** Why it could not be applied, once that is known. */
  state: RecoveryState | null
  legacy: boolean
}

/** Every recovery capture in this browser (for this origin), readable or not, with its state. */
export function listRecoveryCopies(storage: Storage = window.localStorage): StoredRecovery[] {
  const found: StoredRecovery[] = []
  try {
    const keys: string[] = []
    for (let index = 0; index < storage.length; index++) {
      const key = storage.key(index)
      if (key && (key.startsWith(RECOVERY_KEY_PREFIX) || key.startsWith(LEGACY_RECOVERY_KEY_PREFIX))) keys.push(key)
    }
    for (const key of keys) {
      const raw = storage.getItem(key)
      if (raw === null) continue
      const legacy = key.startsWith(LEGACY_RECOVERY_KEY_PREFIX)
      const record = parseRecoveryRecord(raw)
      let state = parseState(storage.getItem(stateKeyOf(key)))
      if (!state && legacy && record) {
        // A P2 copy kept its conflict inside itself.
        try { state = (JSON.parse(raw) as LegacyRecoveryRecord).conflict ?? null } catch { state = null }
      }
      found.push({ key, raw, record, state, legacy })
    }
  } catch {
    // Storage unavailable: there is nothing to recover from it.
  }
  return found
}

/** Writes a new capture under its own key; null (writing nothing) if the browser refuses. */
export function writeRecoveryCopy(record: NoteRecoveryRecord, storage: Storage = window.localStorage): string | null {
  const key = recoveryKey(record)
  try {
    storage.setItem(key, JSON.stringify(record))
    return key
  } catch {
    return null
  }
}

/**
 * Replaces this page's own previous capture of a note with a new one (P2F).
 *
 * The new capture is written first, under its own key, and only then is the
 * previous one removed. If the browser refuses the new one -- near the
 * storage quota, holding both a large note's old and new capture may not fit
 * -- the previous capture is set aside for one more attempt and put back, as
 * it was, if that fails too. So a refused replacement always leaves the
 * earlier capture in place, and a note too large to hold twice can still be
 * replaced. Only this page ever writes its own capture, so nothing else can
 * change it in between; another page may only remove it, and then nothing is
 * put back.
 */
export function replaceRecoveryCopy(record: NoteRecoveryRecord, previousKey: string | null, storage: Storage = window.localStorage): string | null {
  const key = writeRecoveryCopy(record, storage)
  if (key !== null) {
    if (previousKey) removeRecoveryCopy(previousKey, storage)
    return key
  }
  if (!previousKey) return null
  let previous: string | null
  try { previous = storage.getItem(previousKey) } catch { return null }
  if (previous === null) return null
  try { storage.removeItem(previousKey) } catch { return null }
  const retried = writeRecoveryCopy(record, storage)
  if (retried !== null) {
    try { storage.removeItem(stateKeyOf(previousKey)) } catch { /* its state goes with it, or is cleared later */ }
    return retried
  }
  try { storage.setItem(previousKey, previous) } catch { /* the space it held was just freed */ }
  return null
}

/**
 * Removes one capture, and its state. Safe whoever calls it: a v2 capture's
 * content never changes, so removing the key removes exactly what was read.
 */
export function removeRecoveryCopy(key: string, storage: Storage = window.localStorage) {
  try {
    storage.removeItem(key)
    storage.removeItem(stateKeyOf(key))
  } catch { /* storage unavailable */ }
}

/**
 * Removes a capture only if it is still exactly what the person was shown
 * (`raw`). A v2 capture never changes, so this only matters for a P2 copy, which
 * a P2 page still open could rewrite. False if it was not there as shown.
 */
export function discardRecoveryCopy(key: string, raw: string, storage: Storage = window.localStorage): boolean {
  try {
    if (storage.getItem(key) !== raw) return false
  } catch {
    return false
  }
  removeRecoveryCopy(key, storage)
  return true
}

/** Records why a capture could not be applied, beside it, without touching it. */
export function markRecoveryState(key: string, reason: RecoveryConflictReason, storage: Storage = window.localStorage) {
  try {
    const existing = parseState(storage.getItem(stateKeyOf(key)))
    if (existing && existing.reason === reason) return
    // Only for a capture still there: a state with nothing beside it would be noise.
    if (storage.getItem(key) === null) return
    storage.setItem(stateKeyOf(key), JSON.stringify({ reason, detectedAt: existing?.detectedAt ?? Date.now() }))
  } catch { /* the capture stays as it was: still retrievable */ }
}

/** States left behind by a capture removed in between (its own page removed it, say). */
function removeOrphanStates(storage: Storage) {
  try {
    const orphans: string[] = []
    for (let index = 0; index < storage.length; index++) {
      const key = storage.key(index)
      if (!key || !key.startsWith(RECOVERY_STATE_PREFIX)) continue
      const suffix = key.slice(RECOVERY_STATE_PREFIX.length)
      const capture = suffix.startsWith('legacy:') ? `${LEGACY_RECOVERY_KEY_PREFIX}${suffix.slice('legacy:'.length)}` : `${RECOVERY_KEY_PREFIX}${suffix}`
      if (storage.getItem(capture) === null) orphans.push(key)
    }
    for (const key of orphans) storage.removeItem(key)
  } catch { /* storage unavailable */ }
}

/**
 * The captures a deliberate deletion of this note, or of this board, would
 * discard, as they stand now. The deletion removes exactly these (and the
 * deleting page's own); anything captured afterwards is kept (P2F, I).
 */
export function recoveryCopiesFor(match: { noteId?: string; boardId?: string }, storage: Storage = window.localStorage): StoredRecovery[] {
  return listRecoveryCopies(storage).filter(({ record }) => record !== null && (
    (match.noteId !== undefined && record.noteId === match.noteId) || (match.boardId !== undefined && record.boardId === match.boardId)))
}

/**
 * What a deliberate deletion would discard (P2F, I): every capture of the note
 * or board as it stands now (`keys`, the deletion's boundary), and how many of
 * them hold writing the person has not got back -- captures from any other
 * page, settled or not. This page's own captures are its own unsaved writing,
 * which the deletion's flush saves first.
 */
export function deletionDiscards(match: { noteId?: string; boardId?: string }, storage: Storage = window.localStorage, writerId: string = WRITER_ID) {
  const copies = recoveryCopiesFor(match, storage)
  return { keys: copies.map((copy) => copy.key), unrestored: copies.filter((copy) => copy.record?.writerId !== writerId).length }
}

/**
 * Whether a committed note is a version this capture may be applied over: the
 * one it was based on, one of its own captures for saving (any may have
 * committed unseen), or a version put back from an earlier capture of this
 * same lineage.
 */
export function captureAccepts(record: NoteRecoveryRecord, committed: { identity: string; recoveredFrom?: RecoveredFrom }): boolean {
  if (record.baseRevision === committed.identity || record.pendingRevisions.includes(committed.identity)) return true
  const from = committed.recoveredFrom
  return from !== undefined && from.writerId === record.writerId && from.lineageId === record.lineageId && from.generation <= record.generation
}

export type CommittedState =
  | { kind: 'board-missing' }
  | { kind: 'note-missing' }
  | { kind: 'note'; identity: string; content: string; title: string; boardId: string; recoveredFrom?: RecoveredFrom }

export type RecoveryDecision =
  | { action: 'remove'; key: string }
  | { action: 'apply'; key: string; record: NoteRecoveryRecord; alsoRemove: string[] }
  | { action: 'conflict'; key: string; reason: RecoveryConflictReason }

/** States that settle a capture for good. A failed restore is tried again. */
const settled = (state: RecoveryState | null) => state !== null && state.reason !== 'restore-failed'

/**
 * What to do with the captures of one note, given what is committed. Pure and
 * conservative:
 * - a note or board that no longer exists is never recreated; the capture is
 *   kept for the person to retrieve;
 * - within one page's lineage, an earlier capture is superseded by a later one
 *   and removed; captures from different lineages are never ordered;
 * - a capture holding exactly the committed note is redundant;
 * - a capture is applied only if the committed note is a version it was made
 *   from, and no other such capture, from another lineage, says otherwise;
 * - otherwise every remaining capture is kept as a conflict.
 * Length, emptiness and timestamps never decide.
 */
export function planNoteRecovery(copies: readonly { key: string; record: NoteRecoveryRecord; state?: RecoveryState | null }[], committed: CommittedState): RecoveryDecision[] {
  const decisions: RecoveryDecision[] = []
  // Supersession first: per lineage, only the latest capture still says anything.
  const latest = new Map<string, { key: string; record: NoteRecoveryRecord; state?: RecoveryState | null }>()
  for (const copy of copies) {
    const lineage = `${copy.record.writerId}\u0000${copy.record.lineageId}`
    const current = latest.get(lineage)
    if (!current || copy.record.generation > current.record.generation) latest.set(lineage, copy)
  }
  const current = new Set([...latest.values()].map((copy) => copy.key))
  for (const copy of copies) if (!current.has(copy.key)) decisions.push({ action: 'remove', key: copy.key })
  const candidates = copies.filter((copy) => current.has(copy.key))

  if (committed.kind === 'board-missing') return [...decisions, ...candidates.map(({ key }) => ({ action: 'conflict', key, reason: 'deleted-board' }) as const)]
  if (committed.kind === 'note-missing') return [...decisions, ...candidates.map(({ key }) => ({ action: 'conflict', key, reason: 'deleted-note' }) as const)]
  const live: typeof candidates = []
  for (const copy of candidates) {
    // Redundant only if it holds exactly what is committed: the writing and the title.
    if (copy.record.markdown === committed.content && copy.record.title === committed.title) decisions.push({ action: 'remove', key: copy.key })
    else live.push(copy)
  }
  const eligible = live.filter(({ record, state }) => !settled(state ?? null) && record.boardId === committed.boardId && captureAccepts(record, committed))
  const distinct = new Set(eligible.map(({ record }) => record.markdown))
  const chosen = distinct.size === 1 ? eligible[0] : null
  for (const copy of live) {
    if (chosen && eligible.includes(copy)) continue
    const kept = settled(copy.state ?? null) ? copy.state!.reason : null
    const reason: RecoveryConflictReason = kept ?? (eligible.includes(copy) ? 'competing' : 'changed')
    decisions.push({ action: 'conflict', key: copy.key, reason })
  }
  if (chosen) decisions.push({ action: 'apply', key: chosen.key, record: chosen.record, alsoRemove: eligible.filter((copy) => copy !== chosen).map((copy) => copy.key) })
  return decisions
}

export interface RecoveryStorageDeps {
  storage: Storage
  boardExists(id: string): Promise<boolean>
  getNote(id: string): Promise<Note | undefined>
  applyRecoveredNote(recovered: { noteId: string; boardId: string; content: string; title: string; revision: string; recoveredFrom: RecoveredFrom; accepts: (committed: Note) => boolean }): Promise<
    | { status: 'applied'; note: Note } | { status: 'unchanged'; note: Note } | { status: 'conflict'; note: Note } | { status: 'note-missing' } | { status: 'board-missing' }
  >
}

export interface RecoveryRunResult {
  applied: string[]
  conflicts: number
  removed: number
  /** Captures that could have been applied, but storage refused: kept, and offered again. */
  failed: number
}

const identityOf = (note: Note) => ({ identity: committedIdentity(note), recoveredFrom: note.recoveredFrom })

/**
 * Applies what can be applied safely, at start-up, before any note is opened.
 * Captures written by this page are skipped. One unreadable capture never stops
 * the others; nothing here throws for a single capture's sake. Every removal
 * names an exact capture that was read: a capture written while this runs has
 * a different key and is left alone.
 */
export async function recoverNotes(deps: RecoveryStorageDeps, writerId: string = WRITER_ID): Promise<RecoveryRunResult> {
  const result: RecoveryRunResult = { applied: [], conflicts: 0, removed: 0, failed: 0 }
  removeOrphanStates(deps.storage)
  const copies = listRecoveryCopies(deps.storage).filter((copy) => copy.record?.writerId !== writerId)
  const byNote = new Map<string, { key: string; record: NoteRecoveryRecord; state: RecoveryState | null }[]>()
  for (const copy of copies) {
    if (!copy.record) {
      markRecoveryState(copy.key, 'unreadable', deps.storage)
      result.conflicts++
      continue
    }
    const list = byNote.get(copy.record.noteId) ?? []
    list.push({ key: copy.key, record: copy.record, state: copy.state })
    byNote.set(copy.record.noteId, list)
  }
  for (const [noteId, list] of byNote) {
    let decisions: RecoveryDecision[]
    try {
      const note = await deps.getNote(noteId)
      const committed: CommittedState = !note
        ? (await deps.boardExists(list[0].record.boardId) ? { kind: 'note-missing' } : { kind: 'board-missing' })
        : !(await deps.boardExists(note.boardId))
          ? { kind: 'board-missing' }
          : { kind: 'note', ...identityOf(note), content: note.content, title: note.title, boardId: note.boardId }
      decisions = planNoteRecovery(list, committed)
    } catch {
      // The committed note could not be read: every capture stays, offered for retrieval, and is tried again.
      for (const copy of list) markRecoveryState(copy.key, 'restore-failed', deps.storage)
      result.failed += list.length
      continue
    }
    for (const decision of decisions) {
      if (decision.action === 'remove') { removeRecoveryCopy(decision.key, deps.storage); result.removed++; continue }
      if (decision.action === 'conflict') { markRecoveryState(decision.key, decision.reason, deps.storage); result.conflicts++; continue }
      const record = decision.record
      let outcome: Awaited<ReturnType<RecoveryStorageDeps['applyRecoveredNote']>>
      try {
        outcome = await deps.applyRecoveredNote({
          noteId: record.noteId, boardId: record.boardId, content: record.markdown, title: noteTitleFromMarkdown(record.markdown),
          revision: createRevision(), recoveredFrom: { writerId: record.writerId, lineageId: record.lineageId, generation: record.generation },
          // Decided again inside the transaction, against the note as it is then.
          accepts: (current) => captureAccepts(record, identityOf(current)),
        })
      } catch {
        // Storage refused the write: nothing was changed. The capture stays, offered now and tried again later.
        markRecoveryState(decision.key, 'restore-failed', deps.storage)
        result.failed++
        continue
      }
      if (outcome.status === 'applied' || outcome.status === 'unchanged') {
        // Removed only now, after the transaction has completed, and only the captures that were read.
        removeRecoveryCopy(decision.key, deps.storage)
        for (const key of decision.alsoRemove) removeRecoveryCopy(key, deps.storage)
        result.removed += 1 + decision.alsoRemove.length
        if (outcome.status === 'applied') result.applied.push(noteId)
      } else {
        const reason: RecoveryConflictReason = outcome.status === 'conflict' ? 'changed' : outcome.status === 'note-missing' ? 'deleted-note' : 'deleted-board'
        markRecoveryState(decision.key, reason, deps.storage)
        result.conflicts++
      }
    }
  }
  return result
}

/**
 * The captures kept for the person: those that could not be applied, and those
 * that could not be read. A capture still owned by this page is its live
 * writing, not something kept.
 */
export function unresolvedRecoveryCopies(storage: Storage = window.localStorage, writerId: string = WRITER_ID): StoredRecovery[] {
  return listRecoveryCopies(storage).filter((copy) => copy.record?.writerId !== writerId && (!copy.record || copy.state !== null))
}
