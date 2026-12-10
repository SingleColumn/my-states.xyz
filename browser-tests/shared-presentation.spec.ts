import { createHash } from 'node:crypto'
import { expect, test, type Browser, type Page } from '@playwright/test'
import { strFromU8, unzipSync } from 'fflate'
import { chooseBoardMenuItem, createBoardFromToolbar, describeCanvas, dispatch, openApp, switchBoard, waitForCanvas } from './helpers'

/**
 * Stage 1, Step 6B: a board shared as composed.
 *
 * The sender shares through the real Share dialog; the archive is the one the
 * app uploads (the share API and the storage upload are stubbed, so the
 * bytes are taken from the PUT). The recipient receives it in a separate
 * browser context through the real `/share/<id>` route (the share API and the
 * download are stubbed with those bytes). No live sharing service is used.
 *
 * Spotify's player is not loaded here (its addresses are refused), so a
 * Music panel's fitted heights are measurements of the app's own fallback
 * card, not of the real player.
 */

const track = { id: 't1', uri: 'spotify:track:4uLU6hMCjMI75M1A2tKUQC', name: 'Both Sides Now', artists: 'Joni Mitchell', album: 'Clouds', url: 'https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC', image: null, durationMs: 180000 }
const newShareId = () => createHash('sha256').update(new TextEncoder().encode(`${Math.random()}:${Date.now()}`)).digest('hex').slice(0, 48)
const settle = (page: Page, ms = 600) => page.waitForTimeout(ms)
const saved = (page: Page) => page.waitForTimeout(900)
type Viewport = { width: number; height: number }

