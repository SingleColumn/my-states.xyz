import { createHash } from 'node:crypto'
import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test'
import { strFromU8, unzipSync } from 'fflate'
import { chooseBoardMenuItem, createBoardFromToolbar, describeCanvas, dispatch, openApp, switchBoard, waitForCanvas } from './helpers'

/**
 * Stage 1, Step 6B, Policy B: a received board's Music keeps the size it was
 * composed at. The app does not refit it on its own -- not for the
 * recipient's first view, zoom, window size, reload, switching or playing --
 * until the person changes its size or its music.
 *
 * Spotify's iFrame API is stood in for by a blank player, so the app's own
 * player strip -- drawn at screen size, its height in the panel following
 * the zoom -- is what the Music panel is fitted to, deterministically and
 * with no network. The board is shared through the real Share dialog (share
 * API and upload stubbed) and received through the real /share/<id> route.
 */

test.setTimeout(240_000)

const track = { id: 't1', uri: 'spotify:track:4uLU6hMCjMI75M1A2tKUQC', name: 'Both Sides Now', artists: 'Joni Mitchell', album: 'Clouds', url: 'https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC', image: null, durationMs: 180000 }
const track2 = { ...track, id: 't2', uri: 'spotify:track:2TpxZ7JUBn3uw46aR7qd6V', name: 'River', url: 'https://open.spotify.com/track/2TpxZ7JUBn3uw46aR7qd6V' }
const settle = (page: Page, ms = 700) => page.waitForTimeout(ms)
const saved = (page: Page) => page.waitForTimeout(900)
const newShareId = () => createHash('sha256').update(new TextEncoder().encode(`${Math.random()}:${Date.now()}`)).digest('hex').slice(0, 48)

