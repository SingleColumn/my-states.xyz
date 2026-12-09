import { createHash } from 'node:crypto'
import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test'
import { strFromU8, unzipSync } from 'fflate'
import { boardPicker, createBoardFromToolbar, describeCanvas, dispatch, openApp, switchBoard, waitForCanvas } from './helpers'

/**
 * Stage 2D: acceptance of Canvas layout presets through the real Layouts
 * picker. Covers what Stage 2C left open: when the view is framed and on
 * which bounds, what a choice in progress does when the board changes, the
 * picker when the window changes size, and the whole path from the picker to
 * saving, sharing, screenshot mode and history.
 *
 * Geometry is the catalogue's drafts (src/layoutCatalogue.ts). Spotify's
 * iFrame API is a blank stand-in, and sharing transport is stubbed (the
 * same deterministic routes as shared-presentation.spec.ts): nothing here
 * is a deployed-preview or real-playback check.
 */

test.setTimeout(240_000)

const settle = (page: Page, ms = 700) => page.waitForTimeout(ms)
const saved = (page: Page) => page.waitForTimeout(1200)
const track = { id: 't1', uri: 'spotify:track:4uLU6hMCjMI75M1A2tKUQC', name: 'Both Sides Now', artists: 'Joni Mitchell', album: 'Clouds', url: 'https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC', image: null, durationMs: 180000 }
const track2 = { ...track, id: 't2', uri: 'spotify:track:2TpxZ7JUBn3uw46aR7qd6V', name: 'River', url: 'https://open.spotify.com/track/2TpxZ7JUBn3uw46aR7qd6V' }

