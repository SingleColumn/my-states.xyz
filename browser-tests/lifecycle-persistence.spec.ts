import { expect, test, type Page } from '@playwright/test'
import { chooseBoardMenuItem, createBoardFromToolbar, describeCanvas, dispatch, openApp, switchBoard, waitForCanvas } from './helpers'

/**
 * Stage 1, Step 5: what a board's temporary presentation leaves behind when
 * the board is saved, closed, switched away from, reloaded or copied.
 *
 * - The restoration facts and which sizes were set by hand are saved in the
 *   board's own stored record, in the same put as its document (D2-D6).
 * - The browser's old full-screen memory is migrated once and then removed,
 *   and is never consulted for a migrated board (D7, D8).
 * - A Music choice still waiting for Spotify is dropped when the panel's
 *   music changes underneath it, undo and redo included (D10).
 * - A duplicate is made from the board's ordinary layout (D11).
 *
 * Saved state is read straight from IndexedDB; the live board through the
 * development-only hooks the other presentation specs use.
 */

const track = { id: 't1', uri: 'spotify:track:4uLU6hMCjMI75M1A2tKUQC', name: 'Both Sides Now', artists: 'Joni Mitchell', album: 'Clouds', url: 'https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC', image: null, durationMs: 180000 }
const settle = (page: Page, ms = 500) => page.waitForTimeout(ms)
/** Longer than the debounced save. */
const saved = (page: Page) => page.waitForTimeout(900)

async function setUp(page: Page) {
  await page.route('**/api/spotify/**', (route) => route.fulfill({ json: { items: [] } }))
  await openApp(page)
  const { panels, board } = await describeCanvas(page)
  const of = (type: string) => panels.find((p) => p.type === type)!.panelId
  return { notes: of('notes'), music: of('spotify'), images: of('slideshow'), boardId: board!.id, boardName: board!.name }
}

type Live = { rect: number[]; focusView: boolean; facts: unknown; active: string | null }
const live = (page: Page, panelId: string): Promise<Live> => page.evaluate((id) => {
  const e = (window as any).__spike.editor
  const s = e.getCurrentPageShapes().find((x: any) => x.props.panelId === id)
  const r = window.__presentation!.restoration.readHere()
  return { rect: [s.x, s.y, s.props.w, s.props.h], focusView: s.props.focusView, facts: r.status === 'valid' ? r.state : r, active: window.__presentation!.restoration.activeFullScreenHere() }
}, panelId)

type Stored = { rect: number[] | null; focusView: boolean | null; local: any; hasLocal: boolean }
/** One panel as the board's stored record has it, and the record's local recovery. */
const stored = (page: Page, boardId: string, panelId: string) => page.evaluate(({ boardId, panelId }) => new Promise<Stored>((resolve, reject) => {
  const open = indexedDB.open('my-states')
  open.onerror = () => reject(open.error)
  open.onsuccess = () => {
    const get = open.result.transaction('boards').objectStore('boards').get(boardId)
    get.onsuccess = () => {
      const record = get.result
      open.result.close()
      const shape: any = Object.values(record?.document?.store ?? {}).find((r: any) => r.typeName === 'shape' && r.props?.panelId === panelId)
      resolve({ rect: shape ? [shape.x, shape.y, shape.props.w, shape.props.h] : null, focusView: shape ? shape.props.focusView : null, local: record?.local, hasLocal: !!record && 'local' in record })
    }
  }
}), { boardId, panelId })

/** Rewrites the stored record in place (the app is not told). */
const rewriteRecord = (page: Page, boardId: string, change: string) => page.evaluate(({ boardId, change }) => new Promise<void>((resolve, reject) => {
  const open = indexedDB.open('my-states')
  open.onsuccess = () => {
    const tx = open.result.transaction('boards', 'readwrite')
    const store = tx.objectStore('boards')
    const get = store.get(boardId)
    get.onsuccess = () => { const record = get.result; (0, eval)(change)(record); store.put(record) }
    tx.oncomplete = () => { open.result.close(); resolve() }
    tx.onerror = () => reject(tx.error)
  }
}), { boardId, change })

const command = (page: Page, name: string, ...args: unknown[]) => page.evaluate(({ name, args }) => JSON.parse(JSON.stringify((window.__presentation!.commands()! as any)[name](...args) ?? null)), { name, args })
const undo = (page: Page) => page.evaluate(() => { (window as any).__spike.editor.undo() })
const legacy = (page: Page, boardId: string) => page.evaluate((b) => localStorage.getItem(`mic:full-screen:${b}`), boardId)
const reload = async (page: Page) => { await page.reload(); await waitForCanvas(page); await settle(page, 1200) }
const zoomTo = (page: Page, z: number) => page.evaluate((zoom) => { const e = (window as any).__spike.editor; e.setCamera({ ...e.getCamera(), z: zoom }) }, z)

