import './test/setup'
import { beforeEach, describe, expect, it } from 'vitest'
import * as storage from './storage'
import type { Note } from './types'
import { committedIdentity, createRevision } from './noteRevision'
import { listRecoveryCopies, planNoteRecovery, recoverNotes, recoveryKey, removeRecoveryCopiesFor, unresolvedRecoveryCopies, writeRecoveryCopy, type NoteRecoveryRecord } from './noteRecovery'

/**
 * Persistence P2: guarded note writes, revisions and the recovery of unsaved
 * writing, against the real storage functions on fake-indexeddb and a memory
 * localStorage. Content is synthetic.
 */

class MemoryStorage implements Storage {
  #values = new Map<string, string>()
  failWrites = false
  get length() { return this.#values.size }
  clear() { this.#values.clear() }
  getItem(key: string) { return this.#values.get(key) ?? null }
  key(index: number) { return [...this.#values.keys()][index] ?? null }
  removeItem(key: string) { this.#values.delete(key) }
  setItem(key: string, value: string) { if (this.failWrites) throw new DOMException('full', 'QuotaExceededError'); this.#values.set(key, String(value)) }
}

let local: MemoryStorage
const deps = () => ({ storage: local, boardExists: storage.boardExists, getNote: storage.getNote, applyRecoveredNote: storage.applyRecoveredNote })

async function freshNote(content = 'COMMITTED-A'): Promise<{ board: { id: string }; note: Note }> {
  const board = await storage.createBoard('P2 board')
  const note: Note = { id: `note-${Math.random().toString(36).slice(2)}`, boardId: board.id, title: 'T', content, createdAt: 1, updatedAt: 1, revision: createRevision() }
  await storage.createNoteRecord(note)
  return { board, note }
}
const copyOf = (note: Note, markdown: string, extra: Partial<NoteRecoveryRecord> = {}): NoteRecoveryRecord => ({
  version: 1, recoveryId: `r-${Math.random()}`, writerId: 'writer-old', boardId: note.boardId, noteId: note.id,
  baseRevision: committedIdentity(note), pendingRevisions: [], generation: 3, capturedAt: 10, final: true, title: 'T', markdown, ...extra,
})
const put = (record: NoteRecoveryRecord) => { writeRecoveryCopy(record, local); return recoveryKey(record.noteId, record.writerId) }

beforeEach(() => { local = new MemoryStorage() })

describe('guarded note writes', () => {
  it('updates an existing note; never creates one that was deleted, or one whose board was deleted', async () => {
    const { board, note } = await freshNote()
    await storage.updateNoteRecord({ ...note, content: 'UPDATED', revision: createRevision() })
    expect((await storage.getNote(note.id))?.content).toBe('UPDATED')
    await storage.deleteNote(note.id)
    await expect(storage.updateNoteRecord({ ...note, content: 'STALE TAB' })).rejects.toMatchObject({ name: 'NoteWriteRejected', reason: 'note-missing' })
    expect(await storage.getNote(note.id)).toBeUndefined()
    const other = await freshNote()
    await storage.deleteBoard(other.board.id)
    await expect(storage.updateNoteRecord({ ...other.note, content: 'ORPHAN' })).rejects.toMatchObject({ reason: 'board-missing' })
    expect(await storage.getNote(other.note.id)).toBeUndefined()
    void board
  })

  it('refuses a note moved to another board, a creation on a missing board, and a creation over an existing note', async () => {
    const a = await freshNote(); const b = await freshNote()
    await expect(storage.updateNoteRecord({ ...a.note, boardId: b.board.id })).rejects.toMatchObject({ reason: 'wrong-board' })
    await expect(storage.createNoteRecord({ ...a.note, id: 'brand-new', boardId: 'board-gone' })).rejects.toMatchObject({ reason: 'board-missing' })
    await expect(storage.createNoteRecord(a.note)).rejects.toMatchObject({ reason: 'note-exists' })
    expect(await storage.getNote('brand-new')).toBeUndefined()
  })

  it('an imported board gets fresh note revisions (no local lineage travels with a copy)', async () => {
    const imported = await storage.importBoardContent({ name: 'Imported', panels: [], canvas: null as never, notes: [{ id: 'n1', title: 'T', content: 'X', createdAt: 1, updatedAt: 1, revision: 'rev-from-elsewhere' } as never], assets: [] } as never)
    const notes = await storage.getNotes(imported.id)
    expect(notes).toHaveLength(1)
    expect(notes[0].revision).toMatch(/^rev-[0-9a-f]{32}$/)
    expect(notes[0].revision).not.toBe('rev-from-elsewhere')
  })
})

describe('the recovery decision', () => {
  const committed = (note: Note) => ({ kind: 'note' as const, identity: committedIdentity(note), content: note.content, boardId: note.boardId })
  const note: Note = { id: 'n', boardId: 'b', title: 'T', content: 'COMMITTED', createdAt: 1, updatedAt: 1, revision: 'rev-A' }

  it('applies a copy made from the committed version; keeps a copy made from another as a conflict', () => {
    expect(planNoteRecovery([{ key: 'k', record: copyOf(note, 'NEWER') }], committed(note))).toEqual([{ action: 'apply', key: 'k', record: expect.anything(), alsoRemove: [] }])
    expect(planNoteRecovery([{ key: 'k', record: copyOf(note, 'NEWER', { baseRevision: 'rev-OTHER' }) }], committed(note))).toEqual([{ action: 'conflict', key: 'k', reason: 'changed' }])
  })

  it('a version committed by the same editing (a pending capture) is not a competing edit', () => {
    const intermediate = { ...note, revision: 'rev-B', content: 'INTERMEDIATE' }
    const record = copyOf(note, 'LATEST', { baseRevision: 'rev-A', pendingRevisions: ['rev-B'] })
    expect(planNoteRecovery([{ key: 'k', record }], committed(intermediate))[0]).toMatchObject({ action: 'apply' })
    // Not committed: the base is still the original. Also applied.
    expect(planNoteRecovery([{ key: 'k', record }], committed(note))[0]).toMatchObject({ action: 'apply' })
    // A competing version D from another tab: kept as a conflict.
    expect(planNoteRecovery([{ key: 'k', record }], committed({ ...note, revision: 'rev-D', content: 'D' }))[0]).toMatchObject({ action: 'conflict', reason: 'changed' })
  })

  it('shorter and empty writing are valid latest states; identical writing is redundant', () => {
    expect(planNoteRecovery([{ key: 'k', record: copyOf(note, '') }], committed(note))[0]).toMatchObject({ action: 'apply' })
    expect(planNoteRecovery([{ key: 'k', record: copyOf(note, 'C') }], committed(note))[0]).toMatchObject({ action: 'apply' })
    expect(planNoteRecovery([{ key: 'k', record: copyOf(note, 'COMMITTED') }], committed(note))).toEqual([{ action: 'remove', key: 'k' }])
  })

  it('two copies made from the same version that disagree are both kept; agreeing ones apply once', () => {
    const a = { key: 'a', record: copyOf(note, 'TAB A', { writerId: 'w-a', generation: 9 }) }
    const b = { key: 'b', record: copyOf(note, 'TAB B', { writerId: 'w-b', generation: 2, capturedAt: 999 }) }
    expect(planNoteRecovery([a, b], committed(note))).toEqual([{ action: 'conflict', key: 'a', reason: 'competing' }, { action: 'conflict', key: 'b', reason: 'competing' }])
    const same = { key: 'c', record: copyOf(note, 'TAB A', { writerId: 'w-c' }) }
    expect(planNoteRecovery([a, same], committed(note))).toEqual([{ action: 'apply', key: 'a', record: a.record, alsoRemove: ['c'] }])
  })

  it('a missing note or board is never recreated: the copy is kept for retrieval', () => {
    const k = { key: 'k', record: copyOf(note, 'X') }
    expect(planNoteRecovery([k], { kind: 'note-missing' })).toEqual([{ action: 'conflict', key: 'k', reason: 'deleted-note' }])
    expect(planNoteRecovery([k], { kind: 'board-missing' })).toEqual([{ action: 'conflict', key: 'k', reason: 'deleted-board' }])
  })

  it('a copy for the wrong board, or already marked as a conflict, is not applied', () => {
    expect(planNoteRecovery([{ key: 'k', record: copyOf(note, 'X', { boardId: 'elsewhere' }) }], committed(note))[0]).toMatchObject({ action: 'conflict' })
    expect(planNoteRecovery([{ key: 'k', record: copyOf(note, 'X', { conflict: { reason: 'changed', detectedAt: 1 } }) }], committed(note))[0]).toMatchObject({ action: 'conflict', reason: 'changed' })
  })
})

describe('recovering at start-up (real transactions)', () => {
  it('applies a safe copy, commits it as a new revision, and removes the copy only after', async () => {
    const { note } = await freshNote()
    const key = put(copyOf(note, 'RECOVERED-LATEST'))
    const result = await recoverNotes(deps(), 'writer-now')
    expect(result.applied).toEqual([note.id])
    const stored = await storage.getNote(note.id)
    expect(stored).toMatchObject({ content: 'RECOVERED-LATEST', boardId: note.boardId })
    expect(stored!.revision).not.toBe(note.revision)
    expect(stored!.document).toBeUndefined()
    expect(local.getItem(key)).toBeNull()
  })

  it('an intermediate capture from the same editing: recovered whether or not it committed before the page went', async () => {
    // Version A committed; B captured (pending); the copy holds C.
    for (const intermediateCommitted of [false, true]) {
      const { note } = await freshNote('VERSION-A')
      const revisionB = createRevision()
      const key = put(copyOf(note, 'VERSION-C', { pendingRevisions: [revisionB] }))
      if (intermediateCommitted) await storage.updateNoteRecord({ ...note, content: 'VERSION-B', revision: revisionB })
      const result = await recoverNotes(deps(), 'writer-now')
      expect(result.applied, String(intermediateCommitted)).toEqual([note.id])
      expect((await storage.getNote(note.id))!.content).toBe('VERSION-C')
      expect(local.getItem(key)).toBeNull()
    }
    // A competing version D committed instead: never overwritten.
    const { note } = await freshNote('VERSION-A')
    const key = put(copyOf(note, 'VERSION-C', { pendingRevisions: [createRevision()] }))
    await storage.updateNoteRecord({ ...note, content: 'VERSION-D', revision: createRevision() })
    expect((await recoverNotes(deps(), 'writer-now')).applied).toEqual([])
    expect((await storage.getNote(note.id))!.content).toBe('VERSION-D')
    expect(JSON.parse(local.getItem(key)!).conflict.reason).toBe('changed')
  })

  it('a competing commit after the copy was made: the note is kept and the copy marked as a conflict', async () => {
    const { note } = await freshNote()
    const key = put(copyOf(note, 'MINE'))
    await storage.updateNoteRecord({ ...note, content: 'OTHER TAB', revision: createRevision() })
    const result = await recoverNotes(deps(), 'writer-now')
    expect(result.applied).toEqual([])
    expect((await storage.getNote(note.id))!.content).toBe('OTHER TAB')
    expect(JSON.parse(local.getItem(key)!).conflict).toMatchObject({ reason: 'changed' })
    expect(unresolvedRecoveryCopies(local)).toHaveLength(1)
  })

  it('equal timestamps with different content are different versions (legacy notes without a revision)', async () => {
    const board = await storage.createBoard('legacy')
    const legacy: Note = { id: `legacy-${Math.random()}`, boardId: board.id, title: 'T', content: 'LEGACY ONE', createdAt: 5, updatedAt: 5 }
    await storage.createNoteRecord(legacy)
    const key = put(copyOf(legacy, 'RECOVERED'))
    // Same timestamp, other content, still no revision: a different committed version.
    const db = await (await import('idb')).openDB('my-states')
    await db.put('notes', { ...legacy, content: 'LEGACY TWO' }); db.close()
    await recoverNotes(deps(), 'writer-now')
    expect((await storage.getNote(legacy.id))!.content).toBe('LEGACY TWO')
    expect(JSON.parse(local.getItem(key)!).conflict.reason).toBe('changed')
  })

  it('the conditional write refuses when the note changes between the decision and the write (both orders)', async () => {
    const { note } = await freshNote()
    const recovered = { noteId: note.id, boardId: note.boardId, content: 'RECOVERED', title: 'T', acceptableRevisions: [committedIdentity(note)], identityOf: committedIdentity, revision: createRevision() }
    // Another tab commits first: the recovery is refused.
    await storage.updateNoteRecord({ ...note, content: 'OTHER FIRST', revision: createRevision() })
    expect(await storage.applyRecoveredNote(recovered)).toMatchObject({ status: 'conflict' })
    expect((await storage.getNote(note.id))!.content).toBe('OTHER FIRST')
    // Recovery commits first: the other tab's ordinary save then wins by last-writer-wins, as for any edit.
    const second = await freshNote()
    const applied = await storage.applyRecoveredNote({ ...recovered, noteId: second.note.id, boardId: second.note.boardId, acceptableRevisions: [committedIdentity(second.note)] })
    expect(applied).toMatchObject({ status: 'applied' })
    await storage.updateNoteRecord({ ...second.note, content: 'OTHER AFTER', revision: createRevision() })
    expect((await storage.getNote(second.note.id))!.content).toBe('OTHER AFTER')
  })

  it('never recreates a deleted note or a note of a deleted board; keeps the copies for retrieval', async () => {
    const a = await freshNote(); const b = await freshNote()
    const keyA = put(copyOf(a.note, 'A')); const keyB = put(copyOf(b.note, 'B'))
    await storage.deleteNote(a.note.id)
    await storage.deleteBoard(b.board.id)
    const result = await recoverNotes(deps(), 'writer-now')
    expect(result.applied).toEqual([])
    expect(await storage.getNote(a.note.id)).toBeUndefined()
    expect(await storage.getNote(b.note.id)).toBeUndefined()
    expect(JSON.parse(local.getItem(keyA)!).conflict.reason).toBe('deleted-note')
    expect(JSON.parse(local.getItem(keyB)!).conflict.reason).toBe('deleted-board')
  })

  it('is idempotent: a copy left behind after its writing was applied is simply removed', async () => {
    const { note } = await freshNote()
    const record = copyOf(note, 'APPLIED ALREADY')
    const key = put(record)
    await recoverNotes(deps(), 'writer-now')
    // Cleanup interrupted: the same copy is back, the note already holds it.
    put(record)
    const again = await recoverNotes(deps(), 'writer-now')
    expect(again.applied).toEqual([])
    expect(local.getItem(key)).toBeNull()
    expect((await storage.getNote(note.id))!.content).toBe('APPLIED ALREADY')
  })

  it('unreadable and unsupported copies are left alone and listed for retrieval; others still recover', async () => {
    const { note } = await freshNote()
    local.setItem('mic:note-recovery:v1:junk:writer-x', '{not json')
    local.setItem('mic:note-recovery:v1:future:writer-x', JSON.stringify({ ...copyOf(note, 'X'), version: 2 }))
    put(copyOf(note, 'STILL RECOVERED'))
    const result = await recoverNotes(deps(), 'writer-now')
    expect(result.applied).toEqual([note.id])
    expect(unresolvedRecoveryCopies(local).map((copy) => copy.key).sort()).toEqual(['mic:note-recovery:v1:future:writer-x', 'mic:note-recovery:v1:junk:writer-x'])
  })

  it("skips this page's own copies, and deletion cleanup removes every tab's copies of the note or board", async () => {
    const { note } = await freshNote()
    put(copyOf(note, 'MINE', { writerId: 'writer-now' }))
    expect((await recoverNotes(deps(), 'writer-now')).applied).toEqual([])
    put(copyOf(note, 'TAB B', { writerId: 'w-b' }))
    removeRecoveryCopiesFor({ noteId: note.id }, local)
    expect(listRecoveryCopies(local)).toHaveLength(0)
  })

  it('a failed copy write leaves the previous copy in place', () => {
    const note: Note = { id: 'n-q', boardId: 'b', title: 'T', content: 'C', createdAt: 1, updatedAt: 1, revision: 'r' }
    const key = put(copyOf(note, 'EARLIER COPY', { writerId: 'w' }))
    local.failWrites = true
    expect(writeRecoveryCopy(copyOf(note, 'NEWER COPY', { writerId: 'w' }), local)).toBe(false)
    expect(JSON.parse(local.getItem(key)!).markdown).toBe('EARLIER COPY')
  })
})
