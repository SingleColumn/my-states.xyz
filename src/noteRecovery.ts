import type { Note } from './types'
import { committedIdentity, createRevision, createToken } from './noteRevision'
import { noteTitleFromMarkdown } from './noteTitle'

/**
 * A temporary local copy of writing not yet saved (Persistence P2).
 *
 * When the page is hidden or left, an IndexedDB write started then may never
 * finish (P1 report, G). So each note with writing not yet confirmed saved is
 * also written, synchronously, to localStorage. It is not a second note store:
 * it records uncommitted writing *relative to the committed version it was
 * made from*, and is removed as soon as that writing is confirmed saved.
 *
 * One key per note per open page (`writerId` is made fresh on every page
 * load, so a duplicated tab gets its own). A page only ever writes its own
 * keys, so two tabs cannot replace each other's copy; replacing one's own key
 * is a single `setItem`, which leaves the previous copy in place if it fails.
 *
 * The copy holds the note's Markdown, which carries everything the editor can
 * hold (P2 report, G: verified by round trip). It never leaves the browser.
 */

export const RECOVERY_KEY_PREFIX = 'mic:note-recovery:v1:'

/** This page's identity as a writer of recovery copies. */
export const WRITER_ID = createToken('writer')

export interface NoteRecoveryRecord {
  version: 1
  /** This copy. */
  recoveryId: string
  /** The page that wrote it. */
  writerId: string
  boardId: string
  noteId: string
  /** The committed version this page last knew the note to be. */
  baseRevision: string
  /** Versions this page captured and may have committed, but had not seen confirmed. */
  pendingRevisions: string[]
  /** Order of captures within this page's editing of the note. */
  generation: number
  capturedAt: number
  /** Written as the page was left (pagehide), rather than while it was only hidden. */
  final: boolean
  title: string
  markdown: string
  /** Set once the copy cannot be applied automatically; kept for the person to retrieve. */
  conflict?: { reason: RecoveryConflictReason; detectedAt: number }
}

export type RecoveryConflictReason = 'changed' | 'competing' | 'deleted-note' | 'deleted-board' | 'unreadable'

export const recoveryKey = (noteId: string, writerId: string = WRITER_ID) => `${RECOVERY_KEY_PREFIX}${noteId}:${writerId}`

export function parseRecoveryRecord(raw: string | null): NoteRecoveryRecord | null {
  if (!raw) return null
  try {
    const value = JSON.parse(raw) as Partial<NoteRecoveryRecord>
    const strings = [value.recoveryId, value.writerId, value.boardId, value.noteId, value.baseRevision, value.title, value.markdown]
    if (value.version !== 1 || strings.some((item) => typeof item !== 'string')) return null
    if (!Array.isArray(value.pendingRevisions) || value.pendingRevisions.some((item) => typeof item !== 'string')) return null
    if (typeof value.generation !== 'number' || typeof value.capturedAt !== 'number' || typeof value.final !== 'boolean') return null
    return value as NoteRecoveryRecord
  } catch {
    return null
  }
}

export interface StoredRecovery { key: string; raw: string; record: NoteRecoveryRecord | null }

/** Every recovery copy in this browser (for this origin), readable or not. */
export function listRecoveryCopies(storage: Storage = window.localStorage): StoredRecovery[] {
  const found: StoredRecovery[] = []
  try {
    for (let index = 0; index < storage.length; index++) {
      const key = storage.key(index)
      if (!key || !key.startsWith(RECOVERY_KEY_PREFIX)) continue
      const raw = storage.getItem(key) ?? ''
      found.push({ key, raw, record: parseRecoveryRecord(raw) })
    }
  } catch {
    // Storage unavailable: there is nothing to recover from it.
  }
  return found
}

/** Writes a copy; false (leaving any previous copy under the key as it was) if the browser refuses. */
export function writeRecoveryCopy(record: NoteRecoveryRecord, storage: Storage = window.localStorage): boolean {
  try {
    storage.setItem(recoveryKey(record.noteId, record.writerId), JSON.stringify(record))
    return true
  } catch {
    return false
  }
}

export function removeRecoveryCopy(key: string, storage: Storage = window.localStorage) {
  try { storage.removeItem(key) } catch { /* storage unavailable */ }
}

/** Removes every copy of these notes, or of any note on this board, from any page (a deliberate deletion). */
export function removeRecoveryCopiesFor(match: { noteId?: string; boardId?: string }, storage: Storage = window.localStorage) {
  for (const copy of listRecoveryCopies(storage)) {
    const record = copy.record
    if (!record) continue
    if ((match.noteId && record.noteId === match.noteId) || (match.boardId && record.boardId === match.boardId)) removeRecoveryCopy(copy.key, storage)
  }
}

/** The committed versions a copy may be applied over: the one it was based on, and its own captures. */
export const acceptableRevisionsOf = (record: NoteRecoveryRecord) => [record.baseRevision, ...record.pendingRevisions]

export type CommittedState =
  | { kind: 'board-missing' }
  | { kind: 'note-missing' }
  | { kind: 'note'; identity: string; content: string; boardId: string }

export type RecoveryDecision =
  | { action: 'remove'; key: string }
  | { action: 'apply'; key: string; record: NoteRecoveryRecord; alsoRemove: string[] }
  | { action: 'conflict'; key: string; reason: RecoveryConflictReason }

/**
 * What to do with the copies of one note, given what is committed. Pure and
 * conservative:
 * - a note or board that no longer exists is never recreated; the copy is
 *   kept for the person to retrieve;
 * - a copy identical to the committed note is redundant;
 * - a copy is applied only if the committed note is still a version it was
 *   made from, and no other copy, also made from it, says something else;
 * - otherwise every remaining copy is kept as a conflict.
 * Length, emptiness, timestamps and sequence numbers never decide.
 */
