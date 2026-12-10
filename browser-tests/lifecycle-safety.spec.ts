import { expect, test, type Page } from '@playwright/test'
import { boardPicker, chooseBoardMenuItem, createBoardFromToolbar, describeCanvas, dispatch, openApp, readStorage, switchBoard, waitForCanvas } from './helpers'

/**
 * Stage 1, Step 5B final verification: the boundaries of lifecycle
 * persistence.
 *
 * - A board whose saved presentation was written by a newer version is held
 *   as saved: nothing restored, nothing changed, nothing saved, until the
 *   person resets its layout (canvasSafety.ts compatibility hold).
 * - A change to the presentation facts alone -- the document untouched -- is
 *   saved, its undo and redo too, and capture-first protects it.
 * - A board that fails while being put on the canvas leaves the open board
 *   open and saving to itself, or stops the canvas when that cannot be shown.
 * - Sizes set by hand -- by tldraw's own handle -- are captured with the
 *   board even when it is left at once, and survive reload.
 * - Pending Music choices, the return from Spotify's player, the browser's
 *   old memory when it cannot be removed, and copies of a full-screen board.
 *
 * Saved state is read straight from IndexedDB.
 */

const track = { id: 't1', uri: 'spotify:track:4uLU6hMCjMI75M1A2tKUQC', name: 'Both Sides Now', artists: 'Joni Mitchell', album: 'Clouds', url: 'https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC', image: null, durationMs: 180000 }
const track2 = { ...track, id: 't2', uri: 'spotify:track:2TpxZ7JUBn3uw46aR7qd6V', name: 'River', url: 'https://open.spotify.com/track/2TpxZ7JUBn3uw46aR7qd6V' }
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

type Live = { rect: number[]; focusView: boolean; facts: any; active: string | null }
const live = (page: Page, panelId: string): Promise<Live> => page.evaluate((id) => {
  const e = (window as any).__spike.editor
  const s = e.getCurrentPageShapes().find((x: any) => x.props.panelId === id)
  const r = window.__presentation!.restoration.readHere()
  return { rect: [s.x, s.y, s.props.w, s.props.h], focusView: s.props.focusView, facts: r.status === 'valid' ? r.state : r, active: window.__presentation!.restoration.activeFullScreenHere() }
}, panelId)

/** The whole stored board record. */
const record = (page: Page, boardId: string) => page.evaluate((boardId) => new Promise<any>((resolve, reject) => {
  const open = indexedDB.open('my-states')
  open.onerror = () => reject(open.error)
  open.onsuccess = () => {
    const get = open.result.transaction('boards').objectStore('boards').get(boardId)
    get.onsuccess = () => { open.result.close(); resolve(get.result) }
  }
}), boardId)
const storedRect = (board: any, panelId: string) => {
  const shape: any = Object.values(board.document.store).find((r: any) => r.typeName === 'shape' && r.props?.panelId === panelId)
  return [shape.x, shape.y, shape.props.w, shape.props.h]
}
const activePreference = (page: Page) => page.evaluate(() => new Promise<string | undefined>((resolve) => {
  const open = indexedDB.open('my-states')
  open.onsuccess = () => {
    const get = open.result.transaction('preferences').objectStore('preferences').get('active-board-id')
    get.onsuccess = () => { open.result.close(); resolve(get.result?.value) }
  }
}))

/** Rewrites the stored record in place (the app is not told). */
const rewriteRecord = (page: Page, boardId: string, change: string) => page.evaluate(({ boardId, change }) => new Promise<void>((resolve, reject) => {
  const open = indexedDB.open('my-states')
  open.onsuccess = () => {
    const tx = open.result.transaction('boards', 'readwrite')
    const store = tx.objectStore('boards')
    const get = store.get(boardId)
    get.onsuccess = () => { const value = get.result; (0, eval)(change)(value); store.put(value) }
    tx.oncomplete = () => { open.result.close(); resolve() }
    tx.onerror = () => reject(tx.error)
  }
}), { boardId, change })

const command = (page: Page, name: string, ...args: unknown[]) => page.evaluate(({ name, args }) => JSON.parse(JSON.stringify((window.__presentation!.commands()! as any)[name](...args) ?? null)), { name, args })
const undo = (page: Page) => page.evaluate(() => { (window as any).__spike.editor.undo() })
const redo = (page: Page) => page.evaluate(() => { (window as any).__spike.editor.redo() })
const reload = async (page: Page) => { await page.reload(); await waitForCanvas(page); await settle(page, 1200) }
const zoomTo = (page: Page, z: number) => page.evaluate((zoom) => { const e = (window as any).__spike.editor; e.setCamera({ ...e.getCamera(), z: zoom }) }, z)
const readonly = (page: Page) => page.evaluate(() => (window as any).__spike.editor.getInstanceState().isReadonly as boolean)
const safety = (page: Page) => page.evaluate(() => window.__presentation!.safety())
const refuseBoardSaves = (page: Page) => page.evaluate(() => {
  const w = window as any
  w.__put = IDBObjectStore.prototype.put
  IDBObjectStore.prototype.put = function (this: IDBObjectStore, ...args: any[]) {
    if (this.name === 'boards') throw new DOMException('Refused for the test', 'QuotaExceededError')
    return w.__put.apply(this, args)
  } as any
})
const allowBoardSaves = (page: Page) => page.evaluate(() => { IDBObjectStore.prototype.put = (window as any).__put })
const pickBoard = async (page: Page, name: string) => {
  await boardPicker(page).click()
  await page.getByRole('listbox', { name: 'Boards' }).getByRole('option', { name, exact: true }).click()
}
const editorMode = (page: Page, mode: 'Editor' | 'Canvas') => page.getByRole('group', { name: 'View' }).getByRole('button', { name: mode }).click()
/** tldraw's own resize: the selection's bottom handle dragged by dy screen pixels. */
async function nativeResize(page: Page, panelId: string, dy: number) {
  await page.evaluate((id) => { const e = (window as any).__spike.editor; e.select(e.getCurrentPageShapes().find((x: any) => x.props.panelId === id).id) }, panelId)
  const handle = page.getByTestId('selection.resize.bottom')
  const box = (await handle.boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2 + dy, { steps: 6 })
  await page.mouse.up()
  await settle(page)
}

