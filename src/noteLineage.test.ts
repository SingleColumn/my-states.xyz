import { describe, expect, it, vi } from 'vitest'
import { acknowledgeSuperseded, acknowledgeWrite, adoptLineage, emptyLineage, hasUncapturedEdits, recordEdit, takeCapture } from './noteLineage'
import { committedIdentity, writingFingerprint } from './noteRevision'
import { SaveQueue } from './saveQueue'

const note = { id: 'note', boardId: 'board', title: 'Title', content: 'Old', createdAt: 1, updatedAt: 2, revision: `rev-loaded.${writingFingerprint('Old')}` }

describe('note save acknowledgement (generation-based, P2)', () => {
  it('keeps a failed draft dirty and retries the same capture; the retry acknowledges it', async () => {
    const lineage = emptyLineage(); adoptLineage(lineage, note)
    recordEdit(lineage, 0)
    const capture = takeCapture(lineage, 'rev-1')
    const write = vi.fn().mockRejectedValueOnce(new Error('Quota exceeded')).mockResolvedValue(undefined)
    const queue = new SaveQueue(vi.fn())
    queue.enqueue(note.id, async () => { await write(); acknowledgeWrite(lineage, { noteId: note.id, revision: 'rev-1', ...capture }) })
    await expect(queue.flush()).rejects.toThrow('Quota exceeded')
    expect(lineage.dirty).toBe(true)
    await queue.flush()
    expect(lineage.dirty).toBe(false)
    expect(write).toHaveBeenCalledTimes(2)
  })

  it('an older write finishing does not mark newer writing clean, or remove a newer recovery copy', () => {
    const lineage = emptyLineage(); adoptLineage(lineage, note)
    recordEdit(lineage, 0)
    const first = takeCapture(lineage, 'rev-1')
    recordEdit(lineage, 10)                        // typing during the write
    lineage.recovery = { key: 'copy', generation: lineage.generation }
    expect(acknowledgeWrite(lineage, { noteId: note.id, revision: 'rev-1', ...first })).toEqual({ removeRecovery: null })
    expect(lineage.dirty).toBe(true)
    expect(lineage.recovery).not.toBeNull()
    expect(lineage.committedRevision).toBe('rev-1')
    expect(hasUncapturedEdits(lineage)).toBe(true)
    const second = takeCapture(lineage, 'rev-2')
    expect(acknowledgeWrite(lineage, { noteId: note.id, revision: 'rev-2', ...second })).toEqual({ removeRecovery: 'copy' })
    expect(lineage.dirty).toBe(false)
    expect(lineage.pendingRevisions).toEqual([])
  })

  it('captures are recorded as pending until confirmed; an acknowledgement for another note changes nothing', () => {
    const lineage = emptyLineage(); adoptLineage(lineage, note)
    expect(lineage.committedRevision).toBe(note.revision)
    recordEdit(lineage, 0); takeCapture(lineage, 'rev-1')
    recordEdit(lineage, 5); takeCapture(lineage, 'rev-2')
    expect(lineage.pendingRevisions).toEqual(['rev-1', 'rev-2'])
    acknowledgeWrite(lineage, { noteId: 'other', revision: 'rev-1', generation: 1 })
    expect(lineage.pendingRevisions).toEqual(['rev-1', 'rev-2'])
    acknowledgeWrite(lineage, { noteId: note.id, revision: 'rev-1', generation: 1 })
    expect(lineage.pendingRevisions).toEqual(['rev-2'])
  })

  it('the unsaved interval starts at the first uncaptured edit and is not restarted by later edits; a capture ends it', () => {
    const lineage = emptyLineage(); adoptLineage(lineage, note)
    expect(recordEdit(lineage, 100)).toBe(100)
    expect(recordEdit(lineage, 900)).toBe(100)
    expect(recordEdit(lineage, 1900)).toBe(100)
    takeCapture(lineage, 'rev-1')
    expect(recordEdit(lineage, 2100)).toBe(2100)
  })

  it('nothing to capture while unchanged, or once the note is gone', () => {
    const lineage = emptyLineage(); adoptLineage(lineage, note)
    expect(hasUncapturedEdits(lineage)).toBe(false)
    recordEdit(lineage, 0); takeCapture(lineage, 'rev-1')
    expect(hasUncapturedEdits(lineage)).toBe(false)
    recordEdit(lineage, 1)
    lineage.rejected = 'note-missing'
    expect(hasUncapturedEdits(lineage)).toBe(false)
  })

  it('a legacy note (no revision) is identified by exactly what it holds', () => {
    const legacy = { ...note, revision: undefined }
    expect(committedIdentity(legacy)).toBe(committedIdentity({ ...legacy }))
    expect(committedIdentity(legacy)).not.toBe(committedIdentity({ ...legacy, content: 'Different' }))
    // Same timestamp, different content: still different versions.
    expect(committedIdentity({ ...legacy, content: 'A' })).not.toBe(committedIdentity({ ...legacy, content: 'B' }))
  })

  it('each opening of a note is a lineage of its own (P2F)', () => {
    const lineage = emptyLineage()
    adoptLineage(lineage, note)
    const first = lineage.lineageId
    adoptLineage(lineage, note)
    expect(first).toMatch(/^lineage-/)
    expect(lineage.lineageId).not.toBe(first)
  })

  it("a save superseded by recovery of this lineage's later writing acknowledges that writing (P2F)", () => {
    const lineage = emptyLineage(); adoptLineage(lineage, note)
    recordEdit(lineage, 0)
    const older = takeCapture(lineage, 'rev-B')               // generation 1, queued
    recordEdit(lineage, 10); recordEdit(lineage, 20)           // generation 3, copied while hidden
    lineage.recovery = { key: 'copy-3', generation: 3 }
    // Another page put generation 3 back; the queued save of generation 1 is refused.
    expect(acknowledgeSuperseded(lineage, { noteId: note.id, revision: 'rev-B', committedRevision: 'rev-R', recoveredGeneration: 3 })).toEqual({ removeRecovery: 'copy-3' })
    expect(older.generation).toBe(1)
    expect(lineage.committedRevision).toBe('rev-R')
    expect(lineage.pendingRevisions).toEqual([])
    expect(lineage.dirty).toBe(false)
    // Had more been typed after the copy, it would still be unsaved.
    recordEdit(lineage, 30)
    expect(acknowledgeSuperseded(lineage, { noteId: note.id, revision: 'rev-x', committedRevision: 'rev-R', recoveredGeneration: 3 }).removeRecovery).toBeNull()
    expect(lineage.dirty).toBe(true)
  })
})