test.describe('the facts are saved with the document, in one record', () => {
  test('entering and leaving full screen and focus view each save the document and the facts together', async ({ page }) => {
    const ids = await setUp(page)
    const R = await live(page, ids.music)
    await command(page, 'togglePanelFocusView', ids.music); await settle(page)
    await command(page, 'togglePanelFullScreen', ids.music); await settle(page); await saved(page)
    const L = await live(page, ids.music)
    let S = await stored(page, ids.boardId, ids.music)
    expect(S.rect).toEqual(L.rect)
    expect(S.focusView).toBe(true)
    expect(S.local.presentationRecovery.facts).toEqual(L.facts)
    expect(Object.keys((L.facts as any) ?? {})).toEqual(expect.arrayContaining(['fullScreen', 'focus']))
    await command(page, 'togglePanelFullScreen', ids.music); await settle(page)
    await command(page, 'togglePanelFocusView', ids.music); await settle(page); await saved(page)
    S = await stored(page, ids.boardId, ids.music)
    expect(S.rect).toEqual(R.rect)
    expect(S.local.presentationRecovery.facts).toEqual({})
  })

  test('a save the browser refuses leaves the previous document and facts together; the next save writes both', async ({ page }) => {
    const ids = await setUp(page)
    const R = await live(page, ids.notes)
    await saved(page)
    await page.evaluate(() => {
      const w = window as any
      w.__put = IDBObjectStore.prototype.put
      IDBObjectStore.prototype.put = function (this: IDBObjectStore, ...args: any[]) {
        if (this.name === 'boards') throw new DOMException('Refused for the test', 'QuotaExceededError')
        return w.__put.apply(this, args)
      } as any
    })
    await command(page, 'togglePanelFullScreen', ids.notes); await settle(page); await saved(page)
    let S = await stored(page, ids.boardId, ids.notes)
    expect(S.rect).toEqual(R.rect)
    expect(S.local.presentationRecovery.facts).toEqual({})
    await page.evaluate(() => { IDBObjectStore.prototype.put = (window as any).__put })
    // Any later change saves the board as it now is: document and facts together.
    await dispatch(page, { kind: 'panel.move', panelId: ids.images, x: (await live(page, ids.images)).rect[0] - 40, y: (await live(page, ids.images)).rect[1] })
    await saved(page)
    const L = await live(page, ids.notes)
    S = await stored(page, ids.boardId, ids.notes)
    expect(S.rect).toEqual(L.rect)
    expect(S.local.presentationRecovery.facts).toEqual(L.facts)
    expect((L.facts as any).fullScreen.panelId).toBe(ids.notes)
  })

  test('renaming the board keeps the saved facts', async ({ page }) => {
    const ids = await setUp(page)
    await command(page, 'togglePanelFullScreen', ids.notes); await settle(page); await saved(page)
    const before = (await stored(page, ids.boardId, ids.notes)).local
    page.once('dialog', (dialog) => void dialog.accept('Renamed board'))
    await chooseBoardMenuItem(page, 'Rename board')
    await expect.poll(async () => (await describeCanvas(page)).board?.name).toBe('Renamed board')
    await settle(page)
    expect((await stored(page, ids.boardId, ids.notes)).local).toEqual(before)
  })
})

