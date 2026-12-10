import './test/setup'
import { openDB } from 'idb'
import { strFromU8, unzipSync } from 'fflate'
import type { TLStoreSnapshot } from 'tldraw'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { duplicateBoard, exportBoardArchive } from './boardArchive'
import { draftFromDocument } from './panelStore'
import type { PanelShape } from './panelShapeSchema'
import type { LocalPresentationRecovery } from './presentationRecovery'
import { createBoard, getBoard, renameBoard, saveBoardDocument, setBoardTheme, storedRecoveryOf, withRecoveryOf } from './storage'
import { SaveQueue } from './saveQueue'
import type { Board, CanvasState } from './types'

// Stage 1, Step 5: the restoration facts a board needs to give back its
// ordinary layout are saved in the board's own record, in the same put as its
// document; they stay on this device; and what leaves the device (export,
// duplication) is the board in its ordinary presentation.

afterEach(() => vi.restoreAllMocks())

async function rawRecord(boardId: string) {
  const db = await openDB('my-states')
  const record = await db.get('boards', boardId)
  db.close()
  return record as (Board & { local?: { presentationRecovery?: unknown } }) | undefined
}

const shapesOf = (document: TLStoreSnapshot) => Object.values(document.store).filter((record) => (record as PanelShape).type === 'music-panel') as PanelShape[]
const rectOf = (shape: PanelShape) => ({ x: shape.x, y: shape.y, w: shape.props.w, h: shape.props.h, rotation: shape.rotation })
const big = { x: -737, y: -397, w: 1493, h: 897, rotation: 0 }

/** A saved board whose Music panel is in full screen over focus view, with the facts to undo both. */
async function boardInFullScreen(name = 'Lifecycle') {
  const board = await createBoard(name)
  const document = JSON.parse(JSON.stringify(board.document)) as TLStoreSnapshot
  const music = shapesOf(document).find((shape) => shape.props.panel.type === 'spotify')!
  const ordinary = rectOf(music)
  const focusRect = { ...ordinary, w: 520, h: 210 }
  document.store[music.id] = { ...music, x: big.x, y: big.y, props: { ...music.props, w: big.w, h: big.h, focusView: true } } as PanelShape
  const recovery: LocalPresentationRecovery = {
    version: 1,
    facts: { fullScreen: { panelId: music.props.panelId, restore: focusRect }, focus: { [music.props.panelId]: { restore: ordinary } } },
    provenance: { [music.props.panelId]: { focusRestore: true } },
  }
  // A camera, so the draft carries a layout for every panel.
  await saveBoardDocument(board.id, document, { x: 0, y: 0, z: 1 }, recovery)
  return { board, document, recovery, music: { id: music.id, panelId: music.props.panelId, ordinary } }
}

const layoutOf = (canvas: CanvasState | null, panelId: string) => canvas?.panels.find((panel) => panel.panelId === panelId)