// ------------------------------------------------------------------------

test.describe('a board saved by a newer version', () => {
  /** A board in full screen whose stored recovery is then rewritten as a newer version's, with stale old memory planted too. */
  async function heldBoard(page: Page) {
    const ids = await setUp(page)
    const R = await live(page, ids.notes)
    await command(page, 'togglePanelFullScreen', ids.notes); await settle(page); await saved(page)
    await rewriteRecord(page, ids.boardId, '(r) => { r.local = { presentationRecovery: { version: 2, facts: { fromTheFuture: true } } } }')
    await page.evaluate(({ boardId, panelId, R }) => localStorage.setItem(`mic:full-screen:${boardId}`, JSON.stringify({ panelId, restore: { panelId, x: R[0], y: R[1], w: R[2], h: R[3] } })), { boardId: ids.boardId, panelId: ids.notes, R: R.rect })
    const before = await record(page, ids.boardId)
    await reload(page)
    return { ids, R, before }
  }

  test('opens as saved and held: nothing restored, the old memory not used, the person told; nothing changes and nothing is saved', async ({ page }) => {
    const { ids, before } = await heldBoard(page)
    expect(await live(page, ids.notes)).toMatchObject({ rect: storedRect(before, ids.notes), facts: {}, active: null })
    await expect(page.getByText(/saved by a newer version of my-states/).first()).toBeVisible()
    expect(await readonly(page)).toBe(true)
    expect(await safety(page)).toEqual({ status: 'ok' })
    // Commands, the canvas API and undo are refused, with the reason.
    expect(await command(page, 'togglePanelFullScreen', ids.notes)).toMatchObject({ ok: false })
    expect(await command(page, 'hidePanel', ids.images)).toMatchObject({ ok: false })
    const refused = await page.evaluate((id) => window.myStates!.dispatch({ kind: 'panel.move', panelId: id, x: 0, y: 0 }).then(() => 'done', (error: Error) => error.message), ids.images)
    expect(refused).toMatch(/newer version of my-states/)
    // Maintenance: a new window size and zoom change nothing on the canvas or in storage.
    const rect = (await live(page, ids.notes)).rect
    await page.setViewportSize({ width: 1180, height: 760 }); await settle(page, 900)
    await zoomTo(page, 0.7); await settle(page, 900)
    expect((await live(page, ids.notes)).rect).toEqual(rect)
    // Writing carries on, saved on its own.
    await dispatch(page, { kind: 'note.setContent', panelId: ids.notes, content: 'Written while held.' })
    await expect.poll(async () => (await readStorage(page, ids.boardId)).notes.some((note) => note.content.includes('Written while held.'))).toBe(true)
    await saved(page)
    // The stored board -- document, recovery, everything -- exactly as the newer version left it.
    expect(await record(page, ids.boardId)).toEqual(before)
  })

  test('switching away and back is safe: the other board is editable; the held board is still held and unchanged', async ({ page }) => {
    const { ids, before } = await heldBoard(page)
    await createBoardFromToolbar(page, 'Board B'); await settle(page)
    expect(await readonly(page)).toBe(false)
    const b = await describeCanvas(page)
    const bNotes = b.panels.find((p) => p.type === 'notes')!.panelId
    expect(await command(page, 'togglePanelFullScreen', bNotes)).toMatchObject({ ok: true })
    await settle(page); await saved(page)
    expect((await record(page, b.board!.id)).local.presentationRecovery.facts.fullScreen.panelId).toBe(bNotes)
    await switchBoard(page, ids.boardName); await settle(page, 1200)
    expect(await readonly(page)).toBe(true)
    expect(await command(page, 'togglePanelFullScreen', ids.notes)).toMatchObject({ ok: false })
    await saved(page)
    expect(await record(page, ids.boardId)).toEqual(before)
  })

  test('Reset panel layout, once confirmed, is the way to edit it here: the reset board and supported facts are saved together', async ({ page }) => {
    const { ids, before } = await heldBoard(page)
    // Declined: still held, nothing saved.
    page.once('dialog', (dialog) => void dialog.dismiss())
    expect(await command(page, 'resetPanelLayout')).toBeNull()
    await saved(page)
    expect(await readonly(page)).toBe(true)
    expect(await record(page, ids.boardId)).toEqual(before)
    // Confirmed: released and saved at once, as one coherent record.
    let asked = ''
    page.once('dialog', (dialog) => { asked = dialog.message(); void dialog.accept() })
    await command(page, 'resetPanelLayout'); await settle(page); await saved(page)
    expect(asked).toMatch(/newer version of my-states will be replaced/)
    expect(await readonly(page)).toBe(false)
    const after = await record(page, ids.boardId)
    expect(after.local).toEqual({ presentationRecovery: { version: 1, facts: {} } })
    expect(storedRect(after, ids.notes)).toEqual((await live(page, ids.notes)).rect)
    expect(storedRect(after, ids.notes)).not.toEqual(storedRect(before, ids.notes))
    // Editing carries on and is saved.
    expect(await command(page, 'togglePanelFullScreen', ids.notes)).toMatchObject({ ok: true })
    await settle(page); await saved(page)
    expect((await record(page, ids.boardId)).local.presentationRecovery.facts.fullScreen.panelId).toBe(ids.notes)
  })

  test('a reset whose save is refused leaves the stored board as the newer version left it', async ({ page }) => {
    const { ids, before } = await heldBoard(page)
    await refuseBoardSaves(page)
    page.once('dialog', (dialog) => void dialog.accept())
    await command(page, 'resetPanelLayout'); await settle(page); await saved(page)
    expect(await record(page, ids.boardId)).toEqual(before)
    await allowBoardSaves(page)
    await page.reload(); await waitForCanvas(page); await settle(page, 1200)
    expect(await readonly(page)).toBe(true)
    await expect(page.getByText(/saved by a newer version of my-states/).first()).toBeVisible()
  })
})

