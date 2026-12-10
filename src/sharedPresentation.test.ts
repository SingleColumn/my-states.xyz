import './test/setup'
import { openDB } from 'idb'
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import type { TLStoreSnapshot } from 'tldraw'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { validateTrialArchive } from '../api/_lib/shareArchive'
import { exportBoardArchive, importBoardArchive, importSharedBoardArchive } from './boardArchive'
import type { PanelShape } from './panelShapeSchema'
import type { LocalPresentationRecovery } from './presentationRecovery'
import { createBoard, getBoard, getSharedBoardId, saveBoardDocument, storedRecoveryOf } from './storage'

// Stage 1, Step 6B: a board shared as composed carries how it was presented
// (manifest `presentation`); the board it becomes carries that presentation
// as its own local recovery, under its own panel ids, from the moment it is
// created.

afterEach(() => vi.restoreAllMocks())

const shapesOf = (document: TLStoreSnapshot) => Object.values(document.store).filter((record) => (record as PanelShape).type === 'music-panel') as PanelShape[]
const rectOf = (shape: PanelShape) => ({ x: shape.x, y: shape.y, w: shape.props.w, h: shape.props.h, rotation: shape.rotation })
const big = { x: -737, y: -397, w: 1493, h: 897, rotation: 0 }
const camera = { x: 10, y: 20, z: 1 }
const framing = { region: { x: -700, y: -380, w: 1400, h: 800 } }

async function rawRecord(boardId: string) {
  const db = await openDB('my-states')
  const record = await db.get('boards', boardId)
  db.close()
  return record as any
}

/** A board whose Music panel is in full screen over focus view, the hand-set rectangle beneath focus remembered. */
async function composedBoard(name = 'Composed') {
  const board = await createBoard(name)
  const document = JSON.parse(JSON.stringify(board.document)) as TLStoreSnapshot
  const music = shapesOf(document).find((shape) => shape.props.panel.type === 'spotify')!
  const M = { ...rectOf(music), h: 800 }
  const F = { ...M, w: 520 }
  document.store[music.id] = { ...music, x: big.x, y: big.y, props: { ...music.props, w: big.w, h: big.h, focusView: true } } as PanelShape
  const recovery: LocalPresentationRecovery = {
    version: 1,
    facts: { fullScreen: { panelId: music.props.panelId, restore: F }, focus: { [music.props.panelId]: { restore: M } }, searchCollapse: { [music.props.panelId]: { restoreHeight: 720 } } },
    provenance: { [music.props.panelId]: { focusRestore: true } },
  }
  await saveBoardDocument(board.id, document, camera, recovery)
  return { board, music: music.props.panelId, recovery, M, F }
}

const entriesOf = async (blob: Blob) => unzipSync(new Uint8Array(await blob.arrayBuffer()))
const manifestOf = (entries: Record<string, Uint8Array>) => JSON.parse(strFromU8(entries['manifest.json']))
const asFile = (bytes: Uint8Array) => new File([bytes as BlobPart], 'shared.board.zip', { type: 'application/zip' })
const rezip = (entries: Record<string, Uint8Array>, change: (manifest: any) => void) => {
  const manifest = manifestOf(entries)
  change(manifest)
  return zipSync({ ...entries, 'manifest.json': strToU8(JSON.stringify(manifest)) })
}
const shareId = (n: number) => String(n).padStart(48, 'a').replace(/[^a-f0-9]/g, 'a')