describe('the recovery saved in the board record', () => {
  it('starts as an explicit empty recovery, and never appears on the Board the app reads', async () => {
    const board = await createBoard('Fresh')
    expect((await rawRecord(board.id))?.local).toEqual({ presentationRecovery: { version: 1, facts: {} } })
    const read = (await getBoard(board.id))!
    expect('local' in read).toBe(false)
    expect(storedRecoveryOf(read)).toEqual({ status: 'valid', recovery: { version: 1, facts: {} } })
  })

  it('is written in the same record put as the document, and kept by a save that brings none', async () => {
    const { board, document, recovery } = await boardInFullScreen()
    const record = await rawRecord(board.id)
    expect(record?.document).toEqual(document)
    expect(record?.local?.presentationRecovery).toEqual(recovery)
    await saveBoardDocument(board.id, document, { x: 1, y: 2, z: 1 })
    expect((await rawRecord(board.id))?.local?.presentationRecovery).toEqual(recovery)
  })

  it('is kept when the board is renamed or given a theme', async () => {
    const { board, recovery } = await boardInFullScreen()
    await renameBoard(board.id, 'Renamed')
    await setBoardTheme(board.id, 'my-states-default')
    const record = await rawRecord(board.id)
    expect(record?.name).toBe('Renamed')
    expect(record?.local?.presentationRecovery).toEqual(recovery)
  })

  it('leaves the previous document and recovery together when the save fails', async () => {
    const { board, document, recovery } = await boardInFullScreen()
    const put = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(() => { throw new DOMException('Quota exceeded', 'QuotaExceededError') })
    await expect(saveBoardDocument(board.id, JSON.parse(JSON.stringify(board.document)), board.camera, { version: 1, facts: {} })).rejects.toThrow()
    put.mockRestore()
    const record = await rawRecord(board.id)
    expect(record?.document).toEqual(document)
    expect(record?.local?.presentationRecovery).toEqual(recovery)
  })

  it('reads a record saved before Step 5 as absent, and a newer version as unsupported', async () => {
    const board = await createBoard('Older')
    const db = await openDB('my-states')
    const record = await db.get('boards', board.id)
    delete record.local
    await db.put('boards', record)
    expect(storedRecoveryOf((await getBoard(board.id))!)).toEqual({ status: 'absent' })
    await db.put('boards', { ...record, local: { presentationRecovery: { version: 7, facts: {} } } })
    db.close()
    expect(storedRecoveryOf((await getBoard(board.id))!)).toEqual({ status: 'unsupported-version', version: 7 })
  })
})

describe('what leaves the device', () => {
  it('exports the board in its ordinary layout, with nothing local in the file', async () => {
    const { board, music } = await boardInFullScreen('Export me')
    const onIncomplete = vi.fn()
    const entries = unzipSync(new Uint8Array(await (await exportBoardArchive(board.id, { presentation: 'ordinary', onIncomplete })).arrayBuffer()))
    const manifestText = strFromU8(entries['manifest.json'])
    const manifest = JSON.parse(manifestText) as { canvas: CanvasState | null; panels: Array<{ id: string; focusView: boolean }> }
    expect(layoutOf(manifest.canvas, music.panelId)).toMatchObject({ x: music.ordinary.x, y: music.ordinary.y, w: music.ordinary.w, h: music.ordinary.h })
    expect(manifest.panels.find((panel) => panel.id === music.panelId)?.focusView).toBe(false)
    expect(onIncomplete).not.toHaveBeenCalled()
    for (const word of ['presentationRecovery', 'provenance', '"local"', 'fullScreen']) expect(manifestText).not.toContain(word)
  })

  it('keeps the as-saved panels for share links (unchanged in Step 5)', async () => {
    const { board, music } = await boardInFullScreen('Share me')
    const entries = unzipSync(new Uint8Array(await (await exportBoardArchive(board.id)).arrayBuffer()))
    const manifestText = strFromU8(entries['manifest.json'])
    const manifest = JSON.parse(manifestText) as { canvas: CanvasState | null; panels: Array<{ id: string; focusView: boolean }> }
    expect(layoutOf(manifest.canvas, music.panelId)).toMatchObject({ x: big.x, y: big.y, w: big.w, h: big.h })
    expect(manifest.panels.find((panel) => panel.id === music.panelId)?.focusView).toBe(true)
    expect(manifestText).not.toContain('presentationRecovery')
  })

  it('reports an export whose temporary layout could not be undone exactly', async () => {
    const board = await createBoard('No memory')
    const document = JSON.parse(JSON.stringify(board.document)) as TLStoreSnapshot
    const music = shapesOf(document).find((shape) => shape.props.panel.type === 'spotify')!
    document.store[music.id] = { ...music, props: { ...music.props, w: 520, h: 210, focusView: true } } as PanelShape
    await saveBoardDocument(board.id, document, board.camera, { version: 1, facts: {} })
    const onIncomplete = vi.fn()
    await exportBoardArchive(board.id, { presentation: 'ordinary', onIncomplete })
    expect(onIncomplete).toHaveBeenCalledWith({ [music.props.panelId]: 'missing' })
  })

  it('duplicates into the ordinary layout, as a board with no temporary presentation to remember', async () => {
    const { board, music } = await boardInFullScreen('Duplicate me')
    const copy = await duplicateBoard(board.id, 'Copy')
    const read = (await getBoard(copy.id))!
    const draft = draftFromDocument(read.document, read.camera)
    const panel = draft.panels.find((p) => p.type === 'spotify')!
    expect(panel.focusView).toBe(false)
    expect(layoutOf(draft.canvas, panel.id)).toMatchObject({ w: music.ordinary.w, h: music.ordinary.h })
    expect((await rawRecord(copy.id))?.local).toEqual({ presentationRecovery: { version: 1, facts: {} } })
  })
})