async function quietSpotify(target: Page | import('@playwright/test').BrowserContext) {
  await target.route('**/api/spotify/**', (route) => route.fulfill({ json: { items: [] } }))
  await target.route(/https:\/\/[^/]*spotify\.com\//, (route) => route.abort())
}

async function sender(page: Page) {
  // Composition-preserving sharing awaits approval (src/shareActivation.ts):
  // these tests turn it on in this development build.
  await page.addInitScript(() => { (window as any).__myStatesShareAsComposed = true })
  await quietSpotify(page)
  await openApp(page)
  const { panels, board } = await describeCanvas(page)
  const of = (type: string) => panels.find((p) => p.type === type)!.panelId
  return { notes: of('notes'), music: of('spotify'), images: of('slideshow'), boardId: board!.id, boardName: board!.name }
}

const command = (page: Page, name: string, ...args: unknown[]) => page.evaluate(({ name, args }) => JSON.parse(JSON.stringify((window.__presentation!.commands()! as any)[name](...args) ?? null)), { name, args })
const undo = (page: Page) => page.evaluate(() => { (window as any).__spike.editor.undo() })
const redo = (page: Page) => page.evaluate(() => { (window as any).__spike.editor.redo() })
const zoomBy = (page: Page, factor: number) => page.evaluate((f) => { const e = (window as any).__spike.editor; e.setCamera({ ...e.getCamera(), z: e.getCamera().z * f }) }, factor)

type View = Awaited<ReturnType<typeof view>>
/** The open board: every panel by type, the facts, the camera and the usable view. */
const view = (page: Page) => page.evaluate((): any => {
  const e = (window as any).__spike.editor
  const r = window.__presentation!.restoration.readHere()
  const vs = e.getViewportScreenBounds()
  const chrome = document.querySelector('.app-chrome')?.getBoundingClientRect()
  const panels: Record<string, any> = {}
  for (const s of e.getCurrentPageShapes().filter((x: any) => x.props?.panelId)) {
    const a = e.pageToScreen({ x: s.x, y: s.y })
    const b = e.pageToScreen({ x: s.x + s.props.w, y: s.y + s.props.h })
    panels[s.props.panel.type] = { panelId: s.props.panelId, rect: [s.x, s.y, s.props.w, s.props.h], focusView: s.props.focusView, visible: s.props.visible, screen: [a.x, a.y, b.x - a.x, b.y - a.y] }
  }
  const c = e.getCamera()
  return {
    boardId: window.myStates!.describe().board!.id,
    camera: { x: c.x, y: c.y, z: c.z },
    viewport: { x: vs.x, y: vs.y, w: vs.w, h: vs.h, chromeBottom: chrome?.bottom ?? null },
    facts: r.status === 'valid' ? r.state : r,
    active: window.__presentation!.restoration.activeFullScreenHere(),
    canUndo: e.getCanUndo(), canRedo: e.getCanRedo(),
    selected: e.getSelectedShapeIds(),
    panels,
  }
})
const record = (page: Page, boardId: string) => page.evaluate((b) => new Promise<any>((resolve) => {
  const open = indexedDB.open('my-states')
  open.onsuccess = () => {
    const get = open.result.transaction('boards').objectStore('boards').get(b)
    get.onsuccess = () => { open.result.close(); resolve(get.result) }
  }
}), boardId)
const shareMappings = (page: Page) => page.evaluate(() => new Promise<any[]>((resolve) => {
  const open = indexedDB.open('my-states')
  open.onsuccess = () => {
    const get = open.result.transaction('shareImports').objectStore('shareImports').getAll()
    get.onsuccess = () => { open.result.close(); resolve(get.result) }
  }
}))
const fills = async (page: Page, type: string) => {
  const v = await view(page)
  const [x, y, w, h] = v.panels[type].screen
  return { panel: [x, y, x + w, y + h].map(Math.round), window: [0, Math.round(v.viewport.chromeBottom ?? 0), v.viewport.w, v.viewport.h].map(Math.round) }
}

/** Shares the open board through the Share dialog; returns the uploaded archive and anything the dialog said. */
async function share(page: Page) {
  const id = newShareId()
  let uploaded: Uint8Array | null = null
  await page.route('**/api/boardShares?action=create*', (route) => route.fulfill({ status: 201, contentType: 'application/json', body: JSON.stringify({
    id, uploadToken: 'upload-token', url: 'https://trial-r2.example.test/staging/archive.board.zip', headers: { 'Content-Type': 'application/zip', 'If-None-Match': '*' },
  }) }))
  await page.route('https://trial-r2.example.test/staging/archive.board.zip', (route) => {
    if (route.request().method() === 'PUT') uploaded = new Uint8Array(route.request().postDataBuffer() ?? [])
    return route.fulfill({ status: route.request().method() === 'OPTIONS' ? 204 : 200, headers: { 'Access-Control-Allow-Origin': new URL(page.url()).origin, 'Access-Control-Allow-Methods': 'PUT', 'Access-Control-Allow-Headers': 'Content-Type, If-None-Match' } })
  })
  await page.route('**/api/boardShares?action=complete*', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ id, link: `https://trial.example.test/share/${id}`, expiresAt: Date.now() + 86_400_000 }) }))
  await page.getByRole('button', { name: 'Share', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Share a board' })
  await dialog.getByRole('button', { name: 'Share', exact: true }).click()
  await expect(page.getByLabel('Share link')).toBeVisible()
  const said = await dialog.getByRole('status').allTextContents()
  await dialog.getByRole('button', { name: 'Close sharing' }).click()
  expect(uploaded).not.toBeNull()
  return { id, archive: new Uint8Array(uploaded!), said: said.join(' ') }
}
const manifestOf = (archive: Uint8Array) => JSON.parse(strFromU8(unzipSync(archive)['manifest.json']))

/** Opens a share link in a fresh browser at this viewport; returns the page and what it was told. */
async function receive(browser: Browser, shared: { id: string; archive: Uint8Array }, viewport: Viewport = { width: 1440, height: 900 }, beforeOpen?: (page: Page) => Promise<void>) {
  const context = await browser.newContext({ viewport })
  await quietSpotify(context)
  const sha256 = createHash('sha256').update(shared.archive).digest('hex')
  await context.route('**/api/boardShares?action=resolve*', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ url: 'https://trial-r2.example.test/received.board.zip', byteLength: shared.archive.length, sha256 }) }))
  await context.route('https://trial-r2.example.test/received.board.zip', (route) => route.fulfill({ status: 200, contentType: 'application/zip', body: Buffer.from(shared.archive), headers: { 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' } }))
  const page = await context.newPage()
  if (beforeOpen) await beforeOpen(page)
  await page.goto(`/share/${shared.id}`)
  const continueButton = page.getByRole('button', { name: 'Continue to board' })
  await expect(continueButton).toBeVisible()
  const told = (await page.getByRole('dialog', { name: 'Shared board' }).getByRole('status').allTextContents()).join(' ')
  await continueButton.click()
  const gotIt = page.getByRole('button', { name: 'Got it' })
  if (await gotIt.isVisible().catch(() => false)) await gotIt.click()
  await waitForCanvas(page)
  await settle(page, 1200)
  return { context, page, told }
}
const reopen = async (page: Page, id: string) => {
  await page.goto(`/share/${id}`)
  await page.getByRole('button', { name: 'Continue to board' }).click()
  await waitForCanvas(page)
  await settle(page, 1200)
}

// ------------------------------------------------------------------------

test.describe('what the recipient gets', () => {
  test('ordinary layout, sizes set by hand, a hidden panel and every visual-only focus view arrive as composed and can be left', async ({ page, browser }) => {
    const ids = await sender(page)
    await dispatch(page, { kind: 'panel.resize', panelId: ids.notes, w: 600, h: 500 })
    await dispatch(page, { kind: 'panel.add', type: 'video' }); await settle(page)
    const video = (await view(page)).panels.video.panelId
    await command(page, 'togglePanelFocusView', ids.notes)
    await command(page, 'togglePanelFocusView', video)
    await command(page, 'hidePanel', ids.images)
    await saved(page)
    const S = await view(page)
    const shared = await share(page)
    expect(manifestOf(shared.archive)).toMatchObject({ formatVersion: 3, presentation: { version: 1, facts: {} } })
    const { context, page: recipient, told } = await receive(browser, shared)
    expect(told).not.toMatch(/could not be carried over/)
    const T = await view(recipient)
    expect(T.boardId).not.toBe(S.boardId)
    for (const type of ['notes', 'slideshow', 'spotify', 'video']) {
      expect(T.panels[type]).toMatchObject({ rect: S.panels[type].rect, focusView: S.panels[type].focusView, visible: S.panels[type].visible })
      expect(T.panels[type].panelId).not.toBe(S.panels[type].panelId)
    }
    expect(T).toMatchObject({ canUndo: false, canRedo: false, facts: {} })
    for (const type of ['notes', 'video']) {
      expect(await command(recipient, 'togglePanelFocusView', T.panels[type].panelId)).toMatchObject({ ok: true })
      expect((await view(recipient)).panels[type]).toMatchObject({ rect: S.panels[type].rect, focusView: false })
    }
    await context.close()
  })

  test('Music focus view and a put-away search arrive with what undoes them, under the recipient\'s own ids', async ({ page, browser }) => {
    const ids = await sender(page)
    await dispatch(page, { kind: 'panel.update', panelId: ids.music, config: { track } }); await settle(page, 1200)
    await command(page, 'hideSearch', ids.music); await settle(page)
    const C = (await view(page)).panels.spotify.rect
    await dispatch(page, { kind: 'panel.resize', panelId: ids.music, w: 460, h: C[3] + 80 }); await settle(page)
    const M = (await view(page)).panels.spotify.rect
    await command(page, 'togglePanelFocusView', ids.music); await settle(page); await saved(page)
    const S = await view(page)
    const shared = await share(page)
    const { context, page: recipient } = await receive(browser, shared)
    const T = await view(recipient)
    const music = T.panels.spotify.panelId
    expect(T.panels.spotify.focusView).toBe(true)
    expect(T.facts).toEqual(JSON.parse(JSON.stringify(S.facts).split(ids.music).join(music)))
    await command(recipient, 'togglePanelFocusView', music); await settle(recipient)
    expect((await view(recipient)).panels.spotify.rect).toEqual(M)
    expect((await view(recipient)).facts.searchCollapse[music]).toEqual({ restoreHeight: S.facts.searchCollapse[ids.music].restoreHeight })
    await command(recipient, 'showSearch', music); await settle(recipient)
    expect((await view(recipient)).panels.spotify.rect[3]).toBe(Math.max(M[3], S.facts.searchCollapse[ids.music].restoreHeight))
    await context.close()
  })

  for (const type of ['notes', 'slideshow', 'spotify'] as const) {
    test(`a ${type} panel shared in full screen opens in full screen in the recipient's own window, and gives back the sender's rectangle`, async ({ page, browser }) => {
      const ids = await sender(page)
      const panelId = type === 'notes' ? ids.notes : type === 'slideshow' ? ids.images : ids.music
      if (type === 'spotify') { await dispatch(page, { kind: 'panel.update', panelId, config: { track } }); await settle(page, 1200) }
      const R = (await view(page)).panels[type].rect
      await command(page, 'togglePanelFullScreen', panelId); await settle(page); await saved(page)
      const shared = await share(page)
      // Alternative A: the archive carries the sender's full-screen rectangle as the panel's size, and the facts.
      const manifest = manifestOf(shared.archive)
      expect(manifest.presentation.facts.fullScreen).toEqual({ panelId, restore: { x: R[0], y: R[1], w: R[2], h: R[3], rotation: 0 } })
      const { context, page: recipient } = await receive(browser, shared, { width: 1280, height: 720 })
      const T = await view(recipient)
      expect(T.active).toBe(T.panels[type].panelId)
      expect(T.canUndo).toBe(false)
      const f = await fills(recipient, type)
      expect(f.panel).toEqual(f.window)
      await command(recipient, 'togglePanelFullScreen', T.panels[type].panelId); await settle(recipient)
      expect((await view(recipient)).panels[type].rect).toEqual(R)
      expect((await view(recipient)).active).toBeNull()
      await context.close()
    })
  }
})

test('the whole chain -- Music put away, set by hand, focus, full screen -- shared to another window size, unwound, undone, reloaded', async ({ page, browser }) => {
  const ids = await sender(page)
  await dispatch(page, { kind: 'panel.update', panelId: ids.music, config: { track } }); await settle(page, 1200)
  await command(page, 'hideSearch', ids.music); await settle(page)
  const C = (await view(page)).panels.spotify.rect
  await dispatch(page, { kind: 'panel.resize', panelId: ids.music, w: 460, h: C[3] + 80 }); await settle(page)
  const M = (await view(page)).panels.spotify.rect
  await command(page, 'togglePanelFocusView', ids.music); await settle(page)
  const F = (await view(page)).panels.spotify.rect
  await command(page, 'togglePanelFullScreen', ids.music); await settle(page); await saved(page)
  const sourceBefore = await view(page)
  const sourceRecordBefore = await record(page, ids.boardId)
  const shared = await share(page)
  // Sharing changed nothing on the sender's board: not its panels, facts, provenance, history, camera or selection.
  const sourceAfter = await view(page)
  expect({ ...sourceAfter, viewport: undefined }).toEqual({ ...sourceBefore, viewport: undefined })
  const sourceRecordAfter = await record(page, ids.boardId)
  expect(sourceRecordAfter.document).toEqual(sourceRecordBefore.document)
  expect(sourceRecordAfter.local).toEqual(sourceRecordBefore.local)
  expect(manifestOf(shared.archive).presentation.sizing).toEqual({ [ids.music]: { focusRestore: true } })

  const { context, page: recipient } = await receive(browser, shared, { width: 1280, height: 720 })
  const T = await view(recipient)
  const music = T.panels.spotify.panelId
  // Opened in full screen, filling this window; nothing of the sender's history.
  expect(T.active).toBe(music)
  expect(T.panels.spotify.focusView).toBe(true)
  expect(T).toMatchObject({ canUndo: false, canRedo: false })
  const f = await fills(recipient, 'spotify')
  expect(f.panel).toEqual(f.window)
  // Its recovery was created with it, under its own ids.
  const stored = await record(recipient, T.boardId)
  const { composition, ...received } = stored.local.presentationRecovery
  expect(received).toEqual(JSON.parse(JSON.stringify(sourceRecordBefore.local.presentationRecovery).split(ids.music).join(music)))
  // Policy B: both remembered rectangles arrived protected -- the one focus view gives back was also set by hand,
  // and keeps that mark too (section R.2). The full-screen rectangle itself is never protected: it follows this window.
  expect(composition[music]).toEqual({ fullScreenRestore: true, focusRestore: true })
  // Unwound, step by step, exactly.
  await command(recipient, 'togglePanelFullScreen', music); await settle(recipient)
  expect((await view(recipient)).panels.spotify).toMatchObject({ rect: F, focusView: true })
  await command(recipient, 'togglePanelFocusView', music); await settle(recipient)
  expect((await view(recipient)).panels.spotify).toMatchObject({ rect: M, focusView: false })
  expect((await view(recipient)).facts.searchCollapse[music]).toBeTruthy()
  // The recipient's own history: undo and redo of their own steps.
  await undo(recipient); await settle(recipient)
  expect((await view(recipient)).panels.spotify.focusView).toBe(true)
  await redo(recipient); await settle(recipient); await saved(recipient)
  expect((await view(recipient)).panels.spotify.rect).toEqual(M)
  expect((await record(recipient, T.boardId)).local.presentationRecovery.provenance[music]).toMatchObject({ current: { h: M[3] } })
  await recipient.reload(); await waitForCanvas(recipient); await settle(recipient, 1200)
  expect((await view(recipient)).panels.spotify.rect).toEqual(M)
  await zoomBy(recipient, 0.7); await settle(recipient, 900)
  expect((await view(recipient)).panels.spotify.rect[3]).toBe(M[3])
  await command(recipient, 'showSearch', music); await settle(recipient)
  expect((await view(recipient)).panels.spotify.rect[3]).toBe(Math.max(M[3], 720))
  expect((await view(recipient)).facts).toEqual({})
  await context.close()
})

// ------------------------------------------------------------------------

test.describe('the recipient\'s first view', () => {
  test.setTimeout(240_000)
  /** A composed board; `zoomIn` frames only part of it, deliberately. */
  async function composed(page: Page, zoomIn: boolean) {
    const ids = await sender(page)
    await dispatch(page, { kind: 'panel.move', panelId: ids.notes, x: -200, y: -260 })
    await dispatch(page, { kind: 'panel.resize', panelId: ids.notes, w: 520, h: 640 })
    await dispatch(page, { kind: 'panel.move', panelId: ids.images, x: -700, y: -320 })
    await dispatch(page, { kind: 'panel.resize', panelId: ids.images, w: 440, h: 520 })
    await dispatch(page, { kind: 'panel.move', panelId: ids.music, x: 360, y: -200 })
    await dispatch(page, { kind: 'panel.resize', panelId: ids.music, w: 420, h: 460 })
    page.once('dialog', (dialog) => void dialog.accept('Composed board'))
    await chooseBoardMenuItem(page, 'Rename board')
    await expect.poll(async () => (await describeCanvas(page)).board?.name).toBe('Composed board')
    if (zoomIn) await page.evaluate(() => { const e = (window as any).__spike.editor; e.zoomToBounds({ x: -260, y: -300, w: 640, h: 720 }, { inset: 0, immediate: true }) })
    await saved(page)
    return ids
  }

  for (const zoomIn of [false, true]) {
    test(`${zoomIn ? 'a deliberately zoomed-in' : 'a whole-board'} view: the sender's region is fitted uniformly into each window, panels untouched`, async ({ page, browser }) => {
      await composed(page, zoomIn)
      const S = await view(page)
      const shared = await share(page)
      const region = manifestOf(shared.archive).presentation.framing.region
      for (const viewport of [{ width: 1440, height: 900 }, { width: 1280, height: 720 }, { width: 900, height: 900 }, { width: 680, height: 630 }, { width: 1920, height: 1080 }]) {
        const { context, page: recipient } = await receive(browser, shared, viewport)
        const T = await view(recipient)
        // Panels exactly as composed; only the camera differs.
        for (const type of ['notes', 'slideshow', 'spotify']) expect(T.panels[type].rect).toEqual(S.panels[type].rect)
        // One scale for every panel: relative positions and proportions kept.
        const scales = ['notes', 'slideshow', 'spotify'].map((type) => T.panels[type].screen[2] / S.panels[type].screen[2])
        for (const scale of scales) expect(scale).toBeCloseTo(scales[0], 6)
        // The sender's region lies inside the usable area below the toolbar.
        const top = recipient.evaluate(({ region }) => {
          const e = (window as any).__spike.editor
          const a = e.pageToScreen({ x: region.x, y: region.y })
          const b = e.pageToScreen({ x: region.x + region.w, y: region.y + region.h })
          return [a.x, a.y, b.x, b.y]
        }, { region })
        const [x0, y0, x1, y1] = await top
        expect(x0).toBeGreaterThanOrEqual(-0.5)
        expect(x1).toBeLessThanOrEqual(T.viewport.w + 0.5)
        expect(y0).toBeGreaterThanOrEqual((T.viewport.chromeBottom ?? 0) - 0.5)
        expect(y1).toBeLessThanOrEqual(T.viewport.h + 0.5)
        if (viewport.width === 1440) {
          // The same window: the sender's own camera.
          expect(T.camera.z).toBeCloseTo(S.camera.z, 9)
          expect(T.camera.x).toBeCloseTo(S.camera.x, 6)
          expect(T.camera.y).toBeCloseTo(S.camera.y, 6)
        }
        // Not an undo step.
        expect(T.canUndo).toBe(false)
        await context.close()
      }
    })
  }

  test('framing is applied once: the recipient\'s own camera and edits survive reload, switching and opening the same link again', async ({ page, browser }) => {
    await composed(page, false)
    const shared = await share(page)
    const { context, page: recipient } = await receive(browser, shared, { width: 900, height: 900 })
    const first = await view(recipient)
    // Written with the board when it was received.
    expect((await record(recipient, first.boardId)).camera).toMatchObject({ x: first.camera.x, y: first.camera.y, z: first.camera.z })
    await recipient.evaluate(() => { const e = (window as any).__spike.editor; e.setCamera({ x: 40, y: 50, z: 1.3 }) })
    await dispatch(recipient, { kind: 'panel.move', panelId: first.panels.notes.panelId, x: 0, y: 0 })
    await saved(recipient)
    const mine = await view(recipient)
    // The page is still on the share link, so a reload opens the link again.
    await recipient.reload()
    await recipient.getByRole('button', { name: 'Continue to board' }).click()
    await waitForCanvas(recipient); await settle(recipient, 1200)
    expect((await view(recipient)).camera).toEqual(mine.camera)
    await createBoardFromToolbar(recipient, 'Another board'); await settle(recipient)
    await switchBoard(recipient, 'Composed board')
    await settle(recipient, 1200)
    expect((await view(recipient)).camera).toEqual(mine.camera)
    await reopen(recipient, shared.id)
    const again = await view(recipient)
    expect(again.boardId).toBe(first.boardId)
    expect(again.camera).toEqual(mine.camera)
    expect(again.panels.notes.rect.slice(0, 2)).toEqual([0, 0])
    expect(await shareMappings(recipient)).toHaveLength(1)
    await context.close()
  })

  test('a first opening that fails stops the canvas; the received board, its presentation and its first view are already saved, and the next opening shows them', async ({ page, browser }) => {
    const ids = await sender(page)
    await command(page, 'togglePanelFullScreen', ids.notes); await settle(page); await saved(page)
    const shared = await share(page)
    const arm = async (recipient: Page) => {
      // The received board -- recognisable by its Writing panel at the
      // sender's full-screen size -- fails while its document is loaded.
      await recipient.addInitScript(() => {
        if (sessionStorage.getItem('armed')) return
        sessionStorage.setItem('armed', '1')
        let spike: any
        Object.defineProperty(window, '__spike', { configurable: true, get: () => spike, set: (value) => {
          spike = value
          const store = value?.editor?.store
          if (!store || (window as any).__trap) return
          ;(window as any).__trap = true
          const original = store.ensureStoreIsUsable
          store.ensureStoreIsUsable = function (this: unknown, ...args: unknown[]) {
            const received = store.allRecords().some((r: any) => r.typeName === 'shape' && r.props?.panel?.type === 'notes' && r.props.w > 1200)
            if (!received) return original.apply(this, args)
            store.ensureStoreIsUsable = original
            throw new Error('injected first-open failure')
          }
        } })
      })
    }
    const context = await browser.newContext({ viewport: { width: 1280, height: 720 } })
    await quietSpotify(context)
    const sha256 = createHash('sha256').update(shared.archive).digest('hex')
    await context.route('**/api/boardShares?action=resolve*', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ url: 'https://trial-r2.example.test/received.board.zip', byteLength: shared.archive.length, sha256 }) }))
    await context.route('https://trial-r2.example.test/received.board.zip', (route) => route.fulfill({ status: 200, contentType: 'application/zip', body: Buffer.from(shared.archive), headers: { 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' } }))
    const recipient = await context.newPage()
    await arm(recipient)
    await recipient.goto(`/share/${shared.id}`)
    await expect(recipient.getByText(/could not be opened/).first()).toBeVisible()
    const mappings = await shareMappings(recipient)
    expect(mappings).toHaveLength(1)
    const received = await record(recipient, mappings[0].boardId)
    expect(received.local.presentationRecovery.facts.fullScreen).toBeTruthy()
    expect(received.camera).toBeTruthy()
    // The next opening of the link opens the copy, with its presentation and first view.
    await reopen(recipient, shared.id)
    const T = await view(recipient)
    expect(T.boardId).toBe(mappings[0].boardId)
    expect(T.active).toBe(T.panels.notes.panelId)
    expect(T.camera).toMatchObject({ x: received.camera.x, y: received.camera.y, z: received.camera.z })
    expect(await shareMappings(recipient)).toHaveLength(1)
    await context.close()
  })
})

// ------------------------------------------------------------------------

test.describe('what is said when presentation cannot all travel', () => {
  test('the sender is told when a panel is shared with nothing to undo its presentation', async ({ page, browser }) => {
    const ids = await sender(page)
    await dispatch(page, { kind: 'panel.update', panelId: ids.music, config: { track } }); await settle(page, 1200)
    await command(page, 'togglePanelFocusView', ids.music); await settle(page); await saved(page)
    // The remembered rectangle lost, as for a board saved before Step 5 in focus view.
    await page.evaluate((b) => new Promise<void>((resolve) => {
      const open = indexedDB.open('my-states')
      open.onsuccess = () => {
        const tx = open.result.transaction('boards', 'readwrite')
        const store = tx.objectStore('boards')
        const get = store.get(b)
        get.onsuccess = () => { const r = get.result; r.local = { presentationRecovery: { version: 1, facts: {} } }; store.put(r) }
        tx.oncomplete = () => { open.result.close(); resolve() }
      }
    }), ids.boardId)
    await page.reload(); await waitForCanvas(page); await settle(page, 1200)
    const shared = await share(page)
    expect(shared.said).toMatch(/could not be included in the link/)
    const { context, page: recipient } = await receive(browser, shared)
    // The recipient sees it as the sender did: focused, with nothing to undo it (not invented).
    expect((await view(recipient)).panels.spotify.focusView).toBe(true)
    expect((await view(recipient)).facts).toEqual({})
    await context.close()
  })

  test('the recipient is told when part of the presentation could not be used; the board arrives whole', async ({ page, browser }) => {
    const ids = await sender(page)
    await command(page, 'togglePanelFullScreen', ids.notes); await settle(page); await saved(page)
    const shared = await share(page)
    // The framing damaged in transit.
    const entries = unzipSync(shared.archive)
    const manifest = JSON.parse(strFromU8(entries['manifest.json']))
    manifest.presentation.framing = { region: { x: 0, y: 0, w: 0, h: 0 } }
    const { zipSync, strToU8 } = await import('fflate')
    const damaged = { id: newShareId(), archive: zipSync({ ...entries, 'manifest.json': strToU8(JSON.stringify(manifest)) }) }
    const { context, page: recipient, told } = await receive(browser, damaged)
    expect(told).toMatch(/could not be carried over/)
    const T = await view(recipient)
    expect(T.active).toBe(T.panels.notes.panelId)
    await context.close()
  })

  test('a board held for a newer version is shared as it looks, with no presentation, and the sender is told', async ({ page }) => {
    const ids = await sender(page)
    await command(page, 'togglePanelFullScreen', ids.notes); await settle(page); await saved(page)
    await page.evaluate((b) => new Promise<void>((resolve) => {
      const open = indexedDB.open('my-states')
      open.onsuccess = () => {
        const tx = open.result.transaction('boards', 'readwrite')
        const store = tx.objectStore('boards')
        const get = store.get(b)
        get.onsuccess = () => { const r = get.result; r.local = { presentationRecovery: { version: 2, facts: { future: true } } }; store.put(r) }
        tx.oncomplete = () => { open.result.close(); resolve() }
      }
    }), ids.boardId)
    await page.reload(); await waitForCanvas(page); await settle(page, 1200)
    const before = await record(page, ids.boardId)
    const shared = await share(page)
    expect(manifestOf(shared.archive).presentation).toBeUndefined()
    expect(shared.said).toMatch(/could not be included in the link/)
    // The hold is not released to share, and the stored board is untouched.
    expect(await page.evaluate(() => (window as any).__spike.editor.getInstanceState().isReadonly)).toBe(true)
    expect(await record(page, ids.boardId)).toEqual(before)
  })
})

test('with sharing as composed switched on (Policy B), the app shares as composed without any test flag', async ({ page, browser }) => {
  await quietSpotify(page)
  await openApp(page)
  const { panels } = await describeCanvas(page)
  await command(page, 'togglePanelFullScreen', panels.find((p) => p.type === 'notes')!.panelId); await settle(page); await saved(page)
  const shared = await share(page)
  expect(manifestOf(shared.archive).presentation).toMatchObject({ version: 1, facts: { fullScreen: {} } })
  const { context, page: recipient } = await receive(browser, shared)
  const T = await view(recipient)
  expect(T.active).toBe(T.panels.notes.panelId)
  await context.close()
})