test.describe('switching boards and reloading', () => {
  test('full screen over focus view, switched away from at once and back, then reloaded: the whole chain gives back R', async ({ page }) => {
    const ids = await setUp(page)
    const R = await live(page, ids.music)
    await command(page, 'togglePanelFocusView', ids.music); await settle(page)
    await command(page, 'togglePanelFullScreen', ids.music)
    // No wait: the board is captured as it leaves.
    await createBoardFromToolbar(page, 'Board B'); await settle(page)
    await switchBoard(page, ids.boardName); await settle(page, 1200)
    const A = await live(page, ids.music)
    expect(A.active).toBe(ids.music)
    expect(A.focusView).toBe(true)
    await reload(page)
    expect(await live(page, ids.music)).toMatchObject({ active: ids.music, focusView: true, facts: A.facts })
    await command(page, 'togglePanelFullScreen', ids.music); await settle(page)
    await command(page, 'togglePanelFocusView', ids.music); await settle(page)
    expect(await live(page, ids.music)).toMatchObject({ rect: R.rect, focusView: false, facts: {}, active: null })
  })

  test('a height set by hand stays the person\'s after A to B to A and after a reload (not refitted)', async ({ page }) => {
    const ids = await setUp(page)
    await dispatch(page, { kind: 'panel.update', panelId: ids.music, config: { track } }); await settle(page, 1200)
    await command(page, 'hideSearch', ids.music); await settle(page)
    const fitted = (await live(page, ids.music)).rect[3]
    await dispatch(page, { kind: 'panel.resize', panelId: ids.music, w: 460, h: fitted + 60 }); await settle(page)
    const M = (await live(page, ids.music)).rect[3]
    expect(M).toBe(fitted + 60)
    await createBoardFromToolbar(page, 'Board B'); await settle(page)
    await switchBoard(page, ids.boardName); await settle(page, 1200)
    await zoomTo(page, 0.7); await settle(page, 800)
    expect((await live(page, ids.music)).rect[3]).toBe(M)
    await zoomTo(page, 1); await settle(page, 800)
    await reload(page)
    await zoomTo(page, 0.7); await settle(page, 800)
    expect((await live(page, ids.music)).rect[3]).toBe(M)
  })

  test('a rectangle set by hand under focus view is given back, and kept, after a reload', async ({ page }) => {
    const ids = await setUp(page)
    await dispatch(page, { kind: 'panel.update', panelId: ids.music, config: { track } }); await settle(page, 1200)
    await command(page, 'hideSearch', ids.music); await settle(page)
    const fitted = (await live(page, ids.music)).rect[3]
    await dispatch(page, { kind: 'panel.resize', panelId: ids.music, w: 460, h: fitted + 60 }); await settle(page)
    const M = await live(page, ids.music)
    await command(page, 'togglePanelFocusView', ids.music); await settle(page); await saved(page)
    await reload(page)
    await command(page, 'togglePanelFocusView', ids.music); await settle(page)
    expect((await live(page, ids.music)).rect).toEqual(M.rect)
    await zoomTo(page, 0.7); await settle(page, 800)
    expect((await live(page, ids.music)).rect[3]).toBe(M.rect[3])
  })
})

test.describe('the browser\'s old full-screen memory', () => {
  /** Makes the board look as it would have before Step 5: no local field, the full screen remembered by the browser. */
  async function unmigratedInFullScreen(page: Page) {
    const ids = await setUp(page)
    const R = await live(page, ids.notes)
    await command(page, 'togglePanelFullScreen', ids.notes); await settle(page); await saved(page)
    const restore = (await live(page, ids.notes) as any).facts.fullScreen.restore
    await page.evaluate(({ boardId, panelId, restore }) => localStorage.setItem(`mic:full-screen:${boardId}`, JSON.stringify({ panelId, restore: { panelId, ...restore } })), { boardId: ids.boardId, panelId: ids.notes, restore })
    await rewriteRecord(page, ids.boardId, '(record) => { delete record.local }')
    expect((await stored(page, ids.boardId, ids.notes)).hasLocal).toBe(false)
    return { ids, R }
  }

  test('is migrated into the board record on opening, and removed once that save has committed', async ({ page }) => {
    const { ids, R } = await unmigratedInFullScreen(page)
    await reload(page)
    expect((await live(page, ids.notes)).active).toBe(ids.notes)
    await saved(page)
    const S = await stored(page, ids.boardId, ids.notes)
    expect(S.local.presentationRecovery.facts.fullScreen.panelId).toBe(ids.notes)
    expect(await legacy(page, ids.boardId)).toBeNull()
    await reload(page)
    expect((await live(page, ids.notes)).active).toBe(ids.notes)
    await command(page, 'togglePanelFullScreen', ids.notes); await settle(page)
    expect((await live(page, ids.notes)).rect).toEqual(R.rect)
  })

  test('is not removed while the migration save is refused', async ({ page }) => {
    const { ids } = await unmigratedInFullScreen(page)
    await page.addInitScript(() => {
      const put = IDBObjectStore.prototype.put
      IDBObjectStore.prototype.put = function (this: IDBObjectStore, ...args: any[]) {
        if (this.name === 'boards') throw new DOMException('Refused for the test', 'QuotaExceededError')
        return (put as any).apply(this, args)
      } as any
    })
    await reload(page)
    expect((await live(page, ids.notes)).active).toBe(ids.notes)
    await saved(page)
    expect(await legacy(page, ids.boardId)).not.toBeNull()
    expect((await stored(page, ids.boardId, ids.notes)).hasLocal).toBe(false)
  })

  test('is ignored for a board that has been migrated, even when stale memory is still there', async ({ page }) => {
    const ids = await setUp(page)
    const R = await live(page, ids.notes)
    await saved(page)
    expect((await stored(page, ids.boardId, ids.notes)).local.presentationRecovery).toEqual({ version: 1, facts: {} })
    await page.evaluate(({ boardId, panelId, R }) => localStorage.setItem(`mic:full-screen:${boardId}`, JSON.stringify({ panelId, restore: { panelId, x: R[0] + 300, y: R[1], w: R[2], h: R[3] } })), { boardId: ids.boardId, panelId: ids.notes, R: R.rect })
    await reload(page)
    expect(await live(page, ids.notes)).toMatchObject({ rect: R.rect, facts: {}, active: null })
  })
})