/** Spotify refused, its iFrame API replaced by a blank player (the app's strip around it is real). */
async function standInPlayer(target: Page | BrowserContext) {
  await target.route('**/api/spotify/**', (route) => route.fulfill({ json: { items: [] } }))
  await target.route(/https:\/\/(?!open\.spotify\.com\/embed\/iframe-api)[^/]*spotify\.com\//, (route) => route.abort())
  await target.route('https://open.spotify.com/embed/iframe-api/v1', (route) => route.fulfill({
    contentType: 'application/javascript',
    body: `(() => {
      const api = { createController(element, options, callback) {
        const frame = document.createElement('iframe')
        frame.title = 'Test player'
        frame.srcdoc = '<button>Play</button>'
        frame.style.border = '0'
        element.replaceWith(frame)
        callback({ loadEntity() {}, play() {}, pause() {}, resume() {}, togglePlay() {}, addListener() {}, destroy() { frame.remove() } })
      } }
      if (window.onSpotifyIframeApiReady) window.onSpotifyIframeApiReady(api)
    })()`,
  }))
}

async function sender(page: Page) {
  await page.addInitScript(() => { (window as any).__myStatesShareAsComposed = true })
  await standInPlayer(page)
  await openApp(page)
  const { panels, board } = await describeCanvas(page)
  const of = (type: string) => panels.find((p) => p.type === type)!.panelId
  return { notes: of('notes'), music: of('spotify'), images: of('slideshow'), boardId: board!.id }
}

const command = (page: Page, name: string, ...args: unknown[]) => page.evaluate(({ name, args }) => JSON.parse(JSON.stringify((window.__presentation!.commands()! as any)[name](...args) ?? null)), { name, args })
const undo = (page: Page) => page.evaluate(() => { (window as any).__spike.editor.undo() })
const redo = (page: Page) => page.evaluate(() => { (window as any).__spike.editor.redo() })
const zoomBy = (page: Page, factor: number) => page.evaluate((f) => { const e = (window as any).__spike.editor; e.setCamera({ ...e.getCamera(), z: e.getCamera().z * f }) }, factor)

type Music = { panelId: string; rect: number[]; focusView: boolean; protected: boolean; facts: any; active: string | null; player: { cut: number } | null }
/** The Music panel: its rectangle, whether it is protected composition, and whether its player is cut off by the panel. */
const music = (page: Page): Promise<Music> => page.evaluate(() => {
  const e = (window as any).__spike.editor
  const s = e.getCurrentPageShapes().find((x: any) => x.props?.panel?.type === 'spotify')
  const r = window.__presentation!.restoration.readHere()
  const el = document.querySelector(`.tl-shape[data-shape-id="${s.id}"]`)
  const body = el?.querySelector('.panel-body') as HTMLElement | null
  const iframe = el?.querySelector('iframe') as HTMLIFrameElement | null
  const cut = body && iframe ? Math.max(0, Math.round(iframe.getBoundingClientRect().bottom - body.getBoundingClientRect().bottom)) : null
  return {
    panelId: s.props.panelId,
    rect: [s.x, s.y, s.props.w, s.props.h].map((n: number) => Math.round(n * 1000) / 1000),
    focusView: s.props.focusView,
    protected: (window.__presentation!.commands()! as any).isCompositionProtected(s.props.panelId),
    facts: r.status === 'valid' ? r.state : r,
    active: window.__presentation!.restoration.activeFullScreenHere(),
    player: cut === null ? null : { cut },
  }
})
const record = (page: Page) => page.evaluate(() => new Promise<any>((resolve) => {
  const b = window.myStates!.describe().board!.id
  const open = indexedDB.open('my-states')
  open.onsuccess = () => {
    const get = open.result.transaction('boards').objectStore('boards').get(b)
    get.onsuccess = () => { open.result.close(); resolve(get.result) }
  }
}))
const playerReady = (page: Page) => expect(page.frameLocator('iframe[title="Test player"]').locator('button')).toBeVisible({ timeout: 15000 })

async function share(page: Page) {
  const id = newShareId()
  let uploaded: Uint8Array | null = null
  await page.route('**/api/boardShares?action=create*', (route) => route.fulfill({ status: 201, contentType: 'application/json', body: JSON.stringify({ id, uploadToken: 't', url: 'https://trial-r2.example.test/staging/a.zip', headers: { 'Content-Type': 'application/zip', 'If-None-Match': '*' } }) }))
  await page.route('https://trial-r2.example.test/staging/a.zip', (route) => {
    if (route.request().method() === 'PUT') uploaded = new Uint8Array(route.request().postDataBuffer() ?? [])
    return route.fulfill({ status: route.request().method() === 'OPTIONS' ? 204 : 200, headers: { 'Access-Control-Allow-Origin': new URL(page.url()).origin, 'Access-Control-Allow-Methods': 'PUT', 'Access-Control-Allow-Headers': 'Content-Type, If-None-Match' } })
  })
  await page.route('**/api/boardShares?action=complete*', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ id, link: `https://x.test/share/${id}`, expiresAt: Date.now() + 86_400_000 }) }))
  await page.getByRole('button', { name: 'Share', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Share a board' })
  await dialog.getByRole('button', { name: 'Share', exact: true }).click()
  await expect(page.getByLabel('Share link')).toBeVisible()
  await dialog.getByRole('button', { name: 'Close sharing' }).click()
  return { id, archive: uploaded! as Uint8Array }
}

async function receive(browser: Browser, shared: { id: string; archive: Uint8Array }, viewport = { width: 1280, height: 720 }, withPlayer = true) {
  const context = await browser.newContext({ viewport })
  await standInPlayer(context)
  await context.addInitScript(() => { (window as any).__myStatesShareAsComposed = true })
  const sha256 = createHash('sha256').update(shared.archive).digest('hex')
  await context.route('**/api/boardShares?action=resolve*', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ url: 'https://trial-r2.example.test/r.zip', byteLength: shared.archive.length, sha256 }) }))
  await context.route('https://trial-r2.example.test/r.zip', (route) => route.fulfill({ status: 200, contentType: 'application/zip', body: Buffer.from(shared.archive), headers: { 'Access-Control-Allow-Origin': '*' } }))
  const page = await context.newPage()
  await page.goto(`/share/${shared.id}`)
  await page.getByRole('button', { name: 'Continue to board' }).click()
  const gotIt = page.getByRole('button', { name: 'Got it' })
  if (await gotIt.isVisible().catch(() => false)) await gotIt.click()
  await waitForCanvas(page)
  if (withPlayer) await playerReady(page)
  await settle(page, 1500)
  return { context, page }
}

/** The composed rectangle is the one the archive carries: `S.rect` is set from it (the sender's own fitted height can settle a unit either way after it was read). */
function sharedRect(shared: { archive: Uint8Array }, S: Music) {
  const manifest = JSON.parse(strFromU8(unzipSync(shared.archive)['manifest.json']))
  const layout = manifest.canvas.panels.find((p: any) => p.panelId === manifest.panels.find((x: any) => x.type === 'spotify').id)
  S.rect = [layout.x, layout.y, layout.w, layout.h].map((n: number) => Math.round(n * 1000) / 1000)
}

/** Sender: Music with a track, its search put away (fitted) or in focus view (fitted), at 1440x900. */
async function composedMusic(page: Page, presentation: 'put-away' | 'focus') {
  const ids = await sender(page)
  page.once('dialog', (dialog) => void dialog.accept('Composed board'))
  await chooseBoardMenuItem(page, 'Rename board')
  await expect.poll(async () => (await describeCanvas(page)).board?.name).toBe('Composed board')
  await dispatch(page, { kind: 'panel.update', panelId: ids.music, config: { track } })
  await playerReady(page); await settle(page, 1200)
  await command(page, presentation === 'focus' ? 'togglePanelFocusView' : 'hideSearch', ids.music)
  await settle(page, 1500); await saved(page)
  return { ids, S: await music(page) }
}

// ------------------------------------------------------------------------