// ------------------------------------------------------------------------

test.describe('a change to the presentation facts alone', () => {
  async function editorModeWithMusic(page: Page) {
    const ids = await setUp(page)
    await dispatch(page, { kind: 'panel.update', panelId: ids.music, config: { track } }); await settle(page, 1200)
    await editorMode(page, 'Editor'); await settle(page, 800)
    await saved(page)
    return ids
  }

  test('putting the search away in Editor mode is saved with the document untouched; its undo and redo too; reload and switching keep it', async ({ page }) => {
    const ids = await editorModeWithMusic(page)
    const A = await record(page, ids.boardId)
    const r = await live(page, ids.music)
    expect(await command(page, 'hideSearch', ids.music)).toMatchObject({ ok: true, reason: 'published', amendment: 'unavailable' })
    const P = await live(page, ids.music)
    expect(P.rect).toEqual(r.rect)
    expect(P.facts.searchCollapse[ids.music]).toBeTruthy()
    await saved(page)
    let S = await record(page, ids.boardId)
    expect(S.document).toEqual(A.document)
    expect(S.updatedAt).toBeGreaterThan(A.updatedAt)
    expect(S.local.presentationRecovery.facts).toEqual(P.facts)

    await undo(page); await settle(page); await saved(page)
    S = await record(page, ids.boardId)
    expect((await live(page, ids.music)).facts).toEqual({})
    expect(S.document).toEqual(A.document)
    expect(S.local.presentationRecovery.facts).toEqual({})
    await redo(page); await settle(page); await saved(page)
    S = await record(page, ids.boardId)
    expect(S.document).toEqual(A.document)
    expect(S.local.presentationRecovery.facts).toEqual(P.facts)
    // One step each way: no automatic geometry step was added around it.
    expect(await page.evaluate(() => (window as any).__spike.editor.getCanRedo())).toBe(false)
    await undo(page); await settle(page)
    expect((await live(page, ids.music)).facts).toEqual({})
    await redo(page); await settle(page); await saved(page)

    // Back to Canvas mode (unchanged facts) so the reloaded page shows its panels.
    await editorMode(page, 'Canvas'); await settle(page, 800)
    expect((await live(page, ids.music)).facts).toEqual(P.facts)
    await reload(page)
    expect(await live(page, ids.music)).toMatchObject({ rect: r.rect, facts: P.facts })
    await createBoardFromToolbar(page, 'Board B'); await settle(page)
    await switchBoard(page, ids.boardName); await settle(page, 1200)
    expect(await live(page, ids.music)).toMatchObject({ rect: r.rect, facts: P.facts })
  })

  test('a facts-only change not yet saved is what capture-first saves when a later change fails unverifiably; the rejected change is not', async ({ page }) => {
    const ids = await editorModeWithMusic(page)
    const A = await record(page, ids.boardId)
    const notesBefore = (await live(page, ids.notes)).rect
    // P (facts only), then at once -- before its save -- a change whose rollback cannot be confirmed.
    const outcome = await page.evaluate(({ music, notes, y }) => {
      const commands = window.__presentation!.commands()! as any
      const hidden = commands.hideSearch(music)
      const editor = (window as any).__spike.editor
      const remove = editor.sideEffects.registerAfterChangeHandler('instance_page_state', (_previous: any, next: any) => {
        if (next.meta?.myStatesPresentation !== undefined) { remove(); throw new Error('injected failure after the change was recorded') }
      })
      const boardId = window.myStates!.describe().board!.id
      let calls = 0
      const result = window.__presentation!.publish([{ panelId: notes, y: y + 21 }], {}, 'arrange', { currentBoardId: () => (calls++ === 0 ? boardId : null) })
      return { hidden: hidden.reason, result }
    }, { music: ids.music, notes: ids.notes, y: notesBefore[1] })
    expect(outcome.hidden).toBe('published')
    expect(outcome.result).toMatchObject({ status: 'unsafe', reason: 'records-not-restored' })
    expect(await safety(page)).toMatchObject({ status: 'unsafe', persistenceSuspended: true })
    await expect.poll(async () => (await record(page, ids.boardId)).local.presentationRecovery.facts.searchCollapse?.[ids.music] ?? null).not.toBeNull()
    const S = await record(page, ids.boardId)
    expect(S.document).toEqual(A.document)
    expect(storedRect(S, ids.notes)).toEqual(notesBefore)
    expect(Object.keys(S.local.presentationRecovery.facts)).toEqual(['searchCollapse'])
    await saved(page)
    expect(await record(page, ids.boardId)).toEqual(S)
    // Writing still saves.
    await dispatch(page, { kind: 'note.setContent', panelId: ids.notes, content: 'Kept through the pause.' })
    await expect.poll(async () => (await readStorage(page, ids.boardId)).notes.some((note) => note.content.includes('Kept through the pause.'))).toBe(true)
  })
})

