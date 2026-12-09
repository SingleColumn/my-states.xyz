import './test/setup'
import { openDB } from 'idb'
import { beforeEach, describe, expect, it } from 'vitest'
import * as storage from './storage'
import type { Note } from './types'
import { committedIdentity, createRevision, writingFingerprint } from './noteRevision'
import {
  captureAccepts, deletionDiscards, discardRecoveryCopy, replaceRecoveryCopy, LEGACY_RECOVERY_KEY_PREFIX, listRecoveryCopies, markRecoveryState, planNoteRecovery,
  recoverNotes, recoveryCopiesFor, recoveryKey, removeRecoveryCopy, RECOVERY_STATE_PREFIX, unresolvedRecoveryCopies, writeRecoveryCopy,
  type NoteRecoveryRecord, type RecoveryStorageDeps,
} from './noteRecovery'

/**
 * Persistence P2 and P2F: guarded note writes, revisions and the recovery of
 * unsaved writing, against the real storage functions on fake-indexeddb and a
 * memory localStorage. Content is synthetic. The P2F races place a barrier
 * inside the real recovery run (a dependency that lets the "other page" act
 * at that exact point) rather than relying on timing.
 */

class MemoryStorage implements Storage {
  #values = new Map<string, string>()
  failWrites = false
  /** Characters of values the storage holds at most (keys are not counted), as a browser's quota. */
  limit = Infinity
  get length() { return this.#values.size }
  clear() { this.#values.clear() }
  getItem(key: string) { return this.#values.get(key) ?? null }
  key(index: number) { return [...this.#values.keys()][index] ?? null }
  failRemoves = false
  removals = 0
  removeItem(key: string) { if (this.failRemoves) throw new DOMException('refused', 'UnknownError'); this.removals++; this.#values.delete(key) }
  setItem(key: string, value: string) {
    const others = [...this.#values].filter(([k]) => k !== key).reduce((total, [, v]) => total + v.length, 0)
    if (this.failWrites || others + String(value).length > this.limit) throw new DOMException('full', 'QuotaExceededError')
    this.#values.set(key, String(value))
  }
}

let local: MemoryStorage
const deps = (overrides: Partial<RecoveryStorageDeps> = {}): RecoveryStorageDeps => ({ storage: local, boardExists: storage.boardExists, getNote: storage.getNote, applyRecoveredNote: storage.applyRecoveredNote, ...overrides })

async function freshNote(content = 'COMMITTED-A'): Promise<{ board: { id: string }; note: Note }> {
  const board = await storage.createBoard('P2 board')
  const note: Note = { id: `note-${Math.random().toString(36).slice(2)}`, boardId: board.id, title: 'T', content, createdAt: 1, updatedAt: 1, revision: createRevision(content) }
  await storage.createNoteRecord(note)
  return { board, note }
}
let captures = 0
const copyOf = (note: Note, markdown: string, extra: Partial<NoteRecoveryRecord> = {}): NoteRecoveryRecord => ({
  version: 2, captureId: `capture-${++captures}`, writerId: 'writer-old', lineageId: 'lineage-1', boardId: note.boardId, noteId: note.id,
  baseRevision: committedIdentity(note), pendingRevisions: [], generation: 3, capturedAt: 10, capturedOn: 'pagehide', title: 'T', markdown, ...extra,
})
const put = (record: NoteRecoveryRecord) => writeRecoveryCopy(record, local)!
const stateOf = (key: string) => listRecoveryCopies(local).find((copy) => copy.key === key)?.state?.reason ?? null
const markdowns = () => listRecoveryCopies(local).map((copy) => copy.record?.markdown ?? copy.raw).sort()

beforeEach(() => { local = new MemoryStorage() })

describe('guarded note writes', () => {
  it('updates an existing note; never creates one that was deleted, or one whose board was deleted', async () => {
    const { note } = await freshNote()
    await storage.updateNoteRecord({ ...note, content: 'UPDATED', revision: createRevision('UPDATED') })
    expect((await storage.getNote(note.id))?.content).toBe('UPDATED')
    await storage.deleteNote(note.id)
    await expect(storage.updateNoteRecord({ ...note, content: 'STALE TAB' })).rejects.toMatchObject({ name: 'NoteWriteRejected', reason: 'note-missing' })
    expect(await storage.getNote(note.id)).toBeUndefined()
    const other = await freshNote()
    await storage.deleteBoard(other.board.id)
    await expect(storage.updateNoteRecord({ ...other.note, content: 'ORPHAN' })).rejects.toMatchObject({ reason: 'board-missing' })
    expect(await storage.getNote(other.note.id)).toBeUndefined()
  })

  it('refuses a note moved to another board, a creation on a missing board, and a creation over an existing note', async () => {
    const a = await freshNote(); const b = await freshNote()
    await expect(storage.updateNoteRecord({ ...a.note, boardId: b.board.id })).rejects.toMatchObject({ reason: 'wrong-board' })
    await expect(storage.createNoteRecord({ ...a.note, id: 'brand-new', boardId: 'board-gone' })).rejects.toMatchObject({ reason: 'board-missing' })
    await expect(storage.createNoteRecord(a.note)).rejects.toMatchObject({ reason: 'note-exists' })
    expect(await storage.getNote('brand-new')).toBeUndefined()
  })

  it('an imported board gets fresh note revisions and no recovery stamp (no local lineage travels with a copy)', async () => {
    const imported = await storage.importBoardContent({ name: 'Imported', panels: [], canvas: null as never, notes: [{ id: 'n1', title: 'T', content: 'X', createdAt: 1, updatedAt: 1, revision: 'rev-from-elsewhere', recoveredFrom: { writerId: 'w', lineageId: 'l', generation: 1 } } as never], assets: [] } as never)
    const notes = await storage.getNotes(imported.id)
    expect(notes).toHaveLength(1)
    expect(notes[0].revision).toMatch(/^rev-[0-9a-f]{32}\.[0-9a-f]{16}$/)
    expect(notes[0].revision).not.toBe('rev-from-elsewhere')
    expect(notes[0].recoveredFrom).toBeUndefined()
  })

  it('an ordinary save clears the recovery stamp; only the recovered lineage\'s own older saves are refused (P2F)', async () => {
    const { note } = await freshNote('A')
    const stamp = { writerId: 'w-A', lineageId: 'lin-1', generation: 7 }
    const applied = await storage.applyRecoveredNote({ noteId: note.id, boardId: note.boardId, content: 'C', title: 'C', revision: createRevision('C'), recoveredFrom: stamp, accepts: () => true })
    expect(applied).toMatchObject({ status: 'applied' })
    // The same lineage's older save (generation 5): refused, nothing written.
    expect(await storage.updateNoteRecord({ ...note, content: 'B', revision: createRevision('B') }, { ...stamp, generation: 5 })).toMatchObject({ status: 'superseded' })
    expect((await storage.getNote(note.id))!.content).toBe('C')
    // Another page, or another lineage of the same page: ordinary last-writer-wins.
    expect(await storage.updateNoteRecord({ ...note, content: 'OTHER LINEAGE', revision: createRevision('OTHER LINEAGE') }, { ...stamp, lineageId: 'lin-2', generation: 1 })).toEqual({ status: 'written' })
    const after = await storage.getNote(note.id)
    expect(after!.content).toBe('OTHER LINEAGE')
    expect(after!.recoveredFrom).toBeUndefined()
  })
})

describe('the recovery decision', () => {
  const committed = (note: Note) => ({ kind: 'note' as const, identity: committedIdentity(note), content: note.content, title: note.title, boardId: note.boardId, recoveredFrom: note.recoveredFrom })
  /** A revision as the app writes it: a token, and the fingerprint of the writing committed with it. */
  const rev = (token: string, content: string) => `rev-${token}.${writingFingerprint(content)}`
  const note: Note = { id: 'n', boardId: 'b', title: 'T', content: 'COMMITTED', createdAt: 1, updatedAt: 1, revision: rev('A', 'COMMITTED') }

  it('applies a copy made from the committed version; keeps a copy made from another as a conflict', () => {
    expect(planNoteRecovery([{ key: 'k', record: copyOf(note, 'NEWER') }], committed(note))).toEqual([{ action: 'apply', key: 'k', record: expect.anything(), alsoRemove: [] }])
    expect(planNoteRecovery([{ key: 'k', record: copyOf(note, 'NEWER', { baseRevision: 'rev-OTHER' }) }], committed(note))).toEqual([{ action: 'conflict', key: 'k', reason: 'changed' }])
  })

  it('a version committed by the same editing (a pending capture, or a recovery of an earlier capture) is not a competing edit', () => {
    const intermediate = { ...note, revision: rev('B', 'INTERMEDIATE'), content: 'INTERMEDIATE' }
    const record = copyOf(note, 'LATEST', { baseRevision: note.revision, pendingRevisions: [intermediate.revision], generation: 9 })
    expect(planNoteRecovery([{ key: 'k', record }], committed(intermediate))[0]).toMatchObject({ action: 'apply' })
    expect(planNoteRecovery([{ key: 'k', record }], committed(note))[0]).toMatchObject({ action: 'apply' })
    expect(planNoteRecovery([{ key: 'k', record }], committed({ ...note, revision: rev('D', 'D'), content: 'D' }))[0]).toMatchObject({ action: 'conflict', reason: 'changed' })
    // Put back from this lineage's generation 7: a later capture (9) of the same lineage continues from it.
    const recovered = { ...note, revision: 'rev-R', content: 'R', recoveredFrom: { writerId: 'writer-old', lineageId: 'lineage-1', generation: 7 } }
    expect(captureAccepts(record, { identity: 'rev-R', recoveredFrom: recovered.recoveredFrom })).toBe(true)
    expect(captureAccepts({ ...record, lineageId: 'lineage-2' }, { identity: 'rev-R', recoveredFrom: recovered.recoveredFrom })).toBe(false)
    expect(captureAccepts({ ...record, generation: 5 }, { identity: 'rev-R', recoveredFrom: recovered.recoveredFrom })).toBe(false)
  })

  it('shorter and empty writing are valid latest states; only identical writing and title are redundant', () => {
    expect(planNoteRecovery([{ key: 'k', record: copyOf(note, '') }], committed(note))[0]).toMatchObject({ action: 'apply' })
    expect(planNoteRecovery([{ key: 'k', record: copyOf(note, 'C') }], committed(note))[0]).toMatchObject({ action: 'apply' })
    expect(planNoteRecovery([{ key: 'k', record: copyOf(note, 'COMMITTED') }], committed(note))).toEqual([{ action: 'remove', key: 'k' }])
    // Same writing, different title: not proven redundant, so it is decided like any other copy.
    expect(planNoteRecovery([{ key: 'k', record: copyOf(note, 'COMMITTED', { title: 'Renamed' }) }], committed(note))[0]).toMatchObject({ action: 'apply' })
  })

  it('two lineages that disagree are both kept; agreeing ones apply once', () => {
    const a = { key: 'a', record: copyOf(note, 'TAB A', { writerId: 'w-a', generation: 9 }) }
    const b = { key: 'b', record: copyOf(note, 'TAB B', { writerId: 'w-b', generation: 2, capturedAt: 999 }) }
    expect(planNoteRecovery([a, b], committed(note))).toEqual([{ action: 'conflict', key: 'a', reason: 'competing' }, { action: 'conflict', key: 'b', reason: 'competing' }])
    const same = { key: 'c', record: copyOf(note, 'TAB A', { writerId: 'w-c' }) }
    expect(planNoteRecovery([a, same], committed(note))).toEqual([{ action: 'apply', key: 'a', record: a.record, alsoRemove: ['c'] }])
  })

  it('within one lineage the later capture supersedes the earlier (an interrupted replacement); lineages are never ordered against each other', () => {
    const earlier = { key: 'e', record: copyOf(note, 'GEN 5', { generation: 5 }) }
    const later = { key: 'l', record: copyOf(note, 'GEN 7', { generation: 7 }) }
    expect(planNoteRecovery([later, earlier], committed(note))).toEqual([{ action: 'remove', key: 'e' }, { action: 'apply', key: 'l', record: later.record, alsoRemove: [] }])
    // Same page, another lineage (the note reopened): not superseded, and it disagrees.
    const reopened = { key: 'r', record: copyOf(note, 'REOPENED', { lineageId: 'lineage-2', generation: 1 }) }
    expect(planNoteRecovery([later, reopened], committed(note))).toEqual([{ action: 'conflict', key: 'l', reason: 'competing' }, { action: 'conflict', key: 'r', reason: 'competing' }])
  })

  it('a missing note or board is never recreated: the copy is kept for retrieval', () => {
    const k = { key: 'k', record: copyOf(note, 'X') }
    expect(planNoteRecovery([k], { kind: 'note-missing' })).toEqual([{ action: 'conflict', key: 'k', reason: 'deleted-note' }])
    expect(planNoteRecovery([k], { kind: 'board-missing' })).toEqual([{ action: 'conflict', key: 'k', reason: 'deleted-board' }])
  })

  it('a copy for the wrong board, or already settled as a conflict, is not applied; a failed restore is tried again', () => {
    expect(planNoteRecovery([{ key: 'k', record: copyOf(note, 'X', { boardId: 'elsewhere' }) }], committed(note))[0]).toMatchObject({ action: 'conflict' })
    expect(planNoteRecovery([{ key: 'k', record: copyOf(note, 'X'), state: { reason: 'competing', detectedAt: 1 } }], committed(note))[0]).toMatchObject({ action: 'conflict', reason: 'competing' })
    expect(planNoteRecovery([{ key: 'k', record: copyOf(note, 'X'), state: { reason: 'restore-failed', detectedAt: 1 } }], committed(note))[0]).toMatchObject({ action: 'apply' })
  })
})

describe('recovering at start-up (real transactions)', () => {
  it('applies a safe copy, commits it as a new revision stamped with its lineage, and removes the copy only after', async () => {
    const { note } = await freshNote()
    const key = put(copyOf(note, 'RECOVERED-LATEST', { generation: 4 }))
    const result = await recoverNotes(deps(), 'writer-now')
    expect(result.applied).toEqual([note.id])
    const stored = await storage.getNote(note.id)
    expect(stored).toMatchObject({ content: 'RECOVERED-LATEST', boardId: note.boardId, recoveredFrom: { writerId: 'writer-old', lineageId: 'lineage-1', generation: 4 } })
    expect(stored!.revision).not.toBe(note.revision)
    expect(stored!.document).toBeUndefined()
    expect(local.getItem(key)).toBeNull()
  })

  it('an intermediate capture from the same editing: recovered whether or not it committed before the page went', async () => {
    for (const intermediateCommitted of [false, true]) {
      const { note } = await freshNote('VERSION-A')
      const revisionB = createRevision('VERSION-B')
      const key = put(copyOf(note, 'VERSION-C', { pendingRevisions: [revisionB] }))
      if (intermediateCommitted) await storage.updateNoteRecord({ ...note, content: 'VERSION-B', revision: revisionB })
      const result = await recoverNotes(deps(), 'writer-now')
      expect(result.applied, String(intermediateCommitted)).toEqual([note.id])
      expect((await storage.getNote(note.id))!.content).toBe('VERSION-C')
      expect(local.getItem(key)).toBeNull()
    }
    const { note } = await freshNote('VERSION-A')
    const key = put(copyOf(note, 'VERSION-C', { pendingRevisions: [createRevision('PENDING')] }))
    await storage.updateNoteRecord({ ...note, content: 'VERSION-D', revision: createRevision('VERSION-D') })
    expect((await recoverNotes(deps(), 'writer-now')).applied).toEqual([])
    expect((await storage.getNote(note.id))!.content).toBe('VERSION-D')
    expect(stateOf(key)).toBe('changed')
    expect(JSON.parse(local.getItem(key)!).markdown).toBe('VERSION-C')
  })

  it('a competing commit after the copy was made: the note is kept and the copy marked beside it, unchanged', async () => {
    const { note } = await freshNote()
    const key = put(copyOf(note, 'MINE'))
    const before = local.getItem(key)
    await storage.updateNoteRecord({ ...note, content: 'OTHER TAB', revision: createRevision('OTHER TAB') })
    const result = await recoverNotes(deps(), 'writer-now')
    expect(result.applied).toEqual([])
    expect((await storage.getNote(note.id))!.content).toBe('OTHER TAB')
    expect(stateOf(key)).toBe('changed')
    expect(local.getItem(key)).toBe(before)
    expect(unresolvedRecoveryCopies(local, 'writer-now')).toHaveLength(1)
  })

  it('equal timestamps with different content are different versions (legacy notes without a revision)', async () => {
    const board = await storage.createBoard('legacy')
    const legacy: Note = { id: `legacy-${Math.random()}`, boardId: board.id, title: 'T', content: 'LEGACY ONE', createdAt: 5, updatedAt: 5 }
    await storage.createNoteRecord(legacy)
    const key = put(copyOf(legacy, 'RECOVERED'))
    const db = await (await import('idb')).openDB('my-states')
    await db.put('notes', { ...legacy, content: 'LEGACY TWO' }); db.close()
    await recoverNotes(deps(), 'writer-now')
    expect((await storage.getNote(legacy.id))!.content).toBe('LEGACY TWO')
    expect(stateOf(key)).toBe('changed')
  })

  it('the conditional write refuses when the note changes between the decision and the write (both orders)', async () => {
    const { note } = await freshNote()
    const stamp = { writerId: 'w', lineageId: 'l', generation: 1 }
    const recovered = { noteId: note.id, boardId: note.boardId, content: 'RECOVERED', title: 'T', revision: createRevision('RECOVERED'), recoveredFrom: stamp, accepts: (current: Note) => committedIdentity(current) === committedIdentity(note) }
    await storage.updateNoteRecord({ ...note, content: 'OTHER FIRST', revision: createRevision('OTHER FIRST') })
    expect(await storage.applyRecoveredNote(recovered)).toMatchObject({ status: 'conflict' })
    expect((await storage.getNote(note.id))!.content).toBe('OTHER FIRST')
    const second = await freshNote()
    const applied = await storage.applyRecoveredNote({ ...recovered, noteId: second.note.id, boardId: second.note.boardId, accepts: (current) => committedIdentity(current) === committedIdentity(second.note) })
    expect(applied).toMatchObject({ status: 'applied' })
    // Another tab's ordinary save then wins by last-writer-wins, as for any edit.
    await storage.updateNoteRecord({ ...second.note, content: 'OTHER AFTER', revision: createRevision('OTHER AFTER') })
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
    expect(stateOf(keyA)).toBe('deleted-note')
    expect(stateOf(keyB)).toBe('deleted-board')
  })

  it('is idempotent: a copy left behind after its writing was applied is simply removed', async () => {
    const { note } = await freshNote()
    const record = copyOf(note, 'APPLIED ALREADY', { title: 'APPLIED ALREADY' })
    const key = put(record)
    await recoverNotes(deps(), 'writer-now')
    put(record)
    const again = await recoverNotes(deps(), 'writer-now')
    expect(again.applied).toEqual([])
    expect(local.getItem(key)).toBeNull()
    expect((await storage.getNote(note.id))!.content).toBe('APPLIED ALREADY')
  })

  it('unreadable and unsupported copies are left alone and listed for retrieval; others still recover', async () => {
    const { note } = await freshNote()
    local.setItem(`${LEGACY_RECOVERY_KEY_PREFIX}junk:writer-x`, '{not json')
    local.setItem('mic:note-recovery:v2:future:writer-x:c', JSON.stringify({ ...copyOf(note, 'X'), version: 3 }))
    put(copyOf(note, 'STILL RECOVERED'))
    const result = await recoverNotes(deps(), 'writer-now')
    expect(result.applied).toEqual([note.id])
    expect(unresolvedRecoveryCopies(local, 'writer-now').map((copy) => copy.key).sort()).toEqual([`${LEGACY_RECOVERY_KEY_PREFIX}junk:writer-x`, 'mic:note-recovery:v2:future:writer-x:c'])
  })

  it("skips this page's own copies", async () => {
    const { note } = await freshNote()
    put(copyOf(note, 'MINE', { writerId: 'writer-now' }))
    expect((await recoverNotes(deps(), 'writer-now')).applied).toEqual([])
    expect(markdowns()).toEqual(['MINE'])
  })

  it('a refused capture write leaves the earlier capture in place, and writes nothing', () => {
    const note: Note = { id: 'n-q', boardId: 'b', title: 'T', content: 'C', createdAt: 1, updatedAt: 1, revision: 'r' }
    const key = put(copyOf(note, 'EARLIER COPY', { writerId: 'w' }))
    local.failWrites = true
    expect(writeRecoveryCopy(copyOf(note, 'NEWER COPY', { writerId: 'w', generation: 9 }), local)).toBeNull()
    expect(JSON.parse(local.getItem(key)!).markdown).toBe('EARLIER COPY')
    expect(listRecoveryCopies(local)).toHaveLength(1)
  })
})

describe('P2F: recovery races with the page that wrote the copy (barriers inside the real run)', () => {
  // The "other page" captures newer writing at an exact point of the starting page's run.
  const newer = (note: Note, markdown = 'GEN-7') => put(copyOf(note, markdown, { generation: 7, captureId: `newer-${Math.random()}` }))

  it('Race A, before the transaction: a capture written while the starting page reads the note survives, and is applied after', async () => {
    const { note } = await freshNote()
    put(copyOf(note, 'GEN-5', { generation: 5 }))
    let newerKey = ''
    await recoverNotes(deps({ getNote: async (id) => { const found = await storage.getNote(id); newerKey = newer(note); return found } }), 'writer-B')
    expect((await storage.getNote(note.id))!.content).toBe('GEN-5')
    expect(local.getItem(newerKey)).not.toBeNull()
    // The next start applies it: same lineage, continuing from the recovered generation 5.
    await recoverNotes(deps(), 'writer-C')
    expect((await storage.getNote(note.id))!.content).toBe('GEN-7')
    expect(local.getItem(newerKey)).toBeNull()
  })

  it('Race A, after the transaction: a capture written between the commit and the cleanup survives', async () => {
    const { note } = await freshNote()
    const olderKey = put(copyOf(note, 'GEN-5', { generation: 5 }))
    let newerKey = ''
    await recoverNotes(deps({ applyRecoveredNote: async (recovered) => { const outcome = await storage.applyRecoveredNote(recovered); newerKey = newer(note); return outcome } }), 'writer-B')
    expect((await storage.getNote(note.id))!.content).toBe('GEN-5')
    expect(local.getItem(olderKey)).toBeNull()
    expect(JSON.parse(local.getItem(newerKey)!).markdown).toBe('GEN-7')
  })

  it('Race B: marking a conflict never replaces a newer capture; the state applies to the capture it describes', async () => {
    const { note } = await freshNote()
    const olderKey = put(copyOf(note, 'GEN-5', { generation: 5 }))
    await storage.updateNoteRecord({ ...note, content: 'COMPETING', revision: createRevision('COMPETING') })
    let newerKey = ''
    await recoverNotes(deps({ getNote: async (id) => { const found = await storage.getNote(id); newerKey = newer(note); return found } }), 'writer-B')
    expect(stateOf(olderKey)).toBe('changed')
    expect(JSON.parse(local.getItem(newerKey)!).markdown).toBe('GEN-7')
    expect(stateOf(newerKey)).toBeNull()
    expect(markdowns()).toEqual(['GEN-5', 'GEN-7'])
  })

  it('Race C: redundant-copy cleanup removes only the capture proven redundant', async () => {
    const { note } = await freshNote('SAME')
    put(copyOf(note, 'SAME', { generation: 5, title: 'T' }))
    let newerKey = ''
    await recoverNotes(deps({ getNote: async (id) => { const found = await storage.getNote(id); newerKey = newer(note); return found } }), 'writer-B')
    expect(markdowns()).toEqual(['GEN-7'])
    expect(local.getItem(newerKey)).not.toBeNull()
  })

  it('Race D: a discard from a list read earlier never removes writing the person was not shown', () => {
    const note: Note = { id: 'n-d', boardId: 'b', title: 'T', content: 'C', createdAt: 1, updatedAt: 1, revision: 'r' }
    const shownKey = put(copyOf(note, 'SHOWN'))
    const shown = listRecoveryCopies(local)[0]
    const newerKey = put(copyOf(note, 'NEWER, NEVER SHOWN', { generation: 9 }))
    expect(discardRecoveryCopy(shown.key, shown.raw, local)).toBe(true)
    expect(local.getItem(shownKey)).toBeNull()
    expect(local.getItem(newerKey)).not.toBeNull()
    // Already gone (recovered or removed in another tab): nothing happens.
    expect(discardRecoveryCopy(shown.key, shown.raw, local)).toBe(false)
    // A P2 copy rewritten in place by a P2 page still open: refused, kept.
    const legacyKey = `${LEGACY_RECOVERY_KEY_PREFIX}${note.id}:w-old`
    local.setItem(legacyKey, JSON.stringify({ ...legacyOf(note, 'OLD'), markdown: 'OLD' }))
    const legacyShown = listRecoveryCopies(local).find((copy) => copy.key === legacyKey)!
    local.setItem(legacyKey, JSON.stringify({ ...legacyOf(note, 'REWRITTEN'), generation: 99 }))
    expect(discardRecoveryCopy(legacyKey, legacyShown.raw, local)).toBe(false)
    expect(local.getItem(legacyKey)).not.toBeNull()
  })

  it('Race E: the writer\'s own older queued save cannot replace the writing another page recovered from it', async () => {
    for (const when of ['queued', 'retry', 'commits-first'] as const) {
      const { note } = await freshNote('A')
      const revB = createRevision('B')
      // Writer A captured B for saving (generation 5), then copied C (generation 7) while hidden.
      const origin = { writerId: 'writer-old', lineageId: 'lineage-1', generation: 5 }
      if (when === 'commits-first') expect(await storage.updateNoteRecord({ ...note, content: 'B', revision: revB }, origin)).toEqual({ status: 'written' })
      put(copyOf(note, 'C', { generation: 7, pendingRevisions: [revB] }))
      expect((await recoverNotes(deps(), 'writer-B')).applied).toEqual([note.id])
      // B, still queued or waiting for a retry, now runs.
      if (when !== 'commits-first') expect(await storage.updateNoteRecord({ ...note, content: 'B', revision: revB }, origin), when).toMatchObject({ status: 'superseded' })
      expect((await storage.getNote(note.id))!.content, when).toBe('C')
    }
  })
})

/** A P2 (version 1) copy, as P2 wrote it. */
const legacyOf = (note: Note, markdown: string) => ({
  version: 1, recoveryId: `r-${Math.random()}`, writerId: 'w-old', boardId: note.boardId, noteId: note.id,
  baseRevision: committedIdentity(note), pendingRevisions: [], generation: 3, capturedAt: 10, final: true, title: 'T', markdown,
})

describe('P2F: copies kept by P2 (version 1)', () => {
  it('are applied when safe, kept with their recorded conflict, and never rewritten', async () => {
    const a = await freshNote(); const b = await freshNote()
    const keyA = `${LEGACY_RECOVERY_KEY_PREFIX}${a.note.id}:w-old`
    local.setItem(keyA, JSON.stringify(legacyOf(a.note, 'FROM P2')))
    const keyB = `${LEGACY_RECOVERY_KEY_PREFIX}${b.note.id}:w-old`
    const rawB = JSON.stringify({ ...legacyOf(b.note, 'P2 CONFLICT'), conflict: { reason: 'changed', detectedAt: 1 } })
    local.setItem(keyB, rawB)
    const result = await recoverNotes(deps(), 'writer-now')
    expect(result.applied).toEqual([a.note.id])
    expect((await storage.getNote(a.note.id))!.content).toBe('FROM P2')
    expect(local.getItem(keyA)).toBeNull()
    expect((await storage.getNote(b.note.id))!.content).toBe('COMMITTED-A')
    expect(local.getItem(keyB)).toBe(rawB)
    expect(unresolvedRecoveryCopies(local, 'writer-now').map((copy) => [copy.key, copy.state?.reason])).toEqual([[keyB, 'changed']])
    // A second start changes nothing: no repeated copying or migration.
    await recoverNotes(deps(), 'writer-later')
    expect(local.getItem(keyB)).toBe(rawB)
    expect(listRecoveryCopies(local)).toHaveLength(1)
  })
})

describe('P2F: a restore that storage refuses', () => {
  const refusing = (times: number) => {
    let left = times
    return { applyRecoveredNote: async (recovered: Parameters<typeof storage.applyRecoveredNote>[0]) => {
      if (left-- > 0) throw new DOMException('injected', 'QuotaExceededError')
      return storage.applyRecoveredNote(recovered)
    } }
  }

  it('keeps the copy, offers it now, and succeeds on a later try against the note as it is then', async () => {
    const { note } = await freshNote()
    const key = put(copyOf(note, 'TO RESTORE'))
    const first = await recoverNotes(deps(refusing(2)), 'writer-now')
    expect(first).toMatchObject({ applied: [], failed: 1 })
    expect((await storage.getNote(note.id))!.content).toBe('COMMITTED-A')
    expect(stateOf(key)).toBe('restore-failed')
    expect(unresolvedRecoveryCopies(local, 'writer-now').map((copy) => copy.key)).toEqual([key])
    // Refused again: still kept.
    expect(await recoverNotes(deps(refusing(1)), 'writer-2')).toMatchObject({ failed: 1 })
    expect(local.getItem(key)).not.toBeNull()
    // Then storage accepts it.
    expect((await recoverNotes(deps(), 'writer-3')).applied).toEqual([note.id])
    expect((await storage.getNote(note.id))!.content).toBe('TO RESTORE')
    expect(local.getItem(key)).toBeNull()
    expect(listRecoveryCopies(local)).toHaveLength(0)
  })

  it('a transaction abort, a transient error and a refused read all keep the copy', async () => {
    for (const error of [new DOMException('aborted', 'AbortError'), new Error('transient')]) {
      const { note } = await freshNote()
      const key = put(copyOf(note, 'KEPT'))
      await recoverNotes(deps({ applyRecoveredNote: async () => { throw error } }), 'writer-now')
      expect(stateOf(key)).toBe('restore-failed')
    }
    const { note } = await freshNote()
    const key = put(copyOf(note, 'KEPT'))
    await recoverNotes(deps({ getNote: async () => { throw new Error('read refused') } }), 'writer-now')
    expect(stateOf(key)).toBe('restore-failed')
    expect((await storage.getNote(note.id))!.content).toBe('COMMITTED-A')
  })

  it('the retry decides again inside its transaction: a commit landing between the decision and the write is not overwritten', async () => {
    const { note } = await freshNote()
    const key = put(copyOf(note, 'MINE'))
    await recoverNotes(deps(refusing(1)), 'writer-now')
    expect(stateOf(key)).toBe('restore-failed')
    // The retry: the decision is made against the note as read, then another tab commits, then the write.
    await recoverNotes(deps({ applyRecoveredNote: async (recovered) => {
      await storage.updateNoteRecord({ ...note, content: 'LANDED IN BETWEEN', revision: createRevision('LANDED IN BETWEEN') })
      return storage.applyRecoveredNote(recovered)
    } }), 'writer-2')
    expect((await storage.getNote(note.id))!.content).toBe('LANDED IN BETWEEN')
    expect(stateOf(key)).toBe('changed')
  })

  it('the retry decides again: a competing commit in between is not overwritten; a deleted note is not recreated', async () => {
    const a = await freshNote()
    const keyA = put(copyOf(a.note, 'MINE'))
    await recoverNotes(deps(refusing(1)), 'writer-now')
    await storage.updateNoteRecord({ ...a.note, content: 'COMPETING', revision: createRevision('COMPETING') })
    await recoverNotes(deps(), 'writer-2')
    expect((await storage.getNote(a.note.id))!.content).toBe('COMPETING')
    expect(stateOf(keyA)).toBe('changed')
    const b = await freshNote()
    const keyB = put(copyOf(b.note, 'MINE'))
    await recoverNotes(deps(refusing(1)), 'writer-now')
    await storage.deleteNote(b.note.id)
    await recoverNotes(deps(), 'writer-2')
    expect(await storage.getNote(b.note.id)).toBeUndefined()
    expect(stateOf(keyB)).toBe('deleted-note')
  })
})

describe('P3A: replacing a capture never puts the earlier one at risk', () => {
  const note: Note = { id: 'n-big', boardId: 'b', title: 'T', content: 'C', createdAt: 1, updatedAt: 1, revision: 'r' }
  const big = (fill: string, generation: number) => copyOf(note, fill.repeat(3000), { writerId: 'w', generation })

  it('writes the new capture, then removes the previous one; repeated replacement leaves exactly one', () => {
    let previous = put(big('a', 1))
    for (let generation = 2; generation <= 5; generation++) {
      const key = replaceRecoveryCopy(big(String(generation), generation), previous, local)!
      expect(local.getItem(previous)).toBeNull()
      previous = key
    }
    expect(listRecoveryCopies(local).map((copy) => copy.record!.generation)).toEqual([5])
  })

  it('when both do not fit, the new one is refused and the previous one is left exactly as it was, untouched', () => {
    const previous = put(big('a', 1))
    const other = put(copyOf({ ...note, id: 'n-other' }, 'OTHER UNRESOLVED', { writerId: 'w-other' }))
    const before = local.getItem(previous)
    local.limit = (before!.length + local.getItem(other)!.length) + 1000
    const removalsBefore = local.removals
    expect(replaceRecoveryCopy(big('b', 2), previous, local)).toBeNull()
    // Nothing was removed at all: not the previous capture, not an unrelated one.
    expect(local.removals).toBe(removalsBefore)
    expect(local.getItem(previous)).toBe(before)
    expect(local.getItem(other)).not.toBeNull()
    expect(listRecoveryCopies(local)).toHaveLength(2)
  })

  it('a refused write after another page took space also leaves the previous capture', () => {
    const previous = put(big('a', 1))
    const before = local.getItem(previous)
    local.setItem('mic:other-page-data', 'x'.repeat(2000))
    local.limit = before!.length + 2000 + 100
    expect(replaceRecoveryCopy(big('b', 2), previous, local)).toBeNull()
    expect(local.getItem(previous)).toBe(before)
  })

  it('if removing the previous capture fails after the new one is stored, both remain, and start-up keeps only the later', async () => {
    const { note: stored } = await freshNote('COMMITTED')
    const previous = put(copyOf(stored, 'EARLIER', { generation: 3 }))
    local.failRemoves = true
    const key = replaceRecoveryCopy(copyOf(stored, 'LATER', { generation: 4 }), previous, local)!
    local.failRemoves = false
    expect(local.getItem(previous)).not.toBeNull()
    expect(local.getItem(key)).not.toBeNull()
    const result = await recoverNotes(deps(), 'writer-now')
    expect(result.applied).toEqual([stored.id])
    expect((await storage.getNote(stored.id))!.content).toBe('LATER')
    expect(listRecoveryCopies(local)).toHaveLength(0)
  })
})

describe('P2F: deliberate deletion and retention', () => {
  it('names exactly the captures there are now; one captured afterwards is kept, retrievable, and never recreates the note', async () => {
    const { note } = await freshNote()
    put(copyOf(note, 'OTHER TAB', { writerId: 'w-other' }))
    put(copyOf(note, 'MINE', { writerId: 'writer-now', lineageId: 'mine' }))
    const discards = deletionDiscards({ noteId: note.id }, local, 'writer-now')
    expect(discards).toMatchObject({ unrestored: 1 })
    expect(discards.keys).toHaveLength(2)
    // While the confirmation is open, a stale tab captures more writing.
    const lateKey = put(copyOf(note, 'CAPTURED DURING THE CONFIRMATION', { writerId: 'w-stale' }))
    await storage.deleteNote(note.id)
    for (const key of discards.keys) removeRecoveryCopy(key, local)
    expect(markdowns()).toEqual(['CAPTURED DURING THE CONFIRMATION'])
    await recoverNotes(deps(), 'writer-next')
    expect(await storage.getNote(note.id)).toBeUndefined()
    expect(stateOf(lateKey)).toBe('deleted-note')
    expect(unresolvedRecoveryCopies(local, 'writer-next')).toHaveLength(1)
  })

  it('a board deletion covers every note on the board; nothing is said when there is nothing unrestored', async () => {
    const { board, note } = await freshNote()
    const second: Note = { ...note, id: `${note.id}-2` }
    await storage.createNoteRecord(second)
    put(copyOf(note, 'ONE', { writerId: 'w-1' }))
    put(copyOf(second, 'TWO', { writerId: 'w-2' }))
    expect(deletionDiscards({ boardId: board.id }, local, 'writer-now')).toMatchObject({ unrestored: 2 })
    expect(recoveryCopiesFor({ boardId: board.id }, local)).toHaveLength(2)
    expect(deletionDiscards({ boardId: 'another-board' }, local, 'writer-now')).toEqual({ keys: [], unrestored: 0 })
  })

  it('kept copies do not expire; a state with no capture beside it is cleared', async () => {
    const { note } = await freshNote()
    const key = put(copyOf(note, 'KEPT', { capturedAt: 0, baseRevision: 'rev-elsewhere' }))
    await recoverNotes(deps(), 'writer-1')
    await recoverNotes(deps(), 'writer-2')
    expect(local.getItem(key)).not.toBeNull()
    expect(stateOf(key)).toBe('changed')
    removeRecoveryCopy(key, local)
    local.setItem(`${RECOVERY_STATE_PREFIX}gone:w:c`, JSON.stringify({ reason: 'changed', detectedAt: 1 }))
    await recoverNotes(deps(), 'writer-3')
    expect(local.length).toBe(0)
  })

  it('a state is never recorded for a capture that is no longer there', () => {
    markRecoveryState(recoveryKey({ noteId: 'n', writerId: 'w', captureId: 'c' }), 'changed', local)
    expect(local.length).toBe(0)
  })
})

describe('P3A: what the recovery stamp (recoveredFrom) does and does not guarantee', () => {
  // Real fake-indexeddb transactions, storage level. Writer A's lineage L1 was recovered at generation 7.
  const stamp = { writerId: 'writer-A', lineageId: 'L1', generation: 7 }
  async function recovered() {
    const { note } = await freshNote('A')
    expect(await storage.applyRecoveredNote({ noteId: note.id, boardId: note.boardId, content: 'GEN-7', title: 'GEN-7', revision: createRevision('GEN-7'), recoveredFrom: stamp, accepts: () => true })).toMatchObject({ status: 'applied' })
    return note
  }
  const save = (note: Note, content: string, origin?: { writerId: string; lineageId: string; generation: number }) =>
    storage.updateNoteRecord({ ...note, content, revision: createRevision(content) }, origin)

  it('Sequence A: an older (or equal) save of the recovered lineage is refused while the stamp is there', async () => {
    const note = await recovered()
    expect(await save(note, 'GEN-5', { ...stamp, generation: 5 })).toMatchObject({ status: 'superseded' })
    expect(await save(note, 'GEN-7 AGAIN', { ...stamp, generation: 7 })).toMatchObject({ status: 'superseded' })
    expect((await storage.getNote(note.id))!.content).toBe('GEN-7')
  })

  it('Sequence B: a newer save of the recovered lineage is written, and clears the stamp', async () => {
    const note = await recovered()
    expect(await save(note, 'GEN-8', { ...stamp, generation: 8 })).toEqual({ status: 'written' })
    const after = (await storage.getNote(note.id))!
    expect(after.content).toBe('GEN-8')
    expect(after.recoveredFrom).toBeUndefined()
  })

  it('Sequence C: a competing writer\'s ordinary save clears the stamp; an older save of the recovered lineage is then written (last writer wins)', async () => {
    const note = await recovered()
    expect(await save(note, 'WRITER-B', { writerId: 'writer-B', lineageId: 'LB', generation: 1 })).toEqual({ status: 'written' })
    expect((await storage.getNote(note.id))!.recoveredFrom).toBeUndefined()
    // Storage level only: in the app this older save could not still be queued (see the P2F final corrections report).
    expect(await save(note, 'GEN-5', { ...stamp, generation: 5 })).toEqual({ status: 'written' })
    expect((await storage.getNote(note.id))!.content).toBe('GEN-5')
  })

  it('Sequence D: after the same lineage\'s newer save cleared the stamp, an older save of that lineage is written at the storage level', async () => {
    const note = await recovered()
    await save(note, 'GEN-8', { ...stamp, generation: 8 })
    expect(await save(note, 'GEN-5', { ...stamp, generation: 5 })).toEqual({ status: 'written' })
    expect((await storage.getNote(note.id))!.content).toBe('GEN-5')
  })

  it('Sequence E: a reopened note is a new lineage; its saves are never compared with the recovered lineage\'s generations', async () => {
    const note = await recovered()
    // Reopened: lineage L2 starts again at generation 1, lower than 7, and is written.
    expect(await save(note, 'REOPENED GEN-1', { writerId: 'writer-A', lineageId: 'L2', generation: 1 })).toEqual({ status: 'written' })
    expect((await storage.getNote(note.id))!.content).toBe('REOPENED GEN-1')
    // A save without an origin (renaming an old-format note, say) is ordinary too, and clears any stamp.
    const other = await recovered()
    expect(await storage.updateNoteRecord({ ...other, content: 'NO ORIGIN', revision: createRevision('NO ORIGIN') })).toEqual({ status: 'written' })
    expect((await storage.getNote(other.id))!.recoveredFrom).toBeUndefined()
  })

  it('a later recovery of the same lineage replaces the stamp with its own generation', async () => {
    const note = await recovered()
    expect(await storage.applyRecoveredNote({ noteId: note.id, boardId: note.boardId, content: 'GEN-9', title: 'GEN-9', revision: createRevision('GEN-9'), recoveredFrom: { ...stamp, generation: 9 }, accepts: () => true })).toMatchObject({ status: 'applied' })
    expect((await storage.getNote(note.id))!.recoveredFrom).toEqual({ ...stamp, generation: 9 })
    expect(await save(note, 'GEN-8', { ...stamp, generation: 8 })).toMatchObject({ status: 'superseded' })
  })
})

/**
 * R2A, Part B: an older version of the app (main `7f32491`) saves a note as
 * `put({ ...stored, content, updatedAt })`, keeping the candidate's `revision`
 * (and any `recoveredFrom` stamp) beside different writing. Reproduced with
 * actual production builds (docs/diagnostics/r2a/mixed-version-writing-*.log):
 * before R2A, start-up recovery then put a capture back over that writing and
 * removed the capture. `olderAppSaves` writes exactly what that build writes.
 */
describe('R2A: writing saved by an older version that keeps a stale revision', () => {
  async function olderAppSaves(noteId: string, change: Partial<Note>) {
    const db = await openDB('my-states')
    const stored = await db.get('notes', noteId) as Note
    await db.put('notes', { ...stored, ...change, updatedAt: stored.updatedAt + 1000 })
    db.close()
  }
  const content = async (id: string) => (await storage.getNote(id))!.content

  it('stale base revision: the older version\'s writing is kept, and so is the capture, for retrieval', async () => {
    const { note } = await freshNote('A')
    const key = put(copyOf(note, 'B'))
    await olderAppSaves(note.id, { content: 'C' })
    expect((await storage.getNote(note.id))!.revision).toBe(note.revision)
    const result = await recoverNotes(deps(), 'writer-now')
    expect(result.applied).toEqual([])
    expect(await content(note.id)).toBe('C')
    expect(stateOf(key)).toBe('changed')
    expect(unresolvedRecoveryCopies(local, 'writer-now').map((copy) => copy.record?.markdown)).toEqual(['B'])
  })

  it('stale intermediate revision: a pending capture of the same editing, changed by the older version, is not taken for that capture', async () => {
    const { note } = await freshNote('A')
    const revB = createRevision('B1')
    await storage.updateNoteRecord({ ...note, content: 'B1', revision: revB })
    const key = put(copyOf(note, 'B2', { pendingRevisions: [revB], generation: 5 }))
    await olderAppSaves(note.id, { content: 'C' })
    expect((await recoverNotes(deps(), 'writer-now')).applied).toEqual([])
    expect(await content(note.id)).toBe('C')
    expect(stateOf(key)).toBe('changed')
  })

  it('a recovery stamp kept by the older version beside its own writing does not let a later capture of that editing through', async () => {
    const { note } = await freshNote('A')
    const stamp = { writerId: 'writer-old', lineageId: 'lineage-1', generation: 3 }
    expect(await storage.applyRecoveredNote({ noteId: note.id, boardId: note.boardId, content: 'R', title: 'R', revision: createRevision('R'), recoveredFrom: stamp, accepts: () => true })).toMatchObject({ status: 'applied' })
    await olderAppSaves(note.id, { content: 'C' })
    expect((await storage.getNote(note.id))!.recoveredFrom).toEqual(stamp)
    const key = put(copyOf(note, 'LATER', { baseRevision: 'rev-unrelated', generation: 9 }))
    expect((await recoverNotes(deps(), 'writer-now')).applied).toEqual([])
    expect(await content(note.id)).toBe('C')
    expect(stateOf(key)).toBe('changed')
  })

  it('no material change: the older version rewrites the record (another time, no closing line break) and recovery still applies', async () => {
    const { note } = await freshNote('A\n')
    const key = put(copyOf(note, 'B'))
    await olderAppSaves(note.id, { content: 'A' })
    expect((await recoverNotes(deps(), 'writer-now')).applied).toEqual([note.id])
    expect(await content(note.id)).toBe('B')
    expect(local.getItem(key)).toBeNull()
  })

  it('matching content with its own revision is ordinary recovery, including rich writing byte for byte', async () => {
    const rich = '# Title\n\n| a | b |\n| - | - |\n| 1 | 2 |\n\n- [x] done\n\n![picture](data:image/png;base64,iVBORw0KGgo=)\n\n> quoted *emphasis* and `code`\n'
    const { note } = await freshNote('A')
    put(copyOf(note, rich))
    expect((await recoverNotes(deps(), 'writer-now')).applied).toEqual([note.id])
    const stored = (await storage.getNote(note.id))!
    expect(stored.content).toBe(rich)
    expect(committedIdentity(stored)).toBe(stored.revision)
  })

  it('a legacy note (no revision): unchanged it accepts its capture; changed it keeps both', async () => {
    for (const changed of [false, true]) {
      const board = await storage.createBoard('legacy')
      const legacy: Note = { id: `legacy-${changed}`, boardId: board.id, title: 'T', content: 'PRODUCTION', createdAt: 1, updatedAt: 1 }
      await storage.createNoteRecord(legacy)
      const key = put(copyOf(legacy, 'UPGRADED'))
      if (changed) await olderAppSaves(legacy.id, { content: 'CHANGED ON MAIN' })
      await recoverNotes(deps(), 'writer-now')
      expect(await content(legacy.id), String(changed)).toBe(changed ? 'CHANGED ON MAIN' : 'UPGRADED')
      expect(local.getItem(key) === null, String(changed)).toBe(!changed)
    }
  })

  it('existing captures made against a revision from before fingerprints are kept for retrieval, never applied blind or discarded', async () => {
    const board = await storage.createBoard('pre-R2A')
    const older: Note = { id: 'pre-r2a', boardId: board.id, title: 'T', content: 'A', createdAt: 1, updatedAt: 1, revision: 'rev-0123456789abcdef0123456789abcdef' }
    await storage.createNoteRecord(older)
    const v2 = put(copyOf(older, 'V2 WRITING', { baseRevision: older.revision! }))
    const v1Key = `${LEGACY_RECOVERY_KEY_PREFIX}${older.id}:writer-p2`
    local.setItem(v1Key, JSON.stringify({ version: 1, recoveryId: 'r1', writerId: 'writer-p2', boardId: board.id, noteId: older.id, baseRevision: older.revision, pendingRevisions: [], generation: 2, capturedAt: 1, final: true, title: 'T', markdown: 'V1 WRITING' }))
    expect((await recoverNotes(deps(), 'writer-now')).applied).toEqual([])
    expect(await content(older.id)).toBe('A')
    expect(unresolvedRecoveryCopies(local, 'writer-now').map((copy) => copy.record?.markdown).sort()).toEqual(['V1 WRITING', 'V2 WRITING'])
    expect(stateOf(v2)).toBe('changed')
  })

  it('the decision is made again inside the write\'s transaction: a stale-revision write landing in between is not overwritten', async () => {
    const { note } = await freshNote('A')
    const key = put(copyOf(note, 'B'))
    const result = await recoverNotes(deps({ applyRecoveredNote: async (recovered) => {
      await olderAppSaves(note.id, { content: 'C IN BETWEEN' })
      return storage.applyRecoveredNote(recovered)
    } }), 'writer-now')
    expect(result.applied).toEqual([])
    expect(await content(note.id)).toBe('C IN BETWEEN')
    expect(stateOf(key)).toBe('changed')
  })

  it('deletion by the older version: nothing is recreated, and the capture stays retrievable', async () => {
    for (const what of ['note', 'board'] as const) {
      const { board, note } = await freshNote('A')
      const key = put(copyOf(note, `B-${what}`))
      const db = await openDB('my-states')
      if (what === 'note') await db.delete('notes', note.id)
      else { await db.delete('notes', note.id); await db.delete('boards', board.id) }
      db.close()
      await recoverNotes(deps(), 'writer-now')
      expect(await storage.getNote(note.id)).toBeUndefined()
      expect(await storage.boardExists(board.id)).toBe(what === 'note')
      expect(stateOf(key)).toBe(what === 'note' ? 'deleted-note' : 'deleted-board')
    }
  })

  it('a revision the app writes holds its writing; the check costs one pass over the Markdown', () => {
    const large = `${'x'.repeat(3_600_000)}\n`
    const revision = createRevision(large)
    const started = performance.now()
    expect(committedIdentity({ content: large, revision, title: '', updatedAt: 1 })).toBe(revision)
    expect(performance.now() - started).toBeLessThan(500)
    expect(committedIdentity({ content: `${large}y`, revision, title: '', updatedAt: 1 })).not.toBe(revision)
  })
})