for (const presentation of ['put-away', 'focus'] as const) {
  test(`${presentation} Music fitted by the app arrives at its composed size in another window, and nothing environmental changes it`, async ({ page, browser }) => {
    const { S } = await composedMusic(page, presentation)
    expect(S.protected).toBe(false)
    // On the sender's own board it is fitted, and follows the zoom (Policy A, unchanged locally).
    await zoomBy(page, 0.6); await settle(page, 1500)
    expect((await music(page)).rect[3]).not.toBe(S.rect[3])
    await zoomBy(page, 1 / 0.6); await settle(page, 1500)
    const shared = await share(page)
    sharedRect(shared, S)
    const { context, page: recipient } = await receive(browser, shared, { width: 1280, height: 720 })
    let T = await music(recipient)
    expect(T.rect).toEqual(S.rect)
    expect(T.protected).toBe(true)
    expect(T.player?.cut).toBe(0)
    // Saved with the board, created with it.
    const created = await record(recipient)
    expect(created.local.presentationRecovery.composition[T.panelId]).toMatchObject({ current: { h: S.rect[3] } })
    // Zoom out and in, pan, a new window size: the same rectangle, the player whole.
    for (const factor of [0.6, 2.2]) {
      await zoomBy(recipient, factor); await settle(recipient, 1500)
      T = await music(recipient)
      expect(T.rect).toEqual(S.rect)
      expect(T.player?.cut).toBe(0)
    }
    await recipient.evaluate(() => { const e = (window as any).__spike.editor; const c = e.getCamera(); e.setCamera({ ...c, x: c.x + 120, y: c.y - 80 }) }); await settle(recipient, 1200)
    await recipient.setViewportSize({ width: 1100, height: 760 }); await settle(recipient, 1500)
    expect((await music(recipient)).rect).toEqual(S.rect)
    // Hidden and shown (a remount), Editor mode and back.
    await command(recipient, 'hidePanel', T.panelId); await command(recipient, 'restorePanel', T.panelId); await settle(recipient, 1500)
    expect(await music(recipient)).toMatchObject({ rect: S.rect, protected: true })
    await recipient.getByRole('group', { name: 'View' }).getByRole('button', { name: 'Editor' }).click(); await settle(recipient, 1000)
    await recipient.getByRole('group', { name: 'View' }).getByRole('button', { name: 'Canvas' }).click(); await settle(recipient, 1500)
    expect(await music(recipient)).toMatchObject({ rect: S.rect, protected: true })
    // Reload (the share link opened again) and switching boards.
    await saved(recipient)
    await recipient.reload()
    await recipient.getByRole('button', { name: 'Continue to board' }).click()
    await waitForCanvas(recipient); await playerReady(recipient); await settle(recipient, 1500)
    expect(await music(recipient)).toMatchObject({ rect: S.rect, protected: true })
    await zoomBy(recipient, 0.7); await settle(recipient, 1500)
    expect((await music(recipient)).rect).toEqual(S.rect)
    await createBoardFromToolbar(recipient, 'Another board'); await settle(recipient)
    await switchBoard(recipient, 'Composed board')
    await settle(recipient, 1500)
    expect(await music(recipient)).toMatchObject({ panelId: T.panelId, rect: S.rect, protected: true })
    expect(T.focusView).toBe(presentation === 'focus')
    await context.close()
  })
}

test('kept through moving it, other panels\' edits, renaming and theming, and their undo; released by resizing it, and given back by undo', async ({ page, browser }) => {
  const { ids, S } = await composedMusic(page, 'put-away')
  const shared = await share(page)
  sharedRect(shared, S)
  const { context, page: recipient } = await receive(browser, shared)
  const id = (await music(recipient)).panelId
  const notes = (await describeCanvas(recipient)).panels.find((p) => p.type === 'notes')!.panelId
  // Moved: still the composition, at its new place.
  await dispatch(recipient, { kind: 'panel.move', panelId: id, x: S.rect[0] + 60, y: S.rect[1] + 40 }); await settle(recipient)
  expect(await music(recipient)).toMatchObject({ rect: [S.rect[0] + 60, S.rect[1] + 40, S.rect[2], S.rect[3]], protected: true })
  // Another panel moved, undone, redone.
  await dispatch(recipient, { kind: 'panel.move', panelId: notes, x: -100, y: -100 }); await settle(recipient)
  await undo(recipient); await settle(recipient); await redo(recipient); await settle(recipient)
  expect((await music(recipient)).protected).toBe(true)
  // Renamed and given a theme.
  recipient.once('dialog', (dialog) => void dialog.accept('Received and renamed'))
  await chooseBoardMenuItem(recipient, 'Rename board')
  await dispatch(recipient, { kind: 'appearance.setBoardTheme', themeId: 'terminal' }); await settle(recipient); await saved(recipient)
  expect((await music(recipient)).protected).toBe(true)
  expect((await record(recipient)).local.presentationRecovery.composition[id]).toBeTruthy()
  // Undo of the move: back where it was composed, still protected.
  const moved = (await music(recipient)).rect
  // Resized: the person's own size now, set by hand.
  await dispatch(recipient, { kind: 'panel.resize', panelId: id, w: S.rect[2], h: S.rect[3] + 70 }); await settle(recipient); await saved(recipient)
  const resized = await music(recipient)
  expect(resized.protected).toBe(false)
  const stored = (await record(recipient)).local.presentationRecovery
  expect(stored.composition?.[id]).toBeUndefined()
  expect(stored.provenance[id]).toMatchObject({ current: { h: S.rect[3] + 70 } })
  // Undo gives back the composed rectangle and its protection; redo the person's size.
  await undo(recipient); await settle(recipient, 1200)
  expect(await music(recipient)).toMatchObject({ rect: moved, protected: true })
  await zoomBy(recipient, 0.6); await settle(recipient, 1500)
  expect((await music(recipient)).rect).toEqual(moved)
  await redo(recipient); await settle(recipient, 1200)
  expect(await music(recipient)).toMatchObject({ rect: resized.rect, protected: false })
  await saved(recipient)
  expect((await record(recipient)).local.presentationRecovery.provenance[id]).toBeTruthy()
  void ids
  await context.close()
})