// ------------------------------------------------------------------------

test.describe('a board that fails while being opened', () => {
  /** Board A: notes full screen, a note written. Board B: Music in focus view. A open. */
  async function twoBoards(page: Page) {
    const ids = await setUp(page)
    await command(page, 'togglePanelFullScreen', ids.notes); await settle(page)
    await dispatch(page, { kind: 'note.setContent', panelId: ids.notes, content: 'Board A writing.' })
    await saved(page)
    await createBoardFromToolbar(page, 'Board B'); await settle(page)
    const b = await describeCanvas(page)
    const bMusic = b.panels.find((p) => p.type === 'spotify')!.panelId
    await command(page, 'togglePanelFocusView', bMusic); await settle(page); await saved(page)
    await switchBoard(page, ids.boardName); await settle(page, 1200)
    await saved(page)
    return { ids, bId: b.board!.id, bMusic, aFacts: (await live(page, ids.notes)).facts, A: await record(page, ids.boardId), B: await record(page, b.board!.id) }
  }

  test('a board that cannot be read is refused before anything changes: the open board stays open, editable and saving to itself', async ({ page }) => {
    const { ids, bId, aFacts, A } = await twoBoards(page)
    // B's stored document made unreadable (a panel with a width that is not a number).
    await rewriteRecord(page, bId, `(r) => { const shape = Object.values(r.document.store).find((x) => x.typeName === 'shape'); shape.props.w = 'wide' }`)
    const unreadable = await record(page, bId)
    await pickBoard(page, 'Board B')
    await expect(page.locator('.board-toolbar-error')).toBeVisible()
    await settle(page, 800)
    const described = await describeCanvas(page)
    expect(described.board!.id).toBe(ids.boardId)
    expect(described.panels.map((p) => p.panelId).sort()).toEqual([ids.notes, ids.music, ids.images].sort())
    expect(await activePreference(page)).toBe(ids.boardId)
    expect(await live(page, ids.notes)).toMatchObject({ facts: aFacts, active: ids.notes })
    expect(await safety(page)).toEqual({ status: 'ok' })
    expect(await readonly(page)).toBe(false)
    await saved(page)
    // A was saved as it was (opening a board first saves the one being left); B untouched.
    const A1 = await record(page, ids.boardId)
    expect(A1.document).toEqual(A.document)
    expect(A1.local).toEqual(A.local)
    expect(await record(page, bId)).toEqual(unreadable)
    // Editing A saves to A, and only to A.
    await command(page, 'togglePanelFullScreen', ids.notes); await settle(page); await saved(page)
    const A2 = await record(page, ids.boardId)
    expect(A2.local.presentationRecovery.facts).toEqual({})
    expect(storedRect(A2, ids.notes)).toEqual((await live(page, ids.notes)).rect)
    expect(await record(page, bId)).toEqual(unreadable)
  })

  // Failures thrown while the incoming board is being put on the canvas: in
  // the middle of replacing the document (tldraw's own last step of that),
  // while its presentation facts are put back, and while its camera is.
  // tldraw rolls the store back but crashes the editor on any of them.
  const injections = {
    'while its document replaces the open one': `(() => {
      const s = window.__spike.editor.store
      const original = s.ensureStoreIsUsable
      s.ensureStoreIsUsable = function () { s.ensureStoreIsUsable = original; throw new Error('injected load failure') }
    })()`,
    'while its presentation facts are put back': `(() => {
      const e = window.__spike.editor
      const remove = e.sideEffects.registerAfterChangeHandler('instance_page_state', (_p, next) => {
        if (next.meta && next.meta.myStatesPresentation && next.meta.myStatesPresentation.focus) { remove(); throw new Error('injected hydration failure') }
      })
    })()`,
    'while its camera is put back': `(() => {
      const e = window.__spike.editor
      const original = e.setCamera
      e.setCamera = function () { e.setCamera = original; throw new Error('injected camera failure') }
    })()`,
  }

  for (const [where, inject] of Object.entries(injections)) {
    test(`failing ${where}: the canvas stops without saving, the outgoing board stays the active one, and a reload brings it back as saved`, async ({ page }) => {
      const { ids, bId, aFacts, A, B } = await twoBoards(page)
      // The canvas safety state, recorded as it changes (the editor, and the
      // test hooks with it, are gone once tldraw has crashed).
      await page.evaluate(() => {
        const log: unknown[] = []
        ;(window as any).__safetyLog = log
        const safety = window.__presentation!.safety
        setInterval(() => log.push(safety()), 10)
      })
      await page.evaluate((src) => (0, eval)(src), inject)
      await pickBoard(page, 'Board B')
      await expect(page.getByText(/could not be opened/).first()).toBeVisible()
      // tldraw's own error screen: the editor is gone, not merely paused.
      await expect(page.getByRole('heading', { name: 'Something went wrong' })).toBeVisible()
      // The canvas had stopped, with saving suspended, before the editor went.
      expect(await page.evaluate(() => (window as any).__safetyLog.some((s: any) => s.status === 'unsafe' && s.reason === 'board-load-failed' && s.persistenceSuspended))).toBe(true)
      expect(await activePreference(page)).toBe(ids.boardId)
      // A as it was (opening a board first saves the one being left), B untouched,
      // and nothing written to either after the failure.
      const aAfter = await record(page, ids.boardId)
      expect(aAfter.document).toEqual(A.document)
      expect(aAfter.local).toEqual(A.local)
      expect(await record(page, bId)).toEqual(B)
      await page.waitForTimeout(1500)
      expect(await record(page, ids.boardId)).toEqual(aAfter)
      expect(await record(page, bId)).toEqual(B)
      // The reload opens A as it was saved; B opens normally afterwards.
      await reload(page)
      expect(await safety(page)).toEqual({ status: 'ok' })
      expect((await describeCanvas(page)).board!.id).toBe(ids.boardId)
      expect(await live(page, ids.notes)).toMatchObject({ facts: aFacts, active: ids.notes })
      await switchBoard(page, 'Board B'); await settle(page, 1200)
      const bMusic = (await describeCanvas(page)).panels.find((p) => p.type === 'spotify')!.panelId
      expect((await live(page, bMusic)).focusView).toBe(true)
    })
  }
})