async function standInPlayer(target: Page | BrowserContext) {
  await target.route('**/api/spotify/**', (route) => route.fulfill({ json: { items: [] } }))
  await target.route(/https:\/\/(?!open\.spotify\.com\/embed\/iframe-api)[^/]*spotify\.com\//, (route) => route.abort())
  await target.route('https://open.spotify.com/embed/iframe-api/v1', (route) => route.fulfill({
    contentType: 'application/javascript',
    body: `(() => { const api = { createController(element, options, callback) { const frame = document.createElement('iframe'); frame.title = 'Test player'; frame.srcdoc = '<button>Play</button>'; frame.style.border = '0'; element.replaceWith(frame); callback({ loadEntity() {}, play() {}, pause() {}, resume() {}, togglePlay() {}, addListener() {}, destroy() { frame.remove() } }) } }; if (window.onSpotifyIframeApiReady) window.onSpotifyIframeApiReady(api) })()`,
  }))
}

type PanelSnap = { panelId: string; type: string; rect: number[]; visible: boolean; panel: string }
type Snap = { panels: PanelSnap[]; facts: unknown; camera: number[]; canUndo: boolean; canRedo: boolean; selection: string[] }
const snapshot = (page: Page): Promise<Snap> => page.evaluate(() => {
  const e = (window as any).__spike.editor
  const panels = e.getCurrentPageShapes().filter((s: any) => s.props?.panelId).map((s: any) => ({ panelId: s.props.panelId, type: s.props.panel.type, rect: [s.x, s.y, s.props.w, s.props.h, s.rotation], visible: s.props.visible, panel: JSON.stringify(s.props.panel) }))
  const r = window.__presentation!.restoration.readHere()
  return { panels, facts: r.status === 'valid' ? r.state : r.status, camera: [e.getCamera().x, e.getCamera().y, e.getCamera().z], canUndo: e.getCanUndo(), canRedo: e.getCanRedo(), selection: [...e.getSelectedShapeIds()] }
})
const panelOf = (snap: Snap, panelId: string) => snap.panels.find((p) => p.panelId === panelId)!
/** Selects one panel through the editor: a newly added panel can lie over another's title, so a click could pick the wrong one. */
const selectPanel = (page: Page, panelId: string) => page.evaluate((id) => {
  const e = (window as any).__spike.editor
  e.select(e.getCurrentPageShapes().find((s: any) => s.props?.panelId === id).id)
}, panelId)
const undo = (page: Page) => page.evaluate(() => { (window as any).__spike.editor.undo() })
const redo = (page: Page) => page.evaluate(() => { (window as any).__spike.editor.redo() })
const isProtected = (page: Page, panelId: string) => page.evaluate((id) => (window.__presentation!.commands()! as any).isCompositionProtected(id), panelId)
/** Moves the view by whole windows (positive: the board goes left/up on screen). */
const panBy = (page: Page, windowsX: number, windowsY = 0) => page.evaluate(({ windowsX, windowsY }) => {
  const e = (window as any).__spike.editor; const c = e.getCamera()
  e.setCamera({ ...c, x: c.x - (window.innerWidth * windowsX) / c.z, y: c.y - (window.innerHeight * windowsY) / c.z }, { immediate: true })
}, { windowsX, windowsY })
const zoomAboutCentre = (page: Page, factor: number) => page.evaluate((factor) => {
  const e = (window as any).__spike.editor; const c = e.getCamera(); const vp = e.getViewportScreenBounds()
  const cx = vp.w / 2 / c.z - c.x; const cy = vp.h / 2 / c.z - c.y; const z = c.z * factor
  e.setCamera({ x: vp.w / 2 / z - cx, y: vp.h / 2 / z - cy, z }, { immediate: true })
}, factor)

/** Each shown panel's screen rectangle that is not wholly inside the window below the toolbar. */
const offScreen = (page: Page) => page.evaluate(() => {
  const chromeBottom = document.querySelector('.app-chrome')!.getBoundingClientRect().bottom
  const e = (window as any).__spike.editor
  return e.getCurrentPageShapes().filter((s: any) => s.props?.panelId && s.props.visible).flatMap((s: any) => {
    const r = document.querySelector(`[data-shape-id="${s.id}"]`)!.getBoundingClientRect()
    return r.top < chromeBottom - 1 || r.left < -1 || r.right > window.innerWidth + 1 || r.bottom > window.innerHeight + 1 ? [s.props.panel.type] : []
  })
})
/** The zoom that would fit page-space bounds into the usable window (16 px margins below the toolbar), as canvasView.ts works it out. */
const fitZoomFor = (page: Page, bounds: { w: number; h: number }) => page.evaluate((bounds) => {
  const chromeBottom = document.querySelector('.app-chrome')!.getBoundingClientRect().bottom
  const vp = (window as any).__spike.editor.getViewportScreenBounds()
  const top = Math.max(16, chromeBottom - vp.y + 16)
  return Math.min((vp.w - 32) / bounds.w, (vp.h - top - 16) / bounds.h)
}, bounds)

async function board(page: Page) {
  await standInPlayer(page)
  await openApp(page)
  const { panels } = await describeCanvas(page)
  const of = (type: string) => panels.find((p) => p.type === type)!.panelId
  return { images: of('slideshow'), notes: of('notes'), music: of('spotify') }
}
async function addPanel(page: Page, type: 'notes' | 'slideshow' | 'spotify', text?: string) {
  const before = new Set((await describeCanvas(page)).panels.map((p) => p.panelId))
  await dispatch(page, { kind: 'panel.add', type })
  const panelId = (await describeCanvas(page)).panels.find((p) => !before.has(p.panelId))!.panelId
  if (type === 'notes') {
    await dispatch(page, { kind: 'note.create', panelId })
    if (text) await dispatch(page, { kind: 'note.setContent', panelId, content: text })
  }
  await page.evaluate(() => { (window as any).__spike.editor.selectNone() })
  return panelId
}
async function withTrack(page: Page, music: string, chosen = track) {
  await dispatch(page, { kind: 'panel.update', panelId: music, config: { track: chosen } })
  await expect(page.frameLocator('iframe[title="Test player"]').first().locator('button')).toBeVisible({ timeout: 15000 })
  await settle(page, 1200)
}

const trigger = (page: Page) => page.getByRole('button', { name: 'Layouts', exact: true })
const picker = (page: Page) => page.getByRole('dialog', { name: 'Layouts' })
const chooser = (page: Page) => page.getByRole('dialog', { name: 'Choose panels for the layout' })
const card = (page: Page, name: string) => picker(page).getByRole('button', { name: new RegExp(`^${name.replace(/[+:().]/g, (c) => `\\${c}`)}`) })
async function chooseLayout(page: Page, name: string, ratio: '16:9' | '1:1') {
  await trigger(page).click()
  await expect(picker(page)).toBeVisible()
  if (ratio === '1:1') await picker(page).getByRole('radio', { name: '1:1' }).click()
  await card(page, `${name}, ${ratio}`).click()
}
const CLASSIC = 'Classic layout, Images, Writing and Music'
const WRITING_LED = 'Writing-led layout, Images, Writing and Music'

// =============================================================== framing

test('framing: missing slots are framed by the panels placed, not the empty slots; the zoom stays when they fit', async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 768 })
  // Two participants: Classic 1:1 without Images is 900 x 450 placed; the layout's reference is 900 x 900.
  const ids = await board(page)
  await dispatch(page, { kind: 'panel.remove', panelId: ids.images }); await settle(page)
  // A hidden panel far away is not part of the result and must not widen the framing.
  const faraway = await addPanel(page, 'notes', 'Far away')
  await dispatch(page, { kind: 'panel.move', panelId: faraway, x: 20000, y: 20000 })
  await dispatch(page, { kind: 'panel.setVisible', panelId: faraway, visible: false }); await settle(page)
  await selectPanel(page, ids.notes)
  // Zoomed in, so framing has to zoom out: to the panels placed, not to the layout's full outline.
  await zoomAboutCentre(page, 2)
  await panBy(page, 0.8); await settle(page)
  const before = await snapshot(page)
  await chooseLayout(page, CLASSIC, '1:1'); await expect(picker(page)).toBeHidden(); await settle(page)
  let after = await snapshot(page)
  expect(await offScreen(page)).toEqual([])
  expect(panelOf(after, ids.notes).rect.slice(2, 4)).toEqual([399, 450])
  // The reference would need a smaller zoom than the panels placed: the zoom used is the panels' own (or unchanged).
  const forReference = await fitZoomFor(page, { w: 900, h: 900 })
  const forPlaced = await fitZoomFor(page, { w: 900, h: 450 })
  expect(after.camera[2]).toBeCloseTo(Math.min(before.camera[2], forPlaced), 6)
  expect(after.camera[2]).toBeGreaterThan(forReference)

  // One participant: only Images, on a newly opened board.
  await createBoardFromToolbar(page, 'Images only')
  for (const p of (await describeCanvas(page)).panels) if (p.type !== 'slideshow') await dispatch(page, { kind: 'panel.remove', panelId: p.panelId })
  await zoomAboutCentre(page, 2)
  await panBy(page, -0.9); await settle(page)
  const lone = await snapshot(page)
  await chooseLayout(page, CLASSIC, '1:1'); await expect(picker(page)).toBeHidden(); await settle(page)
  after = await snapshot(page)
  expect(await offScreen(page)).toEqual([])
  expect(after.camera[2]).toBeCloseTo(Math.min(lone.camera[2], await fitZoomFor(page, { w: 900, h: 435 })), 6)
  expect(after.camera[2]).toBeGreaterThan(forReference)
})