test('a resize by tldraw\'s own handle releases it; one cancelled with Escape does not', async ({ page, browser }) => {
  const { S } = await composedMusic(page, 'put-away')
  const shared = await share(page)
  sharedRect(shared, S)
  const { context, page: recipient } = await receive(browser, shared)
  const id = (await music(recipient)).panelId
  const drag = async (dy: number, cancel: boolean) => {
    await recipient.evaluate((panelId) => { const e = (window as any).__spike.editor; e.select(e.getCurrentPageShapes().find((x: any) => x.props.panelId === panelId).id) }, id)
    const handle = recipient.getByTestId('selection.resize.bottom')
    const box = (await handle.boundingBox())!
    await recipient.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    await recipient.mouse.down()
    await recipient.mouse.move(box.x + box.width / 2, box.y + box.height / 2 + dy, { steps: 6 })
    if (cancel) await recipient.keyboard.press('Escape')
    await recipient.mouse.up()
    await settle(recipient, 1200)
  }
  await drag(60, true)
  expect(await music(recipient)).toMatchObject({ rect: S.rect, protected: true })
  await drag(60, false)
  const after = await music(recipient)
  expect(after.rect[3]).toBeGreaterThan(S.rect[3])
  expect(after.protected).toBe(false)
  await context.close()
})

test('a change of music releases it and the app fits the panel again; the same music again, or a link that fails, does not', async ({ page, browser }) => {
  const { S } = await composedMusic(page, 'put-away')
  const shared = await share(page)
  sharedRect(shared, S)
  const { context, page: recipient } = await receive(browser, shared)
  const id = (await music(recipient)).panelId
  // The same music chosen again: nothing changes.
  await dispatch(recipient, { kind: 'panel.update', panelId: id, config: { track } }); await settle(recipient, 1200)
  expect(await music(recipient)).toMatchObject({ rect: S.rect, protected: true })
  // A playlist link Spotify cannot find: refused, nothing changes.
  await recipient.route('**/api/spotify/playlists*', (route) => route.fulfill({ json: { items: [] } }))
  const failed = await recipient.evaluate((panelId) => window.myStates!.dispatch({ kind: 'spotify.loadPlaylistUrl', panelId, url: 'https://open.spotify.com/playlist/abc123' }).then(() => 'done', (error: Error) => error.message), id)
  expect(failed).not.toBe('done')
  expect(await music(recipient)).toMatchObject({ rect: S.rect, protected: true })
  // Other music: the person's choice; the app's fitting applies again.
  await dispatch(recipient, { kind: 'panel.update', panelId: id, config: { track: track2 } }); await settle(recipient, 1500)
  expect((await music(recipient)).protected).toBe(false)
  const before = (await music(recipient)).rect[3]
  await zoomBy(recipient, 0.6); await settle(recipient, 1500)
  expect((await music(recipient)).rect[3]).not.toBe(before)
  // Undo the change of music: the composition and its protection come back.
  await zoomBy(recipient, 1 / 0.6); await settle(recipient, 1500)
  await undo(recipient); await settle(recipient, 1500)
  expect((await music(recipient)).protected).toBe(true)
  await context.close()
})

test('Restore panel to default size and Reset panel layout release it, as the person\'s own choice of size', async ({ page, browser }) => {
  const { S } = await composedMusic(page, 'focus')
  const shared = await share(page)
  sharedRect(shared, S)
  const first = await receive(browser, shared)
  const id = (await music(first.page)).panelId
  await command(first.page, 'restorePanelDefaultSize', id); await settle(first.page, 1200)
  expect((await music(first.page)).protected).toBe(false)
  await first.context.close()
  const second = await receive(browser, shared)
  second.page.once('dialog', (dialog) => void dialog.accept())
  await command(second.page, 'resetPanelLayout'); await settle(second.page, 1200)
  expect((await music(second.page)).protected).toBe(false)
  void S
  await second.context.close()
})