// ------------------------------------------------------------------------

test.describe('sizes set by hand, captured at once', () => {
  async function collapsedMusic(page: Page) {
    const ids = await setUp(page)
    await dispatch(page, { kind: 'panel.update', panelId: ids.music, config: { track } }); await settle(page, 1200)
    await command(page, 'hideSearch', ids.music); await settle(page)
    return ids
  }

  test('tldraw\'s own resize handle, the board left at once and reopened, then reloaded: the height stays the person\'s at another zoom', async ({ page }) => {
    const ids = await collapsedMusic(page)
    await nativeResize(page, ids.music, 60)
    const M = (await live(page, ids.music)).rect[3]
    // Left at once: captured by the switch itself, not a debounced save.
    await createBoardFromToolbar(page, 'Board B'); await settle(page)
    await switchBoard(page, ids.boardName); await settle(page, 1200)
    await zoomTo(page, 0.7); await settle(page, 900)
    expect((await live(page, ids.music)).rect[3]).toBe(M)
    await zoomTo(page, 1); await settle(page, 900)
    await reload(page)
    await zoomTo(page, 0.7); await settle(page, 900)
    expect((await live(page, ids.music)).rect[3]).toBe(M)
    // A fitted height, by contrast, is still fitted after the same journey.
    await zoomTo(page, 1); await settle(page, 900)
    await command(page, 'restorePanelDefaultSize', ids.music); await settle(page)
    await command(page, 'hideSearch', ids.music); await settle(page)
    const fitted = (await live(page, ids.music)).rect[3]
    await createBoardFromToolbar(page, 'Board C'); await settle(page)
    await switchBoard(page, ids.boardName); await settle(page, 1200)
    await zoomTo(page, 0.7); await settle(page, 900)
    expect((await live(page, ids.music)).rect[3]).not.toBe(fitted)
  })

  for (const presentation of ['focus view', 'full screen'] as const) {
    test(`a size set by hand under ${presentation}, the board left at once: leaving ${presentation} gives it back, kept at another zoom`, async ({ page }) => {
      const ids = await collapsedMusic(page)
      await nativeResize(page, ids.music, 60)
      const M = await live(page, ids.music)
      await command(page, presentation === 'focus view' ? 'togglePanelFocusView' : 'togglePanelFullScreen', ids.music)
      await createBoardFromToolbar(page, 'Board B'); await settle(page)
      await switchBoard(page, ids.boardName); await settle(page, 1200)
      await command(page, presentation === 'focus view' ? 'togglePanelFocusView' : 'togglePanelFullScreen', ids.music); await settle(page)
      expect((await live(page, ids.music)).rect).toEqual(M.rect)
      await zoomTo(page, 0.7); await settle(page, 900)
      expect((await live(page, ids.music)).rect[3]).toBe(M.rect[3])
    })
  }
})

// ------------------------------------------------------------------------