describe('which stored recovery a board object goes with', () => {
  it('is the one written, for the board every record writer returns', async () => {
    const { board, document, recovery } = await boardInFullScreen('Writers')
    expect(storedRecoveryOf(await saveBoardDocument(board.id, document, { x: 0, y: 0, z: 1 }, recovery))).toEqual({ status: 'valid', recovery })
    expect(storedRecoveryOf(await renameBoard(board.id, 'Renamed'))).toEqual({ status: 'valid', recovery })
    expect(storedRecoveryOf(await setBoardTheme(board.id, null))).toEqual({ status: 'valid', recovery })
  })

  it('survives the metadata-only copies made of the active board, and is lost by a plain spread', async () => {
    const { board, recovery } = await boardInFullScreen('Copies')
    const read = (await getBoard(board.id))!
    const renamed = withRecoveryOf({ ...read, name: 'New name' }, read)
    expect(storedRecoveryOf(renamed)).toEqual({ status: 'valid', recovery })
    // The hazard the helper exists for: a plain copy reads as never migrated.
    expect(storedRecoveryOf({ ...read, name: 'New name' })).toEqual({ status: 'absent' })
  })
})

// The board queue as boardState.updateDocument uses it: one closure per
// captured state, writing document, camera and recovery in one record put
// and acknowledging only after it has committed.
describe('captured states in the board save queue', () => {
  type Capture = { document: TLStoreSnapshot; recovery: LocalPresentationRecovery }
  const enqueueCapture = (queue: SaveQueue, boardId: string, capture: Capture, committed: string[], label: string) => {
    queue.enqueue(`document:${boardId}`, async () => {
      await saveBoardDocument(boardId, capture.document, { x: 0, y: 0, z: 1 }, capture.recovery)
      committed.push(label)
    })
  }
  const deepFreeze = <T,>(value: T): T => {
    if (value && typeof value === 'object') { Object.values(value).forEach(deepFreeze); Object.freeze(value) }
    return value
  }
  /** Two different coherent states of one board: A in full screen with its facts, B ordinary with none. */
  async function twoCaptures() {
    const { board, document, recovery } = await boardInFullScreen('Queue')
    const A: Capture = deepFreeze({ document, recovery })
    const B: Capture = deepFreeze({ document: JSON.parse(JSON.stringify(board.document)) as TLStoreSnapshot, recovery: { version: 1, facts: {} } })
    return { board, A, B }
  }
  const refuseBoardPuts = () => vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(() => { throw new DOMException('Refused', 'QuotaExceededError') })

  it('writes a frozen capture unchanged: nothing in the write path alters it', async () => {
    const { board, A } = await twoCaptures()
    const queue = new SaveQueue(() => {})
    const committed: string[] = []
    enqueueCapture(queue, board.id, A, committed, 'A')
    await queue.flush()
    const record = await rawRecord(board.id)
    expect(record?.document).toEqual(A.document)
    expect(record?.local?.presentationRecovery).toEqual(A.recovery)
  })

  it('coalesces: a newer capture replaces a waiting one whole, and the older one is never acknowledged', async () => {
    const { board, A, B } = await twoCaptures()
    const queue = new SaveQueue(() => {})
    const committed: string[] = []
    let release!: () => void
    queue.enqueue('other', () => new Promise<void>((resolve) => { release = resolve }))
    enqueueCapture(queue, board.id, A, committed, 'A')
    enqueueCapture(queue, board.id, B, committed, 'B')
    release()
    await queue.flush()
    expect(committed).toEqual(['B'])
    const record = await rawRecord(board.id)
    expect(record?.document).toEqual(B.document)
    expect(record?.local?.presentationRecovery).toEqual(B.recovery)
  })

  it('in flight: the older capture lands as a whole pair, then the newer one; each acknowledged after its own commit', async () => {
    const { board, A, B } = await twoCaptures()
    const queue = new SaveQueue(() => {})
    const committed: string[] = []
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    const seenAfterA: unknown[] = []
    queue.enqueue(`document:${board.id}`, async () => {
      await gate
      await saveBoardDocument(board.id, A.document, { x: 0, y: 0, z: 1 }, A.recovery)
      committed.push('A')
      const record = await rawRecord(board.id)
      seenAfterA.push(record?.document, record?.local?.presentationRecovery)
    })
    await Promise.resolve()
    enqueueCapture(queue, board.id, B, committed, 'B')
    release()
    await queue.flush()
    expect(committed).toEqual(['A', 'B'])
    expect(seenAfterA).toEqual([A.document, A.recovery])
    const record = await rawRecord(board.id)
    expect(record?.document).toEqual(B.document)
    expect(record?.local?.presentationRecovery).toEqual(B.recovery)
  })

  it('a failed capture is retried as captured; a newer capture supersedes a failed one; none is acknowledged before committing', async () => {
    const { board, A, B } = await twoCaptures()
    const before = await rawRecord(board.id)
    const queue = new SaveQueue(() => {})
    const committed: string[] = []
    let refused = refuseBoardPuts()
    enqueueCapture(queue, board.id, B, committed, 'B')
    await expect(queue.flush()).rejects.toThrow()
    expect(committed).toEqual([])
    expect(await rawRecord(board.id)).toEqual(before)
    refused.mockRestore()
    // Retried with nothing newer: the same capture.
    await queue.flush()
    expect(committed).toEqual(['B'])
    let record = await rawRecord(board.id)
    expect(record?.document).toEqual(B.document)
    expect(record?.local?.presentationRecovery).toEqual(B.recovery)

    // Fails, then is superseded before any retry.
    refused = refuseBoardPuts()
    enqueueCapture(queue, board.id, B, committed, 'B-failed')
    await expect(queue.flush()).rejects.toThrow()
    refused.mockRestore()
    enqueueCapture(queue, board.id, A, committed, 'A')
    await queue.flush()
    expect(committed).toEqual(['B', 'A'])
    record = await rawRecord(board.id)
    expect(record?.document).toEqual(A.document)
    expect(record?.local?.presentationRecovery).toEqual(A.recovery)
  })

  it('a rename or theme change while a capture waits keeps the capture whole, and a save after either keeps their fields', async () => {
    const { board, A, B } = await twoCaptures()
    const queue = new SaveQueue(() => {})
    const committed: string[] = []
    let release!: () => void
    queue.enqueue('other', () => new Promise<void>((resolve) => { release = resolve }))
    enqueueCapture(queue, board.id, B, committed, 'B')
    queue.enqueue(`name:${board.id}`, async () => { await renameBoard(board.id, 'Renamed while waiting') })
    queue.enqueue(`theme:${board.id}`, async () => { await setBoardTheme(board.id, 'my-states-default') })
    release()
    await queue.flush()
    let record = await rawRecord(board.id)
    expect(record).toMatchObject({ name: 'Renamed while waiting', themeId: 'my-states-default' })
    expect(record?.document).toEqual(B.document)
    expect(record?.local?.presentationRecovery).toEqual(B.recovery)
    enqueueCapture(queue, board.id, A, committed, 'A')
    await queue.flush()
    record = await rawRecord(board.id)
    expect(record).toMatchObject({ name: 'Renamed while waiting', themeId: 'my-states-default' })
    expect(record?.document).toEqual(A.document)
    expect(record?.local?.presentationRecovery).toEqual(A.recovery)
  })
})