test('the whole fitted chain -- put away, focus, full screen -- unwinds to the composed rectangles, each still protected, through history, reload and zoom', async ({ page, browser }) => {
  const ids = await sender(page)
  await dispatch(page, { kind: 'panel.update', panelId: ids.music, config: { track } })
  await playerReady(page); await settle(page, 1200)
  await command(page, 'hideSearch', ids.music); await settle(page, 1500)
  const C = (await music(page)).rect
  await command(page, 'togglePanelFocusView', ids.music); await settle(page, 1500)
  const F = (await music(page)).rect
  await command(page, 'togglePanelFullScreen', ids.music); await settle(page, 1200); await saved(page)
  const shared = await share(page)
  const { context, page: recipient } = await receive(browser, shared, { width: 1280, height: 720 })
  const id = (await music(recipient)).panelId
  expect((await music(recipient)).active).toBe(id)
  const stored = (await record(recipient)).local.presentationRecovery
  expect(stored.composition[id]).toMatchObject({ focusRestore: true, fullScreenRestore: true })
  await command(recipient, 'togglePanelFullScreen', id); await settle(recipient, 1500)
  expect(await music(recipient)).toMatchObject({ rect: F, focusView: true, protected: true })
  await command(recipient, 'togglePanelFocusView', id); await settle(recipient, 1500)
  expect(await music(recipient)).toMatchObject({ rect: C, focusView: false, protected: true })
  expect((await music(recipient)).facts.searchCollapse[id]).toBeTruthy()
  await zoomBy(recipient, 0.6); await settle(recipient, 1500)
  expect((await music(recipient)).rect).toEqual(C)
  await undo(recipient); await settle(recipient, 1500)
  expect(await music(recipient)).toMatchObject({ rect: F, focusView: true, protected: true })
  await redo(recipient); await settle(recipient, 1500); await saved(recipient)
  expect(await music(recipient)).toMatchObject({ rect: C, protected: true })
  await recipient.reload()
  await recipient.getByRole('button', { name: 'Continue to board' }).click()
  await waitForCanvas(recipient); await playerReady(recipient); await settle(recipient, 1500)
  expect(await music(recipient)).toMatchObject({ rect: C, protected: true })
  await zoomBy(recipient, 1.8); await settle(recipient, 1500)
  expect((await music(recipient)).rect).toEqual(C)
  await command(recipient, 'showSearch', id); await settle(recipient, 1200)
  expect((await music(recipient)).rect[3]).toBe(Math.max(C[3], stored.facts.searchCollapse[id].restoreHeight))
  await context.close()
})

test('coming back from Spotify\'s player does not put away the search of a protected Music panel', async ({ page, browser }) => {
  const ids = await sender(page)
  await dispatch(page, { kind: 'panel.update', panelId: ids.music, config: { track } })
  await playerReady(page); await settle(page, 1200); await saved(page)
  const shared = await share(page)
  const { context, page: recipient } = await receive(browser, shared)
  const before = await music(recipient)
  expect(before.protected).toBe(true)
  await recipient.evaluate(() => {
    const frame = document.querySelector('iframe[title="Test player"]') as HTMLIFrameElement
    frame.focus()
    if (document.activeElement === frame) window.dispatchEvent(new Event('blur'))
  })
  for (const state of ['hidden', 'visible']) {
    await recipient.evaluate((s) => { Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => s }); document.dispatchEvent(new Event('visibilitychange')) }, state)
  }
  await settle(recipient, 1200)
  expect(await music(recipient)).toMatchObject({ rect: before.rect, protected: true, facts: {} })
  await context.close()
})

test('a received board shared on carries its composition, never its protection: the next recipient protects it afresh', async ({ page, browser }) => {
  const { S } = await composedMusic(page, 'put-away')
  const shared = await share(page)
  sharedRect(shared, S)
  const { context, page: recipient } = await receive(browser, shared)
  await saved(recipient)
  const onward = await share(recipient)
  const text = strFromU8(unzipSync(onward.archive)['manifest.json'])
  expect(text).not.toContain('composition')
  const next = await receive(browser, onward, { width: 900, height: 900 })
  expect(await music(next.page)).toMatchObject({ rect: S.rect, protected: true })
  await next.context.close()
  await context.close()
})

