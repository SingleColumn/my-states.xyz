import type { Note } from './types'
import { committedIdentity } from './noteRevision'

/**
 * One page's editing of one note, between what the editor holds and what is
 * committed (Persistence P2). Pure bookkeeping; `notesState.ts` owns the
 * timers, the queue and the storage calls.
 *
 * - `generation` counts edits; a capture records the generation it holds, and
 *   an acknowledged write marks the note clean only if no edit came after
 *   that capture, so an older write finishing never hides newer writing.
 * - `committedRevision` is the version this page last knew committed (the one
 *   it loaded, then each of its own acknowledged writes). `pendingRevisions`
 *   are its captures not yet confirmed: any of them may already be committed
 *   when the page is interrupted. A recovery copy made from this lineage may
 *   be applied over any of these, and over nothing else.
 */
export interface NoteLineage {
  noteId: string | null
  dirty: boolean
  generation: number
  capturedGeneration: number
  ackedGeneration: number
  /** When the first edit not yet captured was made: the start of the maximum wait. */
  unsavedSince: number | null
  committedRevision: string | null
  pendingRevisions: string[]
  /** This page's recovery copy of the note, and the edit generation it holds. */
  recovery: { key: string; generation: number; final: boolean } | null
  /** Set when the note or its board turned out to be gone: nothing more can be saved to it. */
  rejected: 'note-missing' | 'board-missing' | 'wrong-board' | null
}

export const emptyLineage = (): NoteLineage => ({
  noteId: null, dirty: false, generation: 0, capturedGeneration: 0, ackedGeneration: 0,
  unsavedSince: null, committedRevision: null, pendingRevisions: [], recovery: null, rejected: null,
})

/** Starts a fresh lineage for a note just opened, as committed (`note` is the stored record). */
export function adoptLineage(lineage: NoteLineage, note: Note | null) {
  Object.assign(lineage, emptyLineage(), note ? { noteId: note.id, committedRevision: committedIdentity(note) } : {})
}

/** An edit was accepted. Returns when the unsaved interval began (for the maximum wait). */
export function recordEdit(lineage: NoteLineage, now: number): number {
  lineage.generation += 1
  lineage.dirty = true
  if (lineage.unsavedSince === null) lineage.unsavedSince = now
  return lineage.unsavedSince
}

/** Whether there is writing not yet captured for saving. */
export const hasUncapturedEdits = (lineage: NoteLineage) => lineage.dirty && lineage.rejected === null && lineage.generation > lineage.capturedGeneration

/** Takes a capture: records the revision it will be written as, and ends the unsaved interval. */
export function takeCapture(lineage: NoteLineage, revision: string): { generation: number } {
  lineage.capturedGeneration = lineage.generation
  lineage.pendingRevisions.push(revision)
  lineage.unsavedSince = null
  return { generation: lineage.generation }
}

/**
 * A captured write committed. Returns the recovery key to remove, if this
 * page's copy holds nothing newer than what just committed.
 */
export function acknowledgeWrite(lineage: NoteLineage, write: { noteId: string; revision: string; generation: number }): { removeRecovery: string | null } {
  if (lineage.noteId !== write.noteId) return { removeRecovery: null }
  lineage.committedRevision = write.revision
  const index = lineage.pendingRevisions.indexOf(write.revision)
  // Captures before this one either committed earlier or were replaced in the queue unwritten.
  if (index >= 0) lineage.pendingRevisions.splice(0, index + 1)
  lineage.ackedGeneration = Math.max(lineage.ackedGeneration, write.generation)
  if (lineage.ackedGeneration >= lineage.generation) lineage.dirty = false
  if (lineage.recovery && lineage.recovery.generation <= write.generation) {
    const key = lineage.recovery.key
    lineage.recovery = null
    return { removeRecovery: key }
  }
  return { removeRecovery: null }
}