describe('a board shared as composed', () => {
  it('carries its panels as they are and its presentation under the archive\'s own panel ids, at format version 3, with nothing local', async () => {
    const { board, music, recovery } = await composedBoard()
    const framingFor = vi.fn(() => framing)
    const onIncomplete = vi.fn()
    const entries = await entriesOf(await exportBoardArchive(board.id, { curatedBaseUrl: null, presentation: 'composition', framing: framingFor, onIncomplete }))
    const manifest = manifestOf(entries)
    expect(manifest.formatVersion).toBe(3)
    expect(Object.keys(entries).sort()).toEqual(['manifest.json', ...Object.keys(entries).filter((p) => p !== 'manifest.json')].sort())
    // The sender's full-screen rectangle travels as the panel's current size (Alternative A).
    expect(manifest.canvas.panels.find((p: any) => p.panelId === music)).toMatchObject({ x: big.x, y: big.y, w: big.w, h: big.h })
    expect(manifest.panels.find((p: any) => p.id === music).focusView).toBe(true)
    expect(manifest.presentation).toEqual({ version: 1, facts: recovery.facts, sizing: recovery.provenance, framing })
    // The framing is worked out from the camera saved with this document.
    expect(framingFor).toHaveBeenCalledWith(camera)
    expect(onIncomplete).not.toHaveBeenCalled()
    const text = strFromU8(entries['manifest.json'])
    for (const word of ['"local"', 'presentationRecovery', 'unreadable', 'provenance']) expect(text).not.toContain(word)
    // The share server's own preflight accepts it unchanged.
    expect(() => validateTrialArchive(zipSync(entries))).not.toThrow()
  })

  it('leaves export and duplication as they were: as saved, or ordinary, never with a presentation', async () => {
    const { board } = await composedBoard()
    expect(manifestOf(await entriesOf(await exportBoardArchive(board.id, { curatedBaseUrl: null }))).presentation).toBeUndefined()
    expect(manifestOf(await entriesOf(await exportBoardArchive(board.id, { curatedBaseUrl: null, presentation: 'ordinary' }))).presentation).toBeUndefined()
  })

  it('becomes a board whose recovery is the presentation under the new ids, in the same record, with the framed camera', async () => {
    const { board, music, recovery } = await composedBoard()
    const archive = asFile(zipSync(await entriesOf(await exportBoardArchive(board.id, { curatedBaseUrl: null, presentation: 'composition', framing: () => framing }))))
    const cameraFor = vi.fn(() => ({ x: 1, y: 2, z: 0.5 }))
    const imported = await importSharedBoardArchive(archive, shareId(1), { initialCamera: cameraFor })
    expect(imported.presentation).toBe('complete')
    expect(cameraFor).toHaveBeenCalledWith(framing)
    const record = await rawRecord(imported.board.id)
    const newMusic = shapesOf(record.document).find((shape) => shape.props.panel.type === 'spotify')!.props.panelId
    expect(newMusic).not.toBe(music)
    // Its Music arrives protected as composed (Policy B): both rectangles remembered beneath -- the one focus
    // view gives back arrived set by hand, and is protected as well (section R.2). It is full screen, so its
    // current rectangle, which fills this window, is not protected (R.7).
    const remapped = { ...JSON.parse(JSON.stringify(recovery).split(music).join(newMusic)), composition: { [newMusic]: { fullScreenRestore: true, focusRestore: true } } }
    expect(record.local).toEqual({ presentationRecovery: remapped })
    expect(record.camera).toEqual({ x: 1, y: 2, z: 0.5 })
    expect(storedRecoveryOf((await getBoard(imported.board.id))!)).toEqual({ status: 'valid', recovery: remapped })
    // Received twice (another share): another board, its own ids, its own remapped recovery.
    const again = await importSharedBoardArchive(archive, shareId(2))
    const second = await rawRecord(again.board.id)
    const secondMusic = shapesOf(second.document).find((shape) => shape.props.panel.type === 'spotify')!.props.panelId
    expect(secondMusic).not.toBe(newMusic)
    expect(second.local.presentationRecovery.facts.fullScreen.panelId).toBe(secondMusic)
    // Without a way to work out a camera here, the sender's camera stays.
    expect(second.camera).toEqual(camera)
  })

  it('a refused import leaves no board, no share mapping and no recovery behind', async () => {
    const { board } = await composedBoard()
    const archive = asFile(zipSync(await entriesOf(await exportBoardArchive(board.id, { curatedBaseUrl: null, presentation: 'composition' }))))
    const db = await openDB('my-states')
    const before = (await db.getAllKeys('boards')).length
    db.close()
    vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(() => { throw new DOMException('Refused', 'QuotaExceededError') })
    await expect(importSharedBoardArchive(archive, shareId(3))).rejects.toThrow()
    vi.restoreAllMocks()
    expect(await getSharedBoardId(shareId(3))).toBeNull()
    const after = await openDB('my-states')
    expect((await after.getAllKeys('boards')).length).toBe(before)
    after.close()
  })
})