test('capture-first keeps a protected rectangle\'s protection with the last good board when a later change fails', async ({ page, browser }) => {
  const { S } = await composedMusic(page, 'put-away')
  const shared = await share(page)
  sharedRect(shared, S)
  const { context, page: recipient } = await receive(browser, shared)
  await saved(recipient)
  const id = (await music(recipient)).panelId
  // Moved (unsaved), then at once a change whose rollback cannot be confirmed.
  const result = await recipient.evaluate(({ id, x, y }) => {
    window.myStates!.dispatch({ kind: 'panel.move', panelId: id, x, y })
    const editor = (window as any).__spike.editor
    const remove = editor.sideEffects.registerAfterChangeHandler('instance_page_state', (_p: any, next: any) => {
      if (next.meta?.myStatesPresentation !== undefined) { remove(); throw new Error('injected') }
    })
    const boardId = window.myStates!.describe().board!.id
    let calls = 0
    return window.__presentation!.publish([{ panelId: id, y: y + 50 }], {}, 'arrange', { currentBoardId: () => (calls++ === 0 ? boardId : null) })
  }, { id, x: S.rect[0] + 30, y: S.rect[1] })
  expect(result).toMatchObject({ status: 'unsafe' })
  await expect.poll(async () => (await record(recipient)).local.presentationRecovery.composition?.[id]?.current?.x ?? null).toBe(S.rect[0] + 30)
  const stored = await record(recipient)
  const shape: any = Object.values(stored.document.store).find((r: any) => r.typeName === 'shape' && r.props?.panelId === id)
  expect([shape.x, shape.y]).toEqual([S.rect[0] + 30, S.rect[1]])
  await context.close()
})

// ------------------------------------------------------------------------
// Final corrections (Step 6B, section R)

/** What coming back from Spotify's player looks like to the page: focus moved into the player, the tab left and returned. */
async function returnFromPlayer(page: Page) {
  await page.evaluate(() => {
    const frame = document.querySelector('iframe[title="Test player"]') as HTMLIFrameElement
    frame.focus()
    if (document.activeElement === frame) window.dispatchEvent(new Event('blur'))
  })
  for (const state of ['hidden', 'visible']) {
    await page.evaluate((s) => { Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => s }); document.dispatchEvent(new Event('visibilitychange')) }, state)
  }
  await settle(page, 1200)
}
const saveAndRead = async (page: Page) => { await saved(page); return (await record(page)).local.presentationRecovery }
const reopen = async (page: Page) => {
  await page.reload()
  await page.getByRole('button', { name: 'Continue to board' }).click()
  await waitForCanvas(page); await playerReady(page); await settle(page, 1500)
}

/** Sender: Music with a track (its panel grown by the choice: set by hand), then a presentation over it. */
async function handSetUnder(page: Page, over: 'focus' | 'full screen') {
  const ids = await sender(page)
  await dispatch(page, { kind: 'panel.update', panelId: ids.music, config: { track } })
  await playerReady(page); await settle(page, 1200)
  const R = await music(page)
  await command(page, over === 'focus' ? 'togglePanelFocusView' : 'togglePanelFullScreen', ids.music); await settle(page, 1500); await saved(page)
  return { ids, R }
}

test.describe('a remembered rectangle set by hand (R.2)', () => {
  for (const over of ['focus', 'full screen'] as const) {
    test(`beneath ${over}: given back protected as well as set by hand; playing music does not put its search away; reload and history keep both`, async ({ page, browser }) => {
      const { R } = await handSetUnder(page, over)
      const shared = await share(page)
      const { context, page: recipient } = await receive(browser, shared)
      const id = (await music(recipient)).panelId
      const imported = await saveAndRead(recipient)
      expect(imported.provenance[id]).toMatchObject(over === 'focus' ? { focusRestore: true } : { fullScreenRestore: true })
      expect(imported.composition[id]).toMatchObject(over === 'focus' ? { focusRestore: true } : { fullScreenRestore: true })
      await command(recipient, over === 'focus' ? 'togglePanelFocusView' : 'togglePanelFullScreen', id); await settle(recipient, 1500)
      expect(await music(recipient)).toMatchObject({ rect: R.rect, protected: true, facts: {} })
      const both = await saveAndRead(recipient)
      expect(both.provenance[id]).toMatchObject({ current: { h: R.rect[3] } })
      expect(both.composition[id]).toMatchObject({ current: { h: R.rect[3] } })
      await returnFromPlayer(recipient)
      expect(await music(recipient)).toMatchObject({ rect: R.rect, protected: true, facts: {} })
      // Undo goes back into the presentation; redo gives the rectangle back, protected and set by hand.
      await undo(recipient); await settle(recipient, 1200)
      expect((await music(recipient)).rect).not.toEqual(R.rect)
      await redo(recipient); await settle(recipient, 1200)
      expect(await music(recipient)).toMatchObject({ rect: R.rect, protected: true })
      await reopen(recipient)
      expect(await music(recipient)).toMatchObject({ rect: R.rect, protected: true })
      const reopened = await saveAndRead(recipient)
      expect(reopened.provenance[id]).toMatchObject({ current: { h: R.rect[3] } })
      expect(reopened.composition[id]).toMatchObject({ current: { h: R.rect[3] } })
      await context.close()
    })
  }
})