test('framing: choosing the layout already in place is a quiet no-op, even with its panels off screen; refused layouts leave the view', async ({ page }) => {
  const ids = await board(page)
  await chooseLayout(page, CLASSIC, '16:9'); await expect(picker(page)).toBeHidden(); await settle(page)
  await panBy(page, 0.6); await settle(page)
  expect(await offScreen(page)).not.toEqual([])
  const before = await snapshot(page)
  await chooseLayout(page, CLASSIC, '16:9'); await expect(picker(page)).toBeHidden(); await settle(page)
  // Nothing moved: not the panels, the facts, the history or the view.
  expect(await snapshot(page)).toEqual(before)

  // A rotated panel that is not taking part is hidden like any other (Stage 6C), so that is not a refusal;
  // a refusal on the apply path is covered by the contained-failure test below, which checks the view too.
  // Refused at the moment of choosing: ready when drawn, the board then changed.
  await trigger(page).click()
  await expect(card(page, `${WRITING_LED}, 16:9`)).not.toHaveAttribute('aria-disabled', 'true')
  await page.evaluate((id) => { const e = (window as any).__spike.editor; const s = e.getCurrentPageShapes().find((x: any) => x.props?.panelId === id); e.updateShape({ id: s.id, type: s.type, rotation: 0.3 }) }, ids.notes)
  const lateBefore = await snapshot(page)
  await card(page, `${WRITING_LED}, 16:9`).click(); await settle(page)
  await expect(picker(page)).toContainText('A rotated panel cannot be arranged. Straighten it first.')
  expect(await snapshot(page)).toEqual(lateBefore)
})

test('framing: far off screen it pans at the same zoom; zoomed in it zooms out; it never zooms in', async ({ page }) => {
  const ids = await board(page)
  // Zoomed out so the result fits, then the board moved twenty windows away.
  await zoomAboutCentre(page, 0.5); await panBy(page, 20, 12); await settle(page)
  const far = await snapshot(page)
  await chooseLayout(page, CLASSIC, '16:9'); await expect(picker(page)).toBeHidden(); await settle(page)
  let after = await snapshot(page)
  expect(await offScreen(page)).toEqual([])
  expect(after.camera[2]).toBeCloseTo(far.camera[2], 9)
  // Zoomed in close: the square layout cannot fit, so the view zooms out, never in.
  await zoomAboutCentre(page, 4); await settle(page)
  const close = await snapshot(page)
  await chooseLayout(page, WRITING_LED, '1:1'); await expect(picker(page)).toBeHidden(); await settle(page)
  after = await snapshot(page)
  expect(await offScreen(page)).toEqual([])
  expect(after.camera[2]).toBeLessThan(close.camera[2])
  expect(after.camera[2]).toBeCloseTo(await fitZoomFor(page, { w: 900, h: 900 }), 6)
  expect(panelOf(after, ids.notes).rect.slice(2, 4)).toEqual([399, 900])
})

test('framing: panels in full screen and focus are framed by their final ordinary rectangles', async ({ page }) => {
  const ids = await board(page)
  await withTrack(page, ids.music)
  await page.evaluate((id) => (window.__presentation!.commands()! as any).togglePanelFocusView(id), ids.music)
  await page.evaluate((id) => (window.__presentation!.commands()! as any).togglePanelFullScreen(id), ids.notes)
  await settle(page)
  await panBy(page, 0.5); await settle(page)
  await chooseLayout(page, CLASSIC, '16:9'); await expect(picker(page)).toBeHidden(); await settle(page)
  const after = await snapshot(page)
  // Out of full screen and focus, at the slots' sizes, and all on screen.
  expect(after.facts).toEqual({})
  expect(panelOf(after, ids.notes).rect.slice(2, 4)).toEqual([820, 540])
  expect(panelOf(after, ids.music).rect.slice(2, 4)).toEqual([820, 340])
  expect(panelOf(after, ids.images).rect.slice(2, 4)).toEqual([760, 900])
  expect(await offScreen(page)).toEqual([])
  // Framed to the three ordinary rectangles (1600 x 900), not the full-screen one.
  expect(after.camera[2]).toBeGreaterThanOrEqual((await fitZoomFor(page, { w: 1600, h: 900 })) - 1e-9)
})