export function planNoteRecovery(copies: readonly { key: string; record: NoteRecoveryRecord }[], committed: CommittedState): RecoveryDecision[] {
  if (committed.kind === 'board-missing') return copies.map(({ key }) => ({ action: 'conflict', key, reason: 'deleted-board' }))
  if (committed.kind === 'note-missing') return copies.map(({ key }) => ({ action: 'conflict', key, reason: 'deleted-note' }))
  const decisions: RecoveryDecision[] = []
  const live: { key: string; record: NoteRecoveryRecord }[] = []
  for (const copy of copies) {
    if (copy.record.markdown === committed.content) decisions.push({ action: 'remove', key: copy.key })
    else live.push(copy)
  }
  const eligible = live.filter(({ record }) => !record.conflict && record.boardId === committed.boardId && acceptableRevisionsOf(record).includes(committed.identity))
  const distinct = new Set(eligible.map(({ record }) => record.markdown))
  const chosen = distinct.size === 1 ? eligible[0] : null
  for (const copy of live) {
    if (chosen && copy.key === chosen.key) continue
    if (chosen && eligible.includes(copy)) continue
    const reason: RecoveryConflictReason = copy.record.conflict?.reason ?? (eligible.includes(copy) ? 'competing' : 'changed')
    decisions.push({ action: 'conflict', key: copy.key, reason })
  }
  if (chosen) decisions.push({ action: 'apply', key: chosen.key, record: chosen.record, alsoRemove: eligible.filter((copy) => copy !== chosen).map((copy) => copy.key) })
  return decisions
}

export interface RecoveryStorageDeps {
  storage: Storage
  boardExists(id: string): Promise<boolean>
  getNote(id: string): Promise<Note | undefined>
  applyRecoveredNote(recovered: { noteId: string; boardId: string; content: string; title: string; acceptableRevisions: readonly string[]; identityOf: (note: Note) => string; revision: string }): Promise<
    | { status: 'applied'; note: Note } | { status: 'unchanged'; note: Note } | { status: 'conflict'; note: Note } | { status: 'note-missing' } | { status: 'board-missing' }
  >
}

export interface RecoveryRunResult { applied: string[]; conflicts: number; removed: number }

const markConflict = (storage: Storage, key: string, record: NoteRecoveryRecord, reason: RecoveryConflictReason) => {
  if (record.conflict) return
  try { storage.setItem(key, JSON.stringify({ ...record, conflict: { reason, detectedAt: Date.now() } })) } catch { /* the copy stays as it was: still retrievable */ }
}

/**
 * Applies what can be applied safely, at start-up, before any note is opened.
 * Copies written by this page are skipped. One unreadable copy never stops
 * the others; nothing here throws for a single copy's sake.
 */
export async function recoverNotes(deps: RecoveryStorageDeps, writerId: string = WRITER_ID): Promise<RecoveryRunResult> {
  const result: RecoveryRunResult = { applied: [], conflicts: 0, removed: 0 }
  const copies = listRecoveryCopies(deps.storage).filter((copy) => copy.record?.writerId !== writerId)
  const byNote = new Map<string, { key: string; record: NoteRecoveryRecord }[]>()
  for (const copy of copies) {
    if (!copy.record) { result.conflicts++; continue }
    const list = byNote.get(copy.record.noteId) ?? []
    list.push({ key: copy.key, record: copy.record })
    byNote.set(copy.record.noteId, list)
  }
  for (const [noteId, list] of byNote) {
    try {
      const note = await deps.getNote(noteId)
      const committed: CommittedState = !note
        ? (await deps.boardExists(list[0].record.boardId) ? { kind: 'note-missing' } : { kind: 'board-missing' })
        : !(await deps.boardExists(note.boardId))
          ? { kind: 'board-missing' }
          : { kind: 'note', identity: committedIdentity(note), content: note.content, boardId: note.boardId }
      for (const decision of planNoteRecovery(list, committed)) {
        const copy = list.find((item) => item.key === decision.key)!
        if (decision.action === 'remove') { removeRecoveryCopy(decision.key, deps.storage); result.removed++; continue }
        if (decision.action === 'conflict') { markConflict(deps.storage, decision.key, copy.record, decision.reason); result.conflicts++; continue }
        const record = decision.record
        const outcome = await deps.applyRecoveredNote({
          noteId: record.noteId, boardId: record.boardId, content: record.markdown, title: noteTitleFromMarkdown(record.markdown),
          acceptableRevisions: acceptableRevisionsOf(record), identityOf: committedIdentity, revision: createRevision(),
        })
        if (outcome.status === 'applied' || outcome.status === 'unchanged') {
          // Removed only now, after the transaction has completed.
          removeRecoveryCopy(decision.key, deps.storage)
          for (const key of decision.alsoRemove) removeRecoveryCopy(key, deps.storage)
          result.removed += 1 + decision.alsoRemove.length
          if (outcome.status === 'applied') result.applied.push(noteId)
        } else {
          const reason: RecoveryConflictReason = outcome.status === 'conflict' ? 'changed' : outcome.status === 'note-missing' ? 'deleted-note' : 'deleted-board'
          markConflict(deps.storage, decision.key, record, reason)
          result.conflicts++
        }
      }
    } catch {
      // A failed read or write leaves every copy of this note where it was, for next time.
      result.conflicts += list.length
    }
  }
  return result
}

/** The copies kept for the person: conflicts, and copies that could not be read. */
export function unresolvedRecoveryCopies(storage: Storage = window.localStorage): StoredRecovery[] {
  return listRecoveryCopies(storage).filter((copy) => !copy.record || copy.record.conflict)
}