test.describe('Restore default size and Reset layout (R.3)', () => {
  test('a default size equal to the protected rectangle remembered beneath focus view is the person\'s new size, not the composition given back', async ({ page, browser }) => {
    const { R } = await handSetUnder(page, 'focus')
    const shared = await share(page)
    const { context, page: recipient } = await receive(browser, shared)
    const id = (await music(recipient)).panelId
    await command(recipient, 'restorePanelDefaultSize', id); await settle(recipient, 1200)
    // The canonical rectangle is exactly the remembered one here.
    expect(await music(recipient)).toMatchObject({ rect: R.rect, focusView: false, protected: false })
    expect((await saveAndRead(recipient)).composition?.[id]?.current).toBeUndefined()
    await undo(recipient); await settle(recipient, 1200)
    expect(await music(recipient)).toMatchObject({ focusView: true, protected: true })
    await redo(recipient); await settle(recipient, 1200)
    expect(await music(recipient)).toMatchObject({ rect: R.rect, protected: false })
    await reopen(recipient)
    expect((await music(recipient)).protected).toBe(false)
    await context.close()
  })

  test('Reset panel layout releases it the same way, and undo and redo follow', async ({ page, browser }) => {
    await handSetUnder(page, 'focus')
    const shared = await share(page)
    const { context, page: recipient } = await receive(browser, shared)
    recipient.once('dialog', (dialog) => void dialog.accept())
    await command(recipient, 'resetPanelLayout'); await settle(recipient, 1200)
    expect(await music(recipient)).toMatchObject({ focusView: false, protected: false, facts: {} })
    await undo(recipient); await settle(recipient, 1200)
    expect(await music(recipient)).toMatchObject({ focusView: true, protected: true })
    await redo(recipient); await settle(recipient, 1200)
    expect((await music(recipient)).protected).toBe(false)
    expect((await saveAndRead(recipient)).composition).toBeUndefined()
    await context.close()
  })

  test('a default size on a panel already at it changes nothing: no step, and nothing released twice', async ({ page, browser }) => {
    const ids = await sender(page)
    await dispatch(page, { kind: 'panel.update', panelId: ids.music, config: { track } })
    await playerReady(page); await settle(page, 1200); await saved(page)
    const shared = await share(page)
    const { context, page: recipient } = await receive(browser, shared)
    const before = await music(recipient)
    const id = before.panelId
    expect(before.protected).toBe(true)
    expect(await command(recipient, 'restorePanelDefaultSize', id)).toMatchObject({ reason: 'published' })
    expect((await music(recipient)).protected).toBe(false)
    // Already at the default size and place: the genuine no-op, as before.
    expect(await command(recipient, 'restorePanelDefaultSize', id)).toMatchObject({ reason: 'unchanged' })
    // One undo goes back past the only step: the composition, protected.
    await undo(recipient); await settle(recipient, 1200)
    expect(await music(recipient)).toMatchObject({ rect: before.rect, protected: true })
    await context.close()
  })
})

test.describe('Show search (R.4)', () => {
  async function putAwaySet(page: Page, byHandAbove: boolean) {
    const ids = await sender(page)
    await dispatch(page, { kind: 'panel.update', panelId: ids.music, config: { track } })
    await playerReady(page); await settle(page, 1200)
    await command(page, 'hideSearch', ids.music); await settle(page, 1500)
    if (byHandAbove) await dispatch(page, { kind: 'panel.resize', panelId: ids.music, w: 460, h: 760 })
    await settle(page); await saved(page)
    return ids
  }
  for (const byHandAbove of [true, false]) {
    test(`releases the current protection whether or not the panel grows (${byHandAbove ? 'already tall enough' : 'grows'}); history, reload and playing music follow`, async ({ page, browser }) => {
      await putAwaySet(page, byHandAbove)
      const shared = await share(page)
      const { context, page: recipient } = await receive(browser, shared)
      const before = await music(recipient)
      const id = before.panelId
      expect(before.protected).toBe(true)
      const restoreHeight = before.facts.searchCollapse[id].restoreHeight
      await command(recipient, 'showSearch', id); await settle(recipient, 1200)
      const shown = await music(recipient)
      expect(shown.rect[3]).toBe(Math.max(before.rect[3], restoreHeight))
      if (byHandAbove) expect(shown.rect).toEqual(before.rect)
      expect(shown).toMatchObject({ facts: {}, protected: false })
      const stored = await saveAndRead(recipient)
      expect(stored.composition?.[id]?.current).toBeUndefined()
      // Set by hand stays set by hand.
      if (byHandAbove) expect(stored.provenance[id]).toMatchObject({ current: { h: 760 } })
      await undo(recipient); await settle(recipient, 1200)
      expect(await music(recipient)).toMatchObject({ rect: before.rect, protected: true })
      expect((await music(recipient)).facts.searchCollapse[id]).toBeTruthy()
      await redo(recipient); await settle(recipient, 1200)
      expect(await music(recipient)).toMatchObject({ protected: false, facts: {} })
      await reopen(recipient)
      expect((await music(recipient)).protected).toBe(false)
      // Now an ordinary search-showing panel: coming back from the player puts it away, as anywhere.
      await returnFromPlayer(recipient)
      expect((await music(recipient)).facts.searchCollapse?.[id]).toBeTruthy()
      await context.close()
    })
  }
})