test('framing: undo puts the panels back and leaves the view; redo restores the recorded arrangement and leaves the view', async ({ page }) => {
  const ids = await board(page)
  const start = await snapshot(page)
  await chooseLayout(page, WRITING_LED, '1:1'); await expect(picker(page)).toBeHidden(); await settle(page)
  const arranged = await snapshot(page)
  expect(arranged.camera).not.toEqual(start.camera)
  await undo(page); await settle(page)
  const undone = await snapshot(page)
  expect(undone.panels).toEqual(start.panels)
  expect(undone.camera).toEqual(arranged.camera)
  await zoomAboutCentre(page, 3); await settle(page)
  const zoomed = await snapshot(page)
  await redo(page); await settle(page)
  const redone = await snapshot(page)
  expect(redone.panels).toEqual(arranged.panels)
  // History replays the records; it does not frame again.
  expect(redone.camera).toEqual(zoomed.camera)
  expect(panelOf(redone, ids.notes).rect.slice(2, 4)).toEqual([399, 900])
})

// =================================================== saving and sharing

async function shareNow(page: Page) {
  const id = createHash("sha256").update(new TextEncoder().encode(`${Math.random()}`)).digest('hex').slice(0, 48)
  let uploaded: Uint8Array | null = null
  await page.route('**/api/boardShares?action=create*', (route) => route.fulfill({ status: 201, contentType: 'application/json', body: JSON.stringify({ id, uploadToken: 't', url: 'https://trial-r2.example.test/staging/a.zip', headers: { 'Content-Type': 'application/zip', 'If-None-Match': '*' } }) }))
  await page.route('https://trial-r2.example.test/staging/a.zip', (route) => { if (route.request().method() === 'PUT') uploaded = new Uint8Array(route.request().postDataBuffer() ?? []); return route.fulfill({ status: route.request().method() === 'OPTIONS' ? 204 : 200, headers: { 'Access-Control-Allow-Origin': new URL(page.url()).origin, 'Access-Control-Allow-Methods': 'PUT', 'Access-Control-Allow-Headers': 'Content-Type, If-None-Match' } }) })
  await page.route('**/api/boardShares?action=complete*', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ id, link: `https://x.test/share/${id}`, expiresAt: Date.now() + 86_400_000 }) }))
  await page.getByRole('button', { name: 'Share', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Share a board' })
  await dialog.getByRole('button', { name: 'Share', exact: true }).click()
  await expect(page.getByLabel('Share link')).toBeVisible()
  await dialog.getByRole('button', { name: 'Close sharing' }).click()
  return { id, archive: uploaded! as Uint8Array }
}
async function receive(browser: Browser, shared: { id: string; archive: Uint8Array }) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 } })
  await standInPlayer(context)
  const sha256 = createHash('sha256').update(shared.archive).digest('hex')
  await context.route('**/api/boardShares?action=resolve*', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ url: 'https://trial-r2.example.test/r.zip', byteLength: shared.archive.length, sha256 }) }))
  await context.route('https://trial-r2.example.test/r.zip', (route) => route.fulfill({ status: 200, contentType: 'application/zip', body: Buffer.from(shared.archive), headers: { 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' } }))
  const page = await context.newPage()
  await page.goto(`/share/${shared.id}`)
  await page.getByRole('button', { name: 'Continue to board' }).click()
  const gotIt = page.getByRole('button', { name: 'Got it' })
  if (await gotIt.isVisible().catch(() => false)) await gotIt.click()
  await waitForCanvas(page); await settle(page, 1500)
  return { context, page }
}

test('saving and sharing: the framed view is saved and reopened; a layout shared at once is shared as arranged, framed for the recipient, and the recipient\'s edits stay theirs', async ({ page, browser }) => {
  const ids = await board(page)
  const extra = await addPanel(page, 'notes', 'Hidden writing')
  await dispatch(page, { kind: 'note.setContent', panelId: ids.notes, content: 'Shared writing' })
  await withTrack(page, ids.music)
  await selectPanel(page, ids.notes)
  await chooseLayout(page, CLASSIC, '1:1'); await expect(picker(page)).toBeHidden(); await settle(page)
  const framed = await snapshot(page)
  await saved(page)
  await page.reload(); await waitForCanvas(page); await settle(page, 1500)
  const reopened = await snapshot(page)
  expect(reopened.camera.map((n) => Math.round(n * 1e6))).toEqual(framed.camera.map((n) => Math.round(n * 1e6)))
  expect(await offScreen(page)).toEqual([])

  // Another layout, then Share at once (no wait for the save).
  await selectPanel(page, ids.notes)
  await chooseLayout(page, WRITING_LED, '16:9'); await expect(picker(page)).toBeHidden()
  const shared = await shareNow(page)
  const sender = await snapshot(page)
  const files = unzipSync(shared.archive)
  const manifestText = strFromU8(files['manifest.json'])
  expect(manifestText).not.toMatch(/writing-led|classic|layout-?preset|"slots"|aspectRatio/)
  const manifest = JSON.parse(manifestText)
  // The sender's framing covers the panels as arranged (Writing-led 16:9: 1760 x 990).
  const region = manifest.presentation.framing.region
  const shown = sender.panels.filter((p) => p.visible).map((p) => p.rect)
  const minX = Math.min(...shown.map((r) => r[0])), minY = Math.min(...shown.map((r) => r[1]))
  const maxX = Math.max(...shown.map((r) => r[0] + r[2])), maxY = Math.max(...shown.map((r) => r[1] + r[3]))
  expect(region.x).toBeLessThanOrEqual(minX + 1); expect(region.y).toBeLessThanOrEqual(minY + 1)
  expect(region.x + region.w).toBeGreaterThanOrEqual(maxX - 1); expect(region.y + region.h).toBeGreaterThanOrEqual(maxY - 1)

  const { context, page: r } = await receive(browser, shared)
  const got = await describeCanvas(r)
  const rMusic = got.panels.find((p) => p.type === 'spotify')!
  const rNotes = got.panels.filter((p) => p.type === 'notes')
  expect(rMusic).toMatchObject({ w: 720, h: 380, visible: true })
  expect(rNotes.find((p) => p.visible)).toMatchObject({ w: 1020, h: 990 })
  expect(rNotes.find((p) => p.visible)!.note?.content).toContain('Shared writing')
  expect(rNotes.find((p) => !p.visible)!.note?.content).toContain('Hidden writing')
  expect(got.panels.find((p) => p.type === 'slideshow')).toMatchObject({ w: 720, h: 590, visible: true })
  expect(await isProtected(r, rMusic.panelId)).toBe(true)
  expect(await offScreen(r)).toEqual([])
  // The recipient's own change, then the same link opened again.
  await dispatch(r, { kind: 'panel.move', panelId: rMusic.panelId, x: 5000, y: 5000 }); await saved(r)
  await r.goto(`/share/${shared.id}`)
  await r.getByRole('button', { name: 'Continue to board' }).click()
  await waitForCanvas(r); await settle(r, 1500)
  const again = (await describeCanvas(r)).panels.find((p) => p.panelId === rMusic.panelId)!
  expect([again.x, again.y]).toEqual([5000, 5000])
  await context.close()
  expect(panelOf(await snapshot(page), ids.music).visible).toBe(true)
  void extra
})

// ======================================================== a choice in progress

test('choice in progress: a panel matched without asking that disappears is not replaced silently; a new candidate does not unsettle a settled slot', async ({ page }) => {
  const ids = await board(page)
  const second = await addPanel(page, 'notes', 'Second writing')
  const otherImages = await addPanel(page, 'slideshow')
  await dispatch(page, { kind: 'panel.remove', panelId: otherImages }); await settle(page)
  await trigger(page).click()
  await card(page, `${CLASSIC}, 16:9`).click()
  await expect(chooser(page)).toBeVisible()
  // What Apply will do with the rest is said.
  await expect(chooser(page)).toContainText('Images:')
  await expect(chooser(page)).toContainText('Music:')
  // Images A is removed and Images D added while the chooser is open.
  await dispatch(page, { kind: 'panel.remove', panelId: ids.images })
  const imagesD = await addPanel(page, 'slideshow'); await settle(page)
  await chooser(page).getByRole('radio', { name: /Second writing/ }).check()
  const before = await snapshot(page)
  await chooser(page).getByRole('button', { name: 'Apply layout' }).click(); await settle(page)
  await expect(chooser(page)).toContainText('The board changed. The Images panel is no longer available.')
  await expect(chooser(page)).toContainText('will be used instead')
  expect(await snapshot(page)).toEqual(before)
  // Applied only on the person's second Apply, with what was said.
  await chooser(page).getByRole('button', { name: 'Apply layout' }).click(); await settle(page)
  await expect(page.locator('.layout-picker')).toHaveCount(0)
  const after = await snapshot(page)
  expect(panelOf(after, imagesD).rect.slice(2, 4)).toEqual([760, 900])
  expect(panelOf(after, second).rect.slice(2, 4)).toEqual([820, 540])
  await undo(page); await settle(page)

  // A second Images panel created while choosing (Music allows only one panel): Images stays the one identified.
  await page.evaluate(() => { (window as any).__spike.editor.selectNone() })
  await dispatch(page, { kind: 'panel.setVisible', panelId: ids.notes, visible: true }); await settle(page)
  await trigger(page).click()
  await card(page, `${CLASSIC}, 16:9`).click()
  await expect(chooser(page)).toBeVisible()
  const newImages = await addPanel(page, 'slideshow'); await settle(page)
  await chooser(page).getByRole('radio', { name: /Second writing/ }).check()
  await chooser(page).getByRole('button', { name: 'Apply layout' }).click(); await settle(page)
  await expect(page.locator('.layout-picker')).toHaveCount(0)
  const kept = await snapshot(page)
  expect(panelOf(kept, imagesD)).toMatchObject({ visible: true })
  expect(panelOf(kept, imagesD).rect.slice(2, 4)).toEqual([760, 900])
  expect(panelOf(kept, newImages).visible).toBe(false)
  expect(panelOf(kept, ids.music).rect.slice(2, 4)).toEqual([820, 340])
})

test('choice in progress: two slots to choose are chosen independently; Apply waits for both; Cancel changes nothing; one undo step', async ({ page }) => {
  const ids = await board(page)
  const images2 = await addPanel(page, 'slideshow')
  const notes2 = await addPanel(page, 'notes', 'Notes two')
  const start = await snapshot(page)
  await trigger(page).click()
  await card(page, `${CLASSIC}, 16:9`).click()
  await expect(chooser(page).getByRole('group')).toHaveCount(2)
  await expect(chooser(page).getByRole('group', { name: 'Choose Images' }).getByRole('radio')).toHaveCount(2)
  // Two image panels with the same words are told apart by a number, not an id.
  await expect(chooser(page).getByRole('group', { name: 'Choose Images' })).toContainText('(1 of 2)')
  await expect(chooser(page).getByRole('group', { name: 'Choose Images' })).toContainText('(2 of 2)')
  await expect(chooser(page)).not.toContainText('panel-')
  await expect(chooser(page)).toContainText('Music:')
  const apply = chooser(page).getByRole('button', { name: 'Apply layout' })
  await chooser(page).getByRole('group', { name: 'Choose Writing' }).getByRole('radio', { name: /Notes two/ }).check()
  await expect(apply).toBeDisabled()
  await chooser(page).getByRole('button', { name: 'Cancel' }).click()
  expect(await snapshot(page)).toEqual(start)
  await card(page, `${CLASSIC}, 16:9`).click()
  await chooser(page).getByRole('group', { name: 'Choose Images' }).getByRole('radio').nth(1).check()
  await expect(apply).toBeDisabled()
  await chooser(page).getByRole('group', { name: 'Choose Writing' }).getByRole('radio', { name: /Notes two/ }).check()
  await apply.click(); await settle(page)
  const after = await snapshot(page)
  expect(panelOf(after, images2).visible).toBe(true)
  expect(panelOf(after, notes2).visible).toBe(true)
  expect(panelOf(after, ids.images).visible).toBe(false)
  expect(panelOf(after, ids.notes).visible).toBe(false)
  await undo(page); await settle(page)
  expect((await snapshot(page)).panels).toEqual(start.panels)
})

test('choice in progress: switching to another board and back discards it; nothing is applied to either board', async ({ page }) => {
  await board(page)
  await addPanel(page, 'notes', 'Second writing')
  const home = (await describeCanvas(page)).board!.name
  await createBoardFromToolbar(page, 'Elsewhere')
  await addPanel(page, 'notes', 'Elsewhere second')
  const elsewhere = await snapshot(page)
  await switchBoard(page, home)
  const homeBefore = await snapshot(page)
  await trigger(page).click()
  await card(page, `${CLASSIC}, 16:9`).click()
  await chooser(page).getByRole('radio', { name: /Second writing/ }).check()
  // Switched with the keyboard, so nothing outside the chooser is pressed.
  await boardPicker(page).focus(); await page.keyboard.press('Enter')
  await page.getByRole('listbox', { name: 'Boards' }).getByRole('option', { name: 'Elsewhere', exact: true }).focus()
  await page.keyboard.press('Enter')
  await expect.poll(async () => (await describeCanvas(page)).board?.name).toBe('Elsewhere')
  await expect(page.locator('.layout-picker')).toHaveCount(0)
  await settle(page)
  const byId = (snap: Snap) => [...snap.panels].sort((a, b) => a.panelId.localeCompare(b.panelId))
  expect(byId(await snapshot(page))).toEqual(byId(elsewhere))
  await switchBoard(page, home); await settle(page)
  await expect(page.locator('.layout-picker')).toHaveCount(0)
  expect(byId(await snapshot(page))).toEqual(byId(homeBefore))
  // Opened again: a fresh choice, nothing remembered.
  await trigger(page).click()
  await card(page, `${CLASSIC}, 16:9`).click()
  await expect(chooser(page).getByRole('radio', { checked: true })).toHaveCount(0)
})

// ================================================================ the picker

test('picker: kept inside the window as it narrows and widens while open, with the chooser open, and after changing ratio; it scrolls when short', async ({ page }) => {
  await board(page)
  await addPanel(page, 'notes', 'Second writing')
  const inside = async () => {
    const box = (await page.locator('.layout-picker').boundingBox())!
    const width = page.viewportSize()!.width
    return box.x >= 0 && box.x + box.width <= width
  }
  await trigger(page).click()
  expect(await inside()).toBe(true)
  await page.setViewportSize({ width: 900, height: 700 }); await settle(page, 300)
  expect(await inside()).toBe(true)
  await page.setViewportSize({ width: 1440, height: 900 }); await settle(page, 300)
  expect(await inside()).toBe(true)
  // Widened again: back where it opens, not left stranded to the left.
  const triggerBox = (await trigger(page).boundingBox())!
  expect(Math.abs((await page.locator('.layout-picker').boundingBox())!.x - triggerBox.x)).toBeLessThan(2)
  await picker(page).getByRole('radio', { name: '1:1' }).click()
  await page.setViewportSize({ width: 820, height: 700 }); await settle(page, 300)
  expect(await inside()).toBe(true)
  await picker(page).getByRole('radio', { name: '16:9' }).click()
  await card(page, `${CLASSIC}, 16:9`).click()
  await expect(chooser(page)).toBeVisible()
  await page.setViewportSize({ width: 760, height: 600 }); await settle(page, 300)
  expect(await inside()).toBe(true)
  await expect(chooser(page).getByRole('button', { name: 'Apply layout' })).toBeInViewport()
  await chooser(page).getByRole('button', { name: 'Cancel' }).click()
  // Short window: the list scrolls and every card can be reached.
  await page.setViewportSize({ width: 1024, height: 420 }); await settle(page, 300)
  const scrolls = await page.locator('.layout-picker').evaluate((el) => el.scrollHeight > el.clientHeight && getComputedStyle(el).overflowY === 'auto')
  expect(scrolls).toBe(true)
  const last = card(page, 'Balanced layout, Images and Music, 16:9')
  await last.focus()
  await expect(last).toBeInViewport()
})

test('picker: a refusal is said once -- in the picker for an ordinary refusal; by the app\'s own warning, with the picker closed, when a change is contained', async ({ page }) => {
  const ids = await board(page)
  // Ordinary refusal (found when the card is chosen): in the picker, no toast.
  await trigger(page).click()
  await page.evaluate((id) => { const e = (window as any).__spike.editor; const s = e.getCurrentPageShapes().find((x: any) => x.props?.panelId === id); e.updateShape({ id: s.id, type: s.type, rotation: 0.3 }) }, ids.notes)
  await card(page, `${CLASSIC}, 16:9`).click(); await settle(page)
  await expect(picker(page).getByRole('status')).toHaveText('A rotated panel cannot be arranged. Straighten it first.')
  await expect(page.locator('.callback-toast')).toHaveCount(0)
  await page.keyboard.press('Escape')
  await page.evaluate((id) => { const e = (window as any).__spike.editor; const s = e.getCurrentPageShapes().find((x: any) => x.props?.panelId === id); e.updateShape({ id: s.id, type: s.type, rotation: 0 }) }, ids.notes)

  // A failure while publishing, contained: the app's warning only.
  await page.evaluate((id) => (window.__presentation!.commands()! as any).togglePanelFullScreen(id), ids.notes); await settle(page)
  await page.evaluate(() => {
    const e = (window as any).__spike.editor
    const remove = e.sideEffects.registerAfterChangeHandler('instance_page_state', (previous: any, next: any) => {
      if (JSON.stringify(previous.meta) !== JSON.stringify(next.meta)) { remove(); throw new Error('injected failure') }
    })
  })
  const before = await snapshot(page)
  await chooseLayout(page, CLASSIC, '16:9'); await settle(page)
  await expect(page.locator('.layout-picker')).toHaveCount(0)
  await expect(page.locator('.callback-toast')).toHaveCount(1)
  await expect(page.locator('.callback-toast')).toContainText('could not be applied, so your panels were left as they were')
  expect((await snapshot(page)).panels).toEqual(before.panels)
  expect((await snapshot(page)).camera).toEqual(before.camera)
})

// ============================================================ the whole path

test('the whole path: apply, edit freely, reveal, apply again, undo and redo, save and reload; content and identities kept; screenshot mode shows the arrangement', async ({ page }) => {
  const ids = await board(page)
  const hidden = await addPanel(page, 'notes', 'Kept aside')
  await dispatch(page, { kind: 'note.setContent', panelId: ids.notes, content: 'First words' })
  await withTrack(page, ids.music)
  await selectPanel(page, ids.notes)
  const contentBefore = Object.fromEntries((await describeCanvas(page)).panels.map((p) => [p.panelId, JSON.stringify(p.config)]))
  await chooseLayout(page, CLASSIC, '16:9'); await expect(picker(page)).toBeHidden(); await settle(page)
  expect(await offScreen(page)).toEqual([])
  expect(panelOf(await snapshot(page), hidden).visible).toBe(false)
  const steps: Snap[] = [await snapshot(page)]
  expect(await isProtected(page, ids.music)).toBe(true)

  // Screenshot mode shows the arrangement as it is, then returns to it.
  await page.getByRole('button', { name: 'Board and panel options' }).click()
  await page.getByRole('menuitem', { name: 'Prepare board for screenshot' }).click()
  await expect(page.locator('.app-chrome')).toBeHidden()
  const cards = await page.evaluate(() => {
    const e = (window as any).__spike.editor
    return e.getCurrentPageShapes().filter((s: any) => s.props?.panelId && s.props.visible).map((s: any) => {
      const shape = document.querySelector(`[data-shape-id="${s.id}"]`)!.getBoundingClientRect()
      return { type: s.props.panel.type, w: Math.round(shape.width), h: Math.round(shape.height) }
    })
  })
  expect(cards.length).toBe(3)
  expect(await isProtected(page, ids.music)).toBe(true)
  await page.keyboard.press('Escape'); await settle(page)
  await expect(page.locator('.app-chrome')).toBeVisible()
  expect((await snapshot(page)).panels).toEqual(steps[0].panels)

  // Ordinary editing, unrestricted.
  await dispatch(page, { kind: 'note.setContent', panelId: ids.notes, content: 'First words, then more' })
  await dispatch(page, { kind: 'panel.move', panelId: ids.images, x: -3000, y: 0 }); await settle(page); steps.push(await snapshot(page))
  await dispatch(page, { kind: 'panel.resize', panelId: ids.music, w: 640, h: 300 }); await settle(page); steps.push(await snapshot(page))
  // A deliberate resize releases Music's protection; a new song keeps the panel's size.
  expect(await isProtected(page, ids.music)).toBe(false)
  await withTrack(page, ids.music, track2); steps.push(await snapshot(page))
  await dispatch(page, { kind: 'panel.setVisible', panelId: hidden, visible: true }); await settle(page); steps.push(await snapshot(page))
  expect(panelOf(steps.at(-1)!, ids.music).rect.slice(2, 4)).toEqual([640, 300])

  // Another layout, with the revealed panel chosen by selecting it.
  await selectPanel(page, hidden)
  await chooseLayout(page, WRITING_LED, '16:9'); await expect(picker(page)).toBeHidden(); await settle(page)
  const second = await snapshot(page)
  expect(panelOf(second, hidden).rect.slice(2, 4)).toEqual([1020, 990])
  expect(panelOf(second, ids.notes).visible).toBe(false)
  expect(await isProtected(page, ids.music)).toBe(true)
  // Undo walks back the layout, then the reveal; redo walks forward.
  await undo(page); await settle(page)
  expect((await snapshot(page)).panels).toEqual(steps.at(-1)!.panels)
  await undo(page); await settle(page)
  expect((await snapshot(page)).panels).toEqual(steps.at(-2)!.panels)
  await redo(page); await redo(page); await settle(page)
  expect((await snapshot(page)).panels).toEqual(second.panels)

  // Saved and reopened as it is; every panel and its content kept.
  await saved(page)
  await page.reload(); await waitForCanvas(page); await settle(page, 1500)
  const byId = (snap: Snap) => snap.panels.map((p) => [p.panelId, p.rect, p.visible] as const).sort((a, b) => a[0].localeCompare(b[0]))
  expect(byId(await snapshot(page))).toEqual(byId(second))
  const described = await describeCanvas(page)
  expect(described.panels.map((p) => p.panelId).sort()).toEqual(Object.keys(contentBefore).sort())
  expect(described.panels.find((p) => p.panelId === ids.notes)!.note?.content).toContain('First words, then more')
  expect(described.panels.find((p) => p.panelId === hidden)!.note?.content).toContain('Kept aside')
  expect(JSON.stringify(described.panels.find((p) => p.panelId === ids.images)!.config)).toBe(contentBefore[ids.images])
  expect((described.panels.find((p) => p.panelId === ids.music)!.config as any).track.uri).toBe(track2.uri)
  expect(await isProtected(page, ids.music)).toBe(true)
  // Nothing about the layout is kept: the picker opens as new, and the board has no layout id.
  const stored = await page.evaluate(() => new Promise<string>((resolve) => {
    const open = indexedDB.open('my-states')
    open.onsuccess = () => { const tx = open.result.transaction(['boards']); const all = tx.objectStore('boards').getAll(); tx.oncomplete = () => { open.result.close(); resolve(JSON.stringify(all.result)) } }
  }))
  expect(stored).not.toMatch(/writing-led|classic|layout-?preset|aspectRatio/)
})

test('Music protection holds through framing, zoom, a resized window, the player and deleting an unrelated panel', async ({ page }) => {
  const ids = await board(page)
  const spare = await addPanel(page, 'notes', 'Spare')
  await withTrack(page, ids.music)
  await selectPanel(page, ids.notes)
  await chooseLayout(page, CLASSIC, '1:1'); await expect(picker(page)).toBeHidden(); await settle(page)
  const arranged = panelOf(await snapshot(page), ids.music).rect
  expect(arranged.slice(2, 4)).toEqual([486, 450])
  await zoomAboutCentre(page, 0.4); await settle(page)
  await page.setViewportSize({ width: 900, height: 640 }); await settle(page, 1000)
  await page.setViewportSize({ width: 1440, height: 900 }); await settle(page, 1000)
  await page.evaluate(() => { const f = document.querySelector('iframe[title="Test player"]') as HTMLIFrameElement; f.focus(); if (document.activeElement === f) window.dispatchEvent(new Event('blur')) })
  for (const s of ['hidden', 'visible']) await page.evaluate((s) => { Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => s }); document.dispatchEvent(new Event('visibilitychange')) }, s)
  await settle(page, 1200)
  await dispatch(page, { kind: 'panel.remove', panelId: spare }); await settle(page, 1000)
  expect(panelOf(await snapshot(page), ids.music).rect).toEqual(arranged)
  expect(await isProtected(page, ids.music)).toBe(true)
})