test.describe('a Music choice still waiting for Spotify', () => {
  async function pendingLink(page: Page) {
    const ids = await setUp(page)
    const gate: { release?: () => void } = {}
    let requested!: () => void
    const asked = new Promise<void>((resolve) => { requested = resolve })
    await page.route('**/api/spotify/playlists*', async (route) => {
      requested()
      await new Promise<void>((resolve) => { gate.release = resolve })
      await route.fulfill({ json: { items: [{ id: 'abc123', name: 'Late', uri: 'spotify:playlist:abc123', url: 'https://open.spotify.com/playlist/abc123', image: null, owner: 'Someone', trackCount: 4 }] } })
    })
    const start = async () => {
      await page.evaluate((panelId) => { (window as any).__pending = window.myStates!.dispatch({ kind: 'spotify.loadPlaylistUrl', panelId, url: 'https://open.spotify.com/playlist/abc123' }) }, ids.music)
      await asked
    }
    const finish = async () => { gate.release!(); await page.evaluate(() => (window as any).__pending); await settle(page) }
    return { ids, start, finish }
  }
  const musicOf = (page: Page, panelId: string) => page.evaluate((id) => {
    const s = (window as any).__spike.editor.getCurrentPageShapes().find((x: any) => x.props.panelId === id)
    return { playlist: s.props.panel.config.playlist?.id ?? null, track: s.props.panel.config.track?.uri ?? null }
  }, panelId)

  test('is dropped when redo brings back other music', async ({ page }) => {
    const { ids, start, finish } = await pendingLink(page)
    await dispatch(page, { kind: 'panel.update', panelId: ids.music, config: { track } }); await settle(page, 1200)
    await undo(page); await settle(page)
    expect((await musicOf(page, ids.music)).track).toBeNull()
    await start()
    await redo(page); await settle(page)
    expect((await musicOf(page, ids.music)).track).toBe(track.uri)
    await finish()
    expect(await musicOf(page, ids.music)).toEqual({ playlist: null, track: track.uri })
  })

  test('is dropped when the music changes and changes back (A to B to A)', async ({ page }) => {
    const { ids, start, finish } = await pendingLink(page)
    await dispatch(page, { kind: 'panel.update', panelId: ids.music, config: { track } }); await settle(page, 1200)
    await start()
    await dispatch(page, { kind: 'panel.update', panelId: ids.music, config: { track: track2 } }); await settle(page)
    await dispatch(page, { kind: 'panel.update', panelId: ids.music, config: { track } }); await settle(page)
    await finish()
    expect(await musicOf(page, ids.music)).toEqual({ playlist: null, track: track.uri })
  })

  test('lands when undo changes only the Music panel\'s size', async ({ page }) => {
    const { ids, start, finish } = await pendingLink(page)
    const before = await live(page, ids.music)
    await dispatch(page, { kind: 'panel.resize', panelId: ids.music, w: before.rect[2] + 40, h: before.rect[3] + 40 }); await settle(page)
    await start()
    await undo(page); await settle(page)
    expect((await live(page, ids.music)).rect).toEqual(before.rect)
    await finish()
    expect((await musicOf(page, ids.music)).playlist).toBe('abc123')
  })

  test('goes nowhere when another board is opened meanwhile', async ({ page }) => {
    const { ids, start, finish } = await pendingLink(page)
    await start()
    await createBoardFromToolbar(page, 'Board B'); await settle(page)
    const bMusic = (await describeCanvas(page)).panels.find((p) => p.type === 'spotify')!.panelId
    await finish()
    expect((await musicOf(page, bMusic)).playlist).not.toBe('abc123')
    await saved(page)
    await switchBoard(page, ids.boardName); await settle(page, 1200)
    expect((await musicOf(page, ids.music)).playlist).not.toBe('abc123')
  })
})

// ------------------------------------------------------------------------

test('a return from Spotify\'s player after the board was left and reopened does not put the search away; a later use and return does', async ({ page }) => {
  // Spotify's iFrame API stood in for by a blank player: the page cannot see
  // into the real one either, only that the window lost focus to it.
  await page.route('https://open.spotify.com/embed/iframe-api/v1', (route) => route.fulfill({
    contentType: 'application/javascript',
    body: `(() => {
      const api = { createController(element, options, callback) {
        const frame = document.createElement('iframe')
        frame.title = 'Test player'
        frame.srcdoc = '<button>Play</button>'
        frame.style.width = '100%'; frame.style.height = '152px'; frame.style.border = '0'
        element.replaceWith(frame)
        callback({ loadEntity() {}, play() {}, pause() {}, resume() {}, togglePlay() {}, addListener() {}, destroy() { frame.remove() } })
      } }
      if (window.onSpotifyIframeApiReady) window.onSpotifyIframeApiReady(api)
    })()`,
  }))
  await page.route(/https:\/\/(?!open\.spotify\.com\/embed\/iframe-api)[^/]*spotify\.com\//, (route) => route.abort())
  const ids = await setUp(page)
  await dispatch(page, { kind: 'panel.update', panelId: ids.music, config: { track } }); await settle(page, 1500)
  const player = page.frameLocator('iframe[title="Test player"]').locator('button')
  await expect(player).toBeVisible()
  const visibility = (state: 'hidden' | 'visible') => page.evaluate((s) => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => s })
    document.dispatchEvent(new Event('visibilitychange'))
  }, state)
  const collapsed = async () => !!(await live(page, ids.music)).facts.searchCollapse?.[ids.music]
  // What this page sees of a use of Spotify's player: the window losing focus
  // to the player's iframe (SpotifyEmbedStrip). Playwright's click into a
  // frame does not move window focus in headless Chromium, so focus is moved
  // to the iframe directly and the window's blur delivered with it.
  const use = () => page.evaluate(() => {
    const frame = document.querySelector('iframe[title="Test player"]') as HTMLIFrameElement
    frame.focus()
    if (document.activeElement === frame) window.dispatchEvent(new Event('blur'))
  })

  // Used on A; A left for B and reopened; then the return arrives.
  await use()
  await createBoardFromToolbar(page, 'Board B'); await settle(page)
  await switchBoard(page, ids.boardName); await settle(page, 1500)
  await visibility('hidden'); await visibility('visible'); await settle(page, 800)
  expect(await collapsed()).toBe(false)
  // A genuine use and return now.
  await expect(player).toBeVisible()
  await use()
  await visibility('hidden'); await visibility('visible'); await settle(page, 800)
  expect(await collapsed()).toBe(true)
})

// ------------------------------------------------------------------------