describe('a received presentation that cannot all be used', () => {
  async function sharedEntries() {
    const { board, music } = await composedBoard()
    const entries = await entriesOf(await exportBoardArchive(board.id, { curatedBaseUrl: null, presentation: 'composition', framing: () => framing }))
    return { entries, music }
  }

  it('an unreadable or newer presentation: the board is imported as it looks, with nothing to undo, and the person is told', async () => {
    const { entries } = await sharedEntries()
    for (const value of ['nonsense', { version: 2, facts: {} }, { version: 1, facts: { fullScreen: 'x' } }]) {
      const imported = await importBoardArchive(asFile(rezip(entries, (m) => { m.presentation = value })))
      expect(imported.presentation).toBe('partial')
      expect((await rawRecord(imported.board.id)).local).toEqual({ presentationRecovery: { version: 1, facts: {} } })
    }
  })

  it('an unreadable framing keeps every fact and the sender\'s camera', async () => {
    const { entries } = await sharedEntries()
    const cameraFor = vi.fn(() => ({ x: 0, y: 0, z: 2 }))
    const imported = await importBoardArchive(asFile(rezip(entries, (m) => { m.presentation.framing = { region: { x: 0, y: 0, w: -1, h: 1 } } })), undefined, undefined, { initialCamera: cameraFor })
    expect(imported.presentation).toBe('partial')
    expect(cameraFor).not.toHaveBeenCalled()
    const record = await rawRecord(imported.board.id)
    expect(record.camera).toEqual(camera)
    expect(Object.keys(record.local.presentationRecovery.facts).sort()).toEqual(['focus', 'fullScreen', 'searchCollapse'])
  })

  it('facts that do not fit their panel are dropped for that panel only; other panels keep theirs', async () => {
    const { entries } = await sharedEntries()
    const manifest = manifestOf(entries)
    const notes = manifest.panels.find((p: any) => p.type === 'notes').id
    // A focus entry for a Writing panel (whose focus view never resizes) does not fit.
    const imported = await importBoardArchive(asFile(rezip(entries, (m) => { m.presentation.facts.focus[notes] = { restore: { x: 0, y: 0, w: 460, h: 720, rotation: 0 } } })))
    expect(imported.presentation).toBe('partial')
    const facts = (await rawRecord(imported.board.id)).local.presentationRecovery.facts
    expect(Object.keys(facts.focus)).toHaveLength(1)
    expect(facts.fullScreen).toBeTruthy()
  })

  it('facts for a panel left out of the import (a second Music panel) are dropped, never given to the one kept', async () => {
    const { entries, music } = await sharedEntries()
    const imported = await importBoardArchive(asFile(rezip(entries, (m) => {
      const original = m.panels.find((p: any) => p.id === music)
      m.panels.push({ ...original, id: 'second-music' })
      m.canvas.panels.push({ ...m.canvas.panels.find((p: any) => p.panelId === music), panelId: 'second-music' })
      // The kept Music panel's facts are removed; only the dropped panel has any.
      m.presentation.facts = { searchCollapse: { 'second-music': { restoreHeight: 720 } } }
      m.presentation.sizing = { 'second-music': { focusRestore: true } }
    })))
    expect(imported.presentation).toBe('partial')
    const kept = await rawRecord(imported.board.id)
    const keptMusic = shapesOf(kept.document).find((shape) => shape.props.panel.type === 'spotify')!
    expect(kept.local.presentationRecovery).toEqual({ version: 1, facts: {}, composition: { [keptMusic.props.panelId]: { current: rectOf(keptMusic) } } })
  })

  it('an archive without a presentation imports exactly as before', async () => {
    const { entries } = await sharedEntries()
    const imported = await importBoardArchive(asFile(rezip(entries, (m) => { delete m.presentation })))
    expect(imported.presentation).toBe('none')
    expect((await rawRecord(imported.board.id)).local).toEqual({ presentationRecovery: { version: 1, facts: {} } })
    expect((await rawRecord(imported.board.id)).camera).toEqual(camera)
  })

  it('an invalid board is still refused, presentation or not', async () => {
    const { entries } = await sharedEntries()
    await expect(importBoardArchive(asFile(rezip(entries, (m) => { m.panels[0].id = '' })))).rejects.toThrow()
  })
})

describe('protected composition stays on this device (Policy B)', () => {
  it('is never in a shared archive, an export or a duplicate', async () => {
    const { board, music, recovery } = await composedBoard('Protected here')
    const record = await rawRecord(board.id)
    const protectedRecovery = { ...recovery, composition: { [music]: { current: { x: 1, y: 2, w: 3, h: 4, rotation: 0 } } } }
    await saveBoardDocument(board.id, record.document, camera, protectedRecovery)
    for (const presentation of ['composition', 'ordinary', undefined] as const) {
      const text = strFromU8((await entriesOf(await exportBoardArchive(board.id, { curatedBaseUrl: null, presentation, framing: () => framing })))['manifest.json'])
      expect(text).not.toContain('composition')
      expect(text).not.toContain('"local"')
    }
    const { duplicateBoard } = await import('./boardArchive')
    const copy = await duplicateBoard(board.id, 'Copy')
    expect((await rawRecord(copy.id)).local).toEqual({ presentationRecovery: { version: 1, facts: {} } })
  })
})