test.describe('a change of music beneath a presentation (R.5)', () => {
  for (const over of ['focus', 'full screen'] as const) {
    test(`beneath ${over}: the rectangle given back is no longer protected once the music changed; undo brings the music and the protection back`, async ({ page, browser }) => {
      const { S } = await composedMusic(page, 'put-away')
      const shared = await share(page)
      sharedRect(shared, S)
      const { context, page: recipient } = await receive(browser, shared)
      const id = (await music(recipient)).panelId
      await command(recipient, over === 'focus' ? 'togglePanelFocusView' : 'togglePanelFullScreen', id); await settle(recipient, 1500)
      await dispatch(recipient, { kind: 'panel.update', panelId: id, config: { track: track2 } }); await settle(recipient, 1500)
      await command(recipient, over === 'focus' ? 'togglePanelFocusView' : 'togglePanelFullScreen', id); await settle(recipient, 1500)
      const exited = await music(recipient)
      expect(exited.rect[2]).toBe(S.rect[2])
      expect(exited.protected).toBe(false)
      expect((await saveAndRead(recipient)).composition?.[id]).toBeUndefined()
      // The app's fitting applies again.
      const h = exited.rect[3]
      await zoomBy(recipient, 0.6); await settle(recipient, 1500)
      expect((await music(recipient)).rect[3]).not.toBe(h)
      await zoomBy(recipient, 1 / 0.6); await settle(recipient, 1500)
      // Back through the exit and the change of music: Track A, and its composition, protected.
      await undo(recipient); await settle(recipient, 1200)
      await undo(recipient); await settle(recipient, 1200)
      await command(recipient, over === 'focus' ? 'togglePanelFocusView' : 'togglePanelFullScreen', id); await settle(recipient, 1500)
      expect(await music(recipient)).toMatchObject({ rect: S.rect, protected: true })
      await context.close()
    })
  }

  test('a playlist link that fails beneath focus view leaves the remembered composition protected', async ({ page, browser }) => {
    const { S } = await composedMusic(page, 'put-away')
    const shared = await share(page)
    sharedRect(shared, S)
    const { context, page: recipient } = await receive(browser, shared)
    const id = (await music(recipient)).panelId
    await command(recipient, 'togglePanelFocusView', id); await settle(recipient, 1500)
    await recipient.route('**/api/spotify/playlists*', (route) => route.fulfill({ json: { items: [] } }))
    await recipient.evaluate((panelId) => window.myStates!.dispatch({ kind: 'spotify.loadPlaylistUrl', panelId, url: 'https://open.spotify.com/playlist/abc123' }).catch(() => null), id)
    await command(recipient, 'togglePanelFocusView', id); await settle(recipient, 1500)
    expect(await music(recipient)).toMatchObject({ rect: S.rect, protected: true })
    await context.close()
  })
})

test('a Music panel received in full screen: the full-screen rectangle follows the window and is not itself protected; the rectangle beneath is', async ({ page, browser }) => {
  const { R } = await handSetUnder(page, 'full screen')
  const shared = await share(page)
  const { context, page: recipient } = await receive(browser, shared)
  const id = (await music(recipient)).panelId
  const stored = await saveAndRead(recipient)
  expect(stored.composition[id].current).toBeUndefined()
  expect(stored.composition[id].fullScreenRestore).toBe(true)
  // Protected for playing music, through the rectangle beneath.
  expect((await music(recipient)).protected).toBe(true)
  await recipient.setViewportSize({ width: 1100, height: 700 }); await settle(recipient, 1500)
  const S = await music(recipient)
  expect(S.active).toBe(id)
  await command(recipient, 'togglePanelFullScreen', id); await settle(recipient, 1500)
  expect(await music(recipient)).toMatchObject({ rect: R.rect, protected: true, active: null })
  await context.close()
})

test('Clear Music beneath focus view releases the remembered composition; undo brings the music and the protection back (R.5)', async ({ page, browser }) => {
  const { S } = await composedMusic(page, 'put-away')
  const shared = await share(page)
  sharedRect(shared, S)
  const { context, page: recipient } = await receive(browser, shared)
  const id = (await music(recipient)).panelId
  await command(recipient, 'togglePanelFocusView', id); await settle(recipient, 1500)
  expect(await command(recipient, 'clearMusic', id)).toMatchObject({ ok: true }); await settle(recipient, 1500)
  if ((await music(recipient)).focusView) { await command(recipient, 'togglePanelFocusView', id); await settle(recipient, 1500) }
  expect((await music(recipient)).protected).toBe(false)
  expect((await saveAndRead(recipient)).composition?.[id]).toBeUndefined()
  // Back to the music: the composition beneath focus view is protected again.
  while ((await music(recipient)).focusView === false) { await undo(recipient); await settle(recipient, 800) }
  await undo(recipient); await settle(recipient, 1200)
  const back = await music(recipient)
  expect(back.focusView).toBe(true)
  await command(recipient, 'togglePanelFocusView', id); await settle(recipient, 1500)
  expect(await music(recipient)).toMatchObject({ rect: S.rect, protected: true })
  await context.close()
})