test('the browser\'s old full-screen memory that cannot be removed is ignored once the board carries its own', async ({ page }) => {
  const ids = await setUp(page)
  const R = await live(page, ids.notes)
  await command(page, 'togglePanelFullScreen', ids.notes); await settle(page); await saved(page)
  const restore = (await live(page, ids.notes)).facts.fullScreen.restore
  await page.evaluate(({ boardId, panelId, restore }) => localStorage.setItem(`mic:full-screen:${boardId}`, JSON.stringify({ panelId, restore: { panelId, ...restore } })), { boardId: ids.boardId, panelId: ids.notes, restore })
  await rewriteRecord(page, ids.boardId, '(r) => { delete r.local }')
  // The browser refuses to remove it, from now on.
  await page.addInitScript(() => {
    const remove = Storage.prototype.removeItem
    Storage.prototype.removeItem = function (this: Storage, key: string) {
      if (key.startsWith('mic:full-screen:')) throw new DOMException('Refused for the test', 'SecurityError')
      return remove.call(this, key)
    }
  })
  await reload(page)
  expect((await live(page, ids.notes)).active).toBe(ids.notes)
  await saved(page)
  expect((await record(page, ids.boardId)).local.presentationRecovery.facts.fullScreen.panelId).toBe(ids.notes)
  expect(await page.evaluate((b) => localStorage.getItem(`mic:full-screen:${b}`), ids.boardId)).not.toBeNull()
  // Full screen left and saved; the stale memory still there; reopened.
  await command(page, 'togglePanelFullScreen', ids.notes); await settle(page); await saved(page)
  expect((await record(page, ids.boardId)).local.presentationRecovery.facts).toEqual({})
  await reload(page)
  expect(await page.evaluate((b) => localStorage.getItem(`mic:full-screen:${b}`), ids.boardId)).not.toBeNull()
  expect(await live(page, ids.notes)).toMatchObject({ rect: R.rect, facts: {}, active: null })
})

// ------------------------------------------------------------------------

test.describe('copies of a board left in full screen', () => {
  test('a duplicate opens on its ordinary layout with every panel within reach of the view', async ({ page }) => {
    const ids = await setUp(page)
    await command(page, 'togglePanelFullScreen', ids.notes); await settle(page, 900)
    await chooseBoardMenuItem(page, 'Duplicate board')
    await expect.poll(async () => (await describeCanvas(page)).board?.id).not.toBe(ids.boardId)
    await waitForCanvas(page); await settle(page, 1200)
    const view = await page.evaluate(() => {
      const e = (window as any).__spike.editor
      const v = e.getViewportPageBounds()
      const panels = e.getCurrentPageShapes().filter((s: any) => s.props?.panelId && s.props.visible).map((s: any) => ({ x: s.x, y: s.y, w: s.props.w, h: s.props.h }))
      return { view: { x: v.x, y: v.y, w: v.w, h: v.h }, panels }
    })
    // Each panel at least partly in view, and the copy in its ordinary layout.
    for (const p of view.panels) {
      expect(p.x < view.view.x + view.view.w && p.x + p.w > view.view.x && p.y < view.view.y + view.view.h && p.y + p.h > view.view.y).toBe(true)
    }
    const copyNotes = (await describeCanvas(page)).panels.find((p) => p.type === 'notes')!.panelId
    expect((await live(page, copyNotes)).active).toBeNull()
  })

  test('a copy or file made where a usual size cannot be worked out says so', async ({ page }) => {
    const ids = await setUp(page)
    await command(page, 'togglePanelFocusView', ids.music); await settle(page); await saved(page)
    // The remembered rectangle lost (as for a board saved before Step 5 in focus view).
    await rewriteRecord(page, ids.boardId, '(r) => { r.local = { presentationRecovery: { version: 1, facts: {} } } }')
    await reload(page)
    await chooseBoardMenuItem(page, 'Duplicate board')
    await expect(page.getByRole('status').filter({ hasText: 'its usual size could not be worked out' })).toBeVisible()
    await switchBoard(page, ids.boardName); await settle(page, 1200)
    const download = page.waitForEvent('download')
    await chooseBoardMenuItem(page, 'Export board')
    await download
    await expect(page.getByRole('status').filter({ hasText: 'its usual size could not be worked out' })).toBeVisible()
  })
})

test('after a rename and a theme change the board still goes with its own saved facts: switched away and back, reloaded, duplicated', async ({ page }) => {
  const ids = await setUp(page)
  const R = await live(page, ids.notes)
  await command(page, 'togglePanelFullScreen', ids.notes); await settle(page); await saved(page)
  page.once('dialog', (dialog) => void dialog.accept('Renamed board'))
  await chooseBoardMenuItem(page, 'Rename board')
  await expect.poll(async () => (await describeCanvas(page)).board?.name).toBe('Renamed board')
  await dispatch(page, { kind: 'appearance.setBoardTheme', themeId: 'terminal' }); await settle(page); await saved(page)
  const facts = (await live(page, ids.notes)).facts
  expect((await record(page, ids.boardId)).local.presentationRecovery.facts).toEqual(facts)
  await createBoardFromToolbar(page, 'Board B'); await settle(page)
  await switchBoard(page, 'Renamed board'); await settle(page, 1200)
  expect(await live(page, ids.notes)).toMatchObject({ facts, active: ids.notes })
  await reload(page)
  expect(await live(page, ids.notes)).toMatchObject({ facts, active: ids.notes })
  await chooseBoardMenuItem(page, 'Duplicate board')
  await expect.poll(async () => (await describeCanvas(page)).board?.id).not.toBe(ids.boardId)
  await waitForCanvas(page); await settle(page, 1200)
  const copyNotes = (await describeCanvas(page)).panels.find((p) => p.type === 'notes')!.panelId
  // Undone from the facts saved with the source: the ordinary rectangle, not a full-screen one.
  expect(await live(page, copyNotes)).toMatchObject({ active: null, facts: {} })
  expect((await live(page, copyNotes)).rect.slice(2)).toEqual(R.rect.slice(2))
})