test('a Music choice still waiting for Spotify is dropped when undo changes the panel\'s music', async ({ page }) => {
  const ids = await setUp(page)
  let release!: () => void
  let requested!: () => void
  const asked = new Promise<void>((resolve) => { requested = resolve })
  await page.route('**/api/spotify/playlists*', async (route) => {
    requested()
    await new Promise<void>((resolve) => { release = resolve })
    await route.fulfill({ json: { items: [{ id: 'abc123', name: 'Late', uri: 'spotify:playlist:abc123', url: 'https://open.spotify.com/playlist/abc123', image: null, owner: 'Someone', trackCount: 4 }] } })
  })
  const musicOf = () => page.evaluate((id) => {
    const s = (window as any).__spike.editor.getCurrentPageShapes().find((x: any) => x.props.panelId === id)
    return { playlist: s.props.panel.config.playlist?.id ?? null, track: s.props.panel.config.track?.uri ?? null }
  }, ids.music)
  await dispatch(page, { kind: 'panel.update', panelId: ids.music, config: { track } }); await settle(page, 1200)
  expect((await musicOf()).track).toBe(track.uri)
  await page.evaluate((panelId) => { (window as any).__pending = window.myStates!.dispatch({ kind: 'spotify.loadPlaylistUrl', panelId, url: 'https://open.spotify.com/playlist/abc123' }) }, ids.music)
  await asked
  await undo(page); await settle(page)
  const afterUndo = await musicOf()
  expect(afterUndo.track).not.toBe(track.uri)
  release()
  await page.evaluate(() => (window as any).__pending)
  await settle(page)
  expect(await musicOf()).toEqual(afterUndo)
})

test('a duplicate is made from the ordinary layout: no panel arrives in full screen or focus view', async ({ page }) => {
  const ids = await setUp(page)
  const R = await live(page, ids.music)
  await command(page, 'togglePanelFocusView', ids.music); await settle(page)
  await command(page, 'togglePanelFullScreen', ids.music); await settle(page)
  await chooseBoardMenuItem(page, 'Duplicate board')
  await expect.poll(async () => (await describeCanvas(page)).board?.id).not.toBe(ids.boardId)
  await waitForCanvas(page); await settle(page, 1200)
  const copy = (await describeCanvas(page)).panels.find((p) => p.type === 'spotify')!
  const C = await live(page, copy.panelId)
  expect(C).toMatchObject({ focusView: false, facts: {}, active: null })
  expect(C.rect.slice(2)).toEqual(R.rect.slice(2))
})

test('a Music choice still waiting for Spotify lands when undo changes something else', async ({ page }) => {
  const ids = await setUp(page)
  let release!: () => void
  let requested!: () => void
  const asked = new Promise<void>((resolve) => { requested = resolve })
  await page.route('**/api/spotify/playlists*', async (route) => {
    requested()
    await new Promise<void>((resolve) => { release = resolve })
    await route.fulfill({ json: { items: [{ id: 'abc123', name: 'Late', uri: 'spotify:playlist:abc123', url: 'https://open.spotify.com/playlist/abc123', image: null, owner: 'Someone', trackCount: 4 }] } })
  })
  const images = await live(page, ids.images)
  await dispatch(page, { kind: 'panel.move', panelId: ids.images, x: images.rect[0] - 40, y: images.rect[1] }); await settle(page)
  await page.evaluate((panelId) => { (window as any).__pending = window.myStates!.dispatch({ kind: 'spotify.loadPlaylistUrl', panelId, url: 'https://open.spotify.com/playlist/abc123' }) }, ids.music)
  await asked
  // Undo the move: geometry on another panel, not the Music panel's music.
  await undo(page); await settle(page)
  expect((await live(page, ids.images)).rect).toEqual(images.rect)
  release()
  await page.evaluate(() => (window as any).__pending)
  await settle(page)
  const playlist = await page.evaluate((id) => (window as any).__spike.editor.getCurrentPageShapes().find((x: any) => x.props.panelId === id).props.panel.config.playlist?.id ?? null, ids.music)
  expect(playlist).toBe('abc123')
})