// ------------------------------------------------------------------------

test.describe('sizes set by hand beneath more than one presentation (Step 6B, Phase 0)', () => {
  const provenanceOf = async (page: Page, boardId: string, panelId: string) => (await record(page, boardId)).local.presentationRecovery.provenance?.[panelId] ?? null

  async function nested(page: Page, byHand: 'api' | 'native' | 'none') {
    const ids = await setUp(page)
    await dispatch(page, { kind: 'panel.update', panelId: ids.music, config: { track } }); await settle(page, 1200)
    await command(page, 'hideSearch', ids.music); await settle(page)
    const C = await live(page, ids.music)
    if (byHand === 'api') await dispatch(page, { kind: 'panel.resize', panelId: ids.music, w: 460, h: C.rect[3] + 80 })
    if (byHand === 'native') await nativeResize(page, ids.music, 70)
    await settle(page)
    const M = await live(page, ids.music)
    await command(page, 'togglePanelFocusView', ids.music); await settle(page)
    const F = await live(page, ids.music)
    await command(page, 'togglePanelFullScreen', ids.music); await settle(page); await saved(page)
    return { ids, C, M, F }
  }

  for (const byHand of ['api', 'native'] as const) {
    test(`put away, set by hand (${byHand}), focus, full screen: the mark survives full screen, history and two reloads; zoom leaves it; Show search keeps the larger height`, async ({ page }) => {
      const { ids, M, F } = await nested(page, byHand)
      // Captured with the board: the hand-set rectangle beneath focus keeps its mark under full screen.
      expect(await provenanceOf(page, ids.boardId, ids.music)).toMatchObject({ focusRestore: true })
      await createBoardFromToolbar(page, 'Board B'); await settle(page)
      await switchBoard(page, ids.boardName); await settle(page, 1200)
      await reload(page)
      await command(page, 'togglePanelFullScreen', ids.music); await settle(page)
      expect((await live(page, ids.music)).rect).toEqual(F.rect)
      await command(page, 'togglePanelFocusView', ids.music); await settle(page)
      expect((await live(page, ids.music)).rect).toEqual(M.rect)
      expect((await live(page, ids.music)).facts.searchCollapse?.[ids.music]).toBeTruthy()
      await undo(page); await settle(page)
      expect((await live(page, ids.music)).focusView).toBe(true)
      await redo(page); await settle(page); await saved(page)
      expect((await live(page, ids.music)).rect).toEqual(M.rect)
      expect(await provenanceOf(page, ids.boardId, ids.music)).toMatchObject({ current: { h: M.rect[3] } })
      await reload(page)
      expect((await live(page, ids.music)).rect).toEqual(M.rect)
      await zoomTo(page, 0.7); await settle(page, 900)
      expect((await live(page, ids.music)).rect[3]).toBe(M.rect[3])
      await zoomTo(page, 1); await settle(page, 900)
      await command(page, 'showSearch', ids.music); await settle(page)
      const shown = await live(page, ids.music)
      expect(shown.facts).toEqual({})
      expect(shown.rect[3]).toBe(Math.max(M.rect[3], 720))
    })
  }

  test('a hand-set size directly beneath full screen keeps its mark through the round trip', async ({ page }) => {
    const ids = await setUp(page)
    await dispatch(page, { kind: 'panel.update', panelId: ids.music, config: { track } }); await settle(page, 1200)
    await command(page, 'hideSearch', ids.music); await settle(page)
    await dispatch(page, { kind: 'panel.resize', panelId: ids.music, w: 460, h: (await live(page, ids.music)).rect[3] + 80 }); await settle(page)
    const M = await live(page, ids.music)
    await command(page, 'togglePanelFullScreen', ids.music); await settle(page)
    // Another panel's command rebuilds the facts too: the mark must survive that as well.
    await command(page, 'togglePanelFocusView', ids.notes); await settle(page); await saved(page)
    expect(await provenanceOf(page, ids.boardId, ids.music)).toMatchObject({ fullScreenRestore: true })
    await reload(page)
    await command(page, 'togglePanelFullScreen', ids.music); await settle(page)
    expect((await live(page, ids.music)).rect).toEqual(M.rect)
    await zoomTo(page, 0.7); await settle(page, 900)
    expect((await live(page, ids.music)).rect[3]).toBe(M.rect[3])
  })

  test('a fitted height beneath focus and full screen is never marked as set by hand', async ({ page }) => {
    const { ids } = await nested(page, 'none')
    expect(await provenanceOf(page, ids.boardId, ids.music)).toBeNull()
    await reload(page)
    await command(page, 'togglePanelFullScreen', ids.music); await settle(page)
    await command(page, 'togglePanelFocusView', ids.music); await settle(page); await saved(page)
    expect(await provenanceOf(page, ids.boardId, ids.music)).toBeNull()
  })
})
