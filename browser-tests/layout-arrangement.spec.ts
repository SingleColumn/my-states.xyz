import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test'
import { strFromU8, unzipSync } from 'fflate'
import { chooseBoardMenuItem, createBoardFromToolbar, describeCanvas, dispatch, openApp, switchBoard, waitForCanvas } from './helpers'

/**
 * Stage 2A: layout arrangements. An explicit choice of panels is placed by a
 * fixed-unit definition and every other panel hidden, as one undo step,
 * through the production operation (App.tsx applyArrangement, reached here
 * through the development-only command hook) and the production planner
 * (arrangement.ts). The definitions are test fixtures, not the catalogue.
 *
 * Spotify's iFrame API is replaced by a blank player (see
 * composition-protection.spec.ts), so Music is deterministic and offline.
 */

test.setTimeout(240_000)

const track = { id: 't1', uri: 'spotify:track:4uLU6hMCjMI75M1A2tKUQC', name: 'Both Sides Now', artists: 'Joni Mitchell', album: 'Clouds', url: 'https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC', image: null, durationMs: 180000 }
const track2 = { ...track, id: 't2', uri: 'spotify:track:2TpxZ7JUBn3uw46aR7qd6V', name: 'River', url: 'https://open.spotify.com/track/2TpxZ7JUBn3uw46aR7qd6V' }

const THREE = {
  id: 'test-three-panel-layout',
  reference: { w: 1600, h: 900 },
  slots: [
    { type: 'slideshow', x: 0, y: 0, w: 700, h: 900 },
    { type: 'notes', x: 720, y: 0, w: 880, h: 580 },
    { type: 'spotify', x: 720, y: 600, w: 880, h: 300 },
  ],
}
const SQUARE = {
  id: 'test-square-two-panel-layout',
  reference: { w: 1000, h: 1000 },
  slots: [
    { type: 'slideshow', x: 0, y: 0, w: 1000, h: 480 },
    { type: 'notes', x: 0, y: 500, w: 1000, h: 500 },
  ],
}

const settle = (page: Page, ms = 700) => page.waitForTimeout(ms)
const saved = (page: Page) => page.waitForTimeout(1000)

async function standInPlayer(target: Page | BrowserContext) {
  await target.route('**/api/spotify/**', (route) => route.fulfill({ json: { items: [] } }))
  await target.route(/https:\/\/(?!open\.spotify\.com\/embed\/iframe-api)[^/]*spotify\.com\//, (route) => route.abort())
  await target.route('https://open.spotify.com/embed/iframe-api/v1', (route) => route.fulfill({
    contentType: 'application/javascript',
    body: `(() => { const api = { createController(element, options, callback) { const frame = document.createElement('iframe'); frame.title = 'Test player'; frame.srcdoc = '<button>Play</button>'; frame.style.border = '0'; element.replaceWith(frame); callback({ loadEntity() {}, play() {}, pause() {}, resume() {}, togglePlay() {}, addListener() {}, destroy() { frame.remove() } }) } }; if (window.onSpotifyIframeApiReady) window.onSpotifyIframeApiReady(api) })()`,
  }))
}
const playerReady = (page: Page) => expect(page.frameLocator('iframe[title="Test player"]').locator('button')).toBeVisible({ timeout: 15000 })

const command = (page: Page, name: string, ...args: unknown[]) => page.evaluate(({ name, args }) => JSON.parse(JSON.stringify((window.__presentation!.commands()! as any)[name](...args) ?? null)), { name, args })
const arrange = (page: Page, definition: unknown, assignment: Record<string, string>) => command(page, 'applyArrangement', definition, assignment)
const undo = (page: Page) => page.evaluate(() => { (window as any).__spike.editor.undo() })
const redo = (page: Page) => page.evaluate(() => { (window as any).__spike.editor.redo() })
const zoomBy = (page: Page, f: number) => page.evaluate((f) => { const e = (window as any).__spike.editor; e.setCamera({ ...e.getCamera(), z: e.getCamera().z * f }) }, f)

type PanelSnap = { panelId: string; type: string; rect: number[]; visible: boolean; locked: boolean; focusView: boolean; index: string; panel: string }
type Snap = { panels: PanelSnap[]; facts: unknown; selection: string[]; camera: number[]; canUndo: boolean; canRedo: boolean }
/** Everything an arrangement may touch, read in one moment: panels in page order, facts, selection, camera, undo depth. */
const snapshot = (page: Page): Promise<Snap> => page.evaluate(() => {
  const e = (window as any).__spike.editor
  const panels = e.getCurrentPageShapes().filter((s: any) => s.props?.panelId).map((s: any) => ({ panelId: s.props.panelId, type: s.props.panel.type, rect: [s.x, s.y, s.props.w, s.props.h, s.rotation], visible: s.props.visible, locked: s.isLocked, focusView: s.props.focusView, index: s.index, panel: JSON.stringify(s.props.panel) }))
  const r = window.__presentation!.restoration.readHere()
  return { panels, facts: r.status === 'valid' ? r.state : r.status, selection: [...e.getSelectedShapeIds()], camera: [e.getCamera().x, e.getCamera().y, e.getCamera().z], canUndo: e.getCanUndo(), canRedo: e.getCanRedo() }
})
const panelOf = (snap: Snap, panelId: string) => snap.panels.find((p) => p.panelId === panelId)!
const isProtected = (page: Page, panelId: string) => page.evaluate((id) => (window.__presentation!.commands()! as any).isCompositionProtected(id), panelId)
const stored = (page: Page) => page.evaluate(() => new Promise<any>((resolve) => {
  const b = window.myStates!.describe().board!.id
  const open = indexedDB.open('my-states')
  open.onsuccess = () => {
    const tx = open.result.transaction(['boards', 'notes'])
    const board = tx.objectStore('boards').get(b)
    const notes = tx.objectStore('notes').getAll()
    tx.oncomplete = () => { open.result.close(); resolve({ board: board.result, notes: notes.result.filter((n: any) => n.boardId === b) }) }
  }
}))
const storedShape = (record: any, panelId: string) => Object.values(record.board.document.store).find((r: any) => r.typeName === 'shape' && r.props?.panelId === panelId) as any
/** The text of the note a Writing panel shows, as storage holds it. */
const noteText = async (page: Page, panelId: string) => {
  const config = JSON.parse(panelOf(await snapshot(page), panelId).panel).config
  await saved(page)
  return (await stored(page)).notes.find((n: any) => n.id === config.activeNoteId)?.content as string | undefined
}

async function board(page: Page) {
  await standInPlayer(page)
  await openApp(page)
  const { panels } = await describeCanvas(page)
  const of = (type: string) => panels.find((p) => p.type === type)!.panelId
  return { images: of('slideshow'), notes: of('notes'), music: of('spotify') }
}
async function addPanel(page: Page, type: 'notes' | 'slideshow' | 'spotify' | 'video') {
  const before = new Set((await describeCanvas(page)).panels.map((p) => p.panelId))
  await dispatch(page, { kind: 'panel.add', type })
  const panelId = (await describeCanvas(page)).panels.find((p) => !before.has(p.panelId))!.panelId
  // A new Writing panel gets its own note, so its text can be told apart.
  if (type === 'notes') await dispatch(page, { kind: 'note.create', panelId })
  return panelId
}
async function withTrack(page: Page, music: string) {
  await dispatch(page, { kind: 'panel.update', panelId: music, config: { track } })
  await playerReady(page); await settle(page, 1200)
}
/** What coming back from Spotify's player looks like to the page (see composition-protection.spec.ts). */
async function returnFromPlayer(page: Page) {
  await page.evaluate(() => { const f = document.querySelector('iframe[title="Test player"]') as HTMLIFrameElement; f.focus(); if (document.activeElement === f) window.dispatchEvent(new Event('blur')) })
  for (const s of ['hidden', 'visible']) await page.evaluate((s) => { Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => s }); document.dispatchEvent(new Event('visibilitychange')) }, s)
  await settle(page, 1200)
}

// --------------------------------------------------------------- scenario A

test('A: every temporary presentation resolved and the board arranged as one step; undo and redo exact; saved and reopened', async ({ page }) => {
  const ids = await board(page)
  const extra = await addPanel(page, 'notes')
  await dispatch(page, { kind: 'note.setContent', panelId: extra, content: 'Nonparticipant text' })
  await withTrack(page, ids.music)
  // Music: made taller by hand, search put away, then focus view.
  await dispatch(page, { kind: 'panel.resize', panelId: ids.music, w: 480, h: 700 }); await settle(page)
  await command(page, 'hideSearch', ids.music); await settle(page, 1500)
  await command(page, 'togglePanelFocusView', ids.music); await settle(page, 1500)
  // Images: focus view, then hidden. Writing: full screen.
  await command(page, 'togglePanelFocusView', ids.images); await settle(page)
  await command(page, 'hidePanel', ids.images); await settle(page)
  await command(page, 'togglePanelFullScreen', ids.notes); await settle(page, 1200)
  await page.evaluate((notes) => { const e = (window as any).__spike.editor; e.setSelectedShapes([e.getCurrentPageShapes().find((x: any) => x.props.panelId === notes).id]) }, ids.notes)
  await saved(page)
  const before = await snapshot(page)
  const storedBefore = (await stored(page)).board.local.presentationRecovery
  expect(Object.keys(before.facts as object).sort()).toEqual(['focus', 'fullScreen', 'searchCollapse'])

  // Planned and published, read in the same moment as the publication.
  const published = await page.evaluate((args) => {
    const outcome = (window.__presentation!.commands()! as any).applyArrangement(args.definition, args.assignment)
    const e = (window as any).__spike.editor
    return { outcome, camera: [e.getCamera().x, e.getCamera().y, e.getCamera().z] }
  }, { definition: THREE, assignment: { slideshow: ids.images, notes: ids.notes, spotify: ids.music } })
  expect(published.outcome).toEqual({ ok: true, reason: 'published' })
  expect(published.camera).toEqual(before.camera)
  await settle(page, 1200)
  const after = await snapshot(page)
  // Anchored on the shown participants' ordinary rectangles: Writing (-220,-300,460,720, given back from full
  // screen) and Music (280,-300,480,700, through focus view and the put-away search): offset (-890, -390).
  expect(panelOf(after, ids.images)).toMatchObject({ rect: [-890, -390, 700, 900, 0], visible: true, locked: false, focusView: false })
  expect(panelOf(after, ids.notes)).toMatchObject({ rect: [-170, -390, 880, 580, 0], visible: true, locked: false, focusView: false })
  expect(panelOf(after, ids.music)).toMatchObject({ rect: [-170, 210, 880, 300, 0], visible: true, locked: false, focusView: false })
  // The second Writing panel: hidden and locked at its own rectangle, its text kept.
  expect(panelOf(after, extra)).toMatchObject({ rect: panelOf(before, extra).rect, visible: false, locked: true })
  expect(await noteText(page, extra)).toContain('Nonparticipant text')
  expect(after.facts).toEqual({})
  expect(after.panels.map((p) => p.panelId).sort()).toEqual(before.panels.map((p) => p.panelId).sort())
  expect(after.panels.map((p) => p.panel)).toEqual(before.panels.map((p) => p.panel))
  expect(after.camera).toEqual(before.camera)
  // Selection: Writing stays selected (it is shown).
  expect(after.selection).toEqual(before.selection)
  // Music: protected composition, not set by hand.
  expect(await isProtected(page, ids.music)).toBe(true)
  await saved(page)
  const storedAfter = (await stored(page)).board.local.presentationRecovery
  expect(storedAfter.facts).toEqual({})
  expect(storedAfter.provenance?.[ids.music]).toBeUndefined()
  expect(storedAfter.composition[ids.music]).toEqual({ current: { x: -170, y: 210, w: 880, h: 300, rotation: 0 } })
  expect(JSON.stringify((await stored(page)).board)).not.toMatch(/test-three-panel-layout|arrangement|preset/)

  // One undo: everything as it was, read in the moment history put it back.
  const undone = await page.evaluate(() => { (window as any).__spike.editor.undo(); return null })
  void undone
  const back = await snapshot(page)
  expect({ ...back, canRedo: true }).toEqual({ ...before, canRedo: true })
  expect(await isProtected(page, ids.music)).toBe(false)
  await settle(page, 1200)
  // Full screen then fits the window again; what it gives back is exact.
  expect((await snapshot(page)).facts).toEqual(before.facts)
  await saved(page)
  expect((await stored(page)).board.local.presentationRecovery).toEqual(storedBefore)
  // One redo: the arrangement again, protected.
  await redo(page); await settle(page, 1200)
  const again = await snapshot(page)
  expect(again.panels).toEqual(after.panels)
  expect(again.facts).toEqual({})
  expect(await isProtected(page, ids.music)).toBe(true)
  await saved(page)
  // Reopened: the same ordinary board, nothing reapplied, no history.
  await page.reload(); await waitForCanvas(page); await playerReady(page); await settle(page, 1500)
  const reopened = await snapshot(page)
  expect(reopened.panels.map(({ panelId, rect, visible, locked, focusView }) => ({ panelId, rect, visible, locked, focusView })).sort((a, b) => a.panelId.localeCompare(b.panelId)))
    .toEqual(after.panels.map(({ panelId, rect, visible, locked, focusView }) => ({ panelId, rect, visible, locked, focusView })).sort((a, b) => a.panelId.localeCompare(b.panelId)))
  expect(reopened.canUndo).toBe(false)
  expect(await isProtected(page, ids.music)).toBe(true)
})

// --------------------------------------------------------------- scenario B

test('B: missing slots stay empty; the other panels keep their slots exactly; one participant works too', async ({ page }) => {
  const ids = await board(page)
  await dispatch(page, { kind: 'panel.remove', panelId: ids.music }); await settle(page)
  const before = await snapshot(page)
  expect(await arrange(page, THREE, { slideshow: ids.images, notes: ids.notes })).toEqual({ ok: true, reason: 'published' })
  const after = await snapshot(page)
  expect(after.panels.length).toBe(before.panels.length)
  expect(after.panels.some((p) => p.type === 'spotify')).toBe(false)
  const images = panelOf(after, ids.images).rect, notes = panelOf(after, ids.notes).rect
  expect([images[2], images[3], notes[2], notes[3]]).toEqual([700, 900, 880, 580])
  expect([notes[0] - images[0], notes[1] - images[1]]).toEqual([720, 0])
  // Anchored on the two: their ordinary bounds -720..240 x -300..420 keep their centre.
  const bounds = [Math.min(images[0], notes[0]), Math.max(images[0] + images[2], notes[0] + notes[2]), Math.min(images[1], notes[1]), Math.max(images[1] + images[3], notes[1] + notes[3])]
  expect([(bounds[0] + bounds[1]) / 2, (bounds[2] + bounds[3]) / 2]).toEqual([-240, 60])
  await undo(page); await settle(page)
  expect((await snapshot(page)).panels).toEqual(before.panels)
  await redo(page); await settle(page)
  expect((await snapshot(page)).panels).toEqual(after.panels)
  // A single participant: its slot only, centred on itself; the others hidden.
  await undo(page); await settle(page)
  expect(await arrange(page, THREE, { notes: ids.notes })).toEqual({ ok: true, reason: 'published' })
  const one = await snapshot(page)
  expect(panelOf(one, ids.notes)).toMatchObject({ rect: [-430, -230, 880, 580, 0], visible: true })
  expect(panelOf(one, ids.images)).toMatchObject({ visible: false, rect: panelOf(before, ids.images).rect })
})

// --------------------------------------------------------------- scenario C

test('C: with several panels of a type, only the assigned instances take part; the others are hidden with their content', async ({ page }) => {
  const ids = await board(page)
  const notes2 = await addPanel(page, 'notes')
  const images2 = await addPanel(page, 'slideshow')
  await dispatch(page, { kind: 'note.setContent', panelId: ids.notes, content: 'First writing' })
  await dispatch(page, { kind: 'note.setContent', panelId: notes2, content: 'Second writing' })
  await settle(page)
  const before = await snapshot(page)
  expect(await arrange(page, SQUARE, { slideshow: images2, notes: notes2 })).toEqual({ ok: true, reason: 'published' })
  const after = await snapshot(page)
  expect(panelOf(after, notes2)).toMatchObject({ visible: true })
  expect(panelOf(after, images2)).toMatchObject({ visible: true })
  for (const id of [ids.notes, ids.images, ids.music]) expect(panelOf(after, id)).toMatchObject({ visible: false, locked: true, rect: panelOf(before, id).rect })
  expect(panelOf(after, notes2).rect.slice(2, 4)).toEqual([1000, 500])
  expect(await noteText(page, notes2)).toContain('Second writing')
  expect(await noteText(page, ids.notes)).toContain('First writing')
  // Shown again by hand: its own content, at its own rectangle.
  expect(await command(page, 'restorePanel', ids.notes)).toMatchObject({ ok: true }); await settle(page)
  expect(panelOf(await snapshot(page), ids.notes)).toMatchObject({ visible: true, rect: panelOf(before, ids.notes).rect })
  expect(await noteText(page, ids.notes)).toContain('First writing')
  await undo(page); await undo(page); await settle(page)
  expect((await snapshot(page)).panels.map(({ panelId, visible, rect }) => ({ panelId, visible, rect }))).toEqual(before.panels.map(({ panelId, visible, rect }) => ({ panelId, visible, rect })))
})

// --------------------------------------------------------------- scenario D

test('D: panels outside the arrangement leave their temporary presentations before hiding, and come back ordinary', async ({ page }) => {
  const ids = await board(page)
  const notes2 = await addPanel(page, 'notes')
  await withTrack(page, ids.music)
  await command(page, 'hideSearch', ids.music); await settle(page, 1500)
  await command(page, 'togglePanelFocusView', ids.music); await settle(page, 1500)
  await command(page, 'togglePanelFocusView', ids.images); await settle(page)
  await dispatch(page, { kind: 'panel.move', panelId: notes2, x: 900, y: 500 }); await settle(page)
  await command(page, 'togglePanelFullScreen', notes2); await settle(page, 1200)
  const before = await snapshot(page)
  const facts = before.facts as any
  const musicOrdinary = { ...facts.focus[ids.music].restore, h: Math.max(facts.focus[ids.music].restore.h, facts.searchCollapse[ids.music].restoreHeight) }
  expect(await arrange(page, THREE, { notes: ids.notes })).toEqual({ ok: true, reason: 'published' })
  const after = await snapshot(page)
  expect(after.facts).toEqual({})
  expect(panelOf(after, notes2)).toMatchObject({ visible: false, locked: true, rect: [900, 500, 460, 720, 0] })
  expect(panelOf(after, ids.music)).toMatchObject({ visible: false, focusView: false, rect: [musicOrdinary.x, musicOrdinary.y, musicOrdinary.w, musicOrdinary.h, 0] })
  expect(panelOf(after, ids.images)).toMatchObject({ visible: false, focusView: false, rect: panelOf(before, ids.images).rect })
  // Shown by hand: each comes back ordinary, at that rectangle.
  for (const id of [notes2, ids.music, ids.images]) { expect(await command(page, 'restorePanel', id)).toMatchObject({ ok: true }); await settle(page) }
  const shown = await snapshot(page)
  expect(panelOf(shown, notes2)).toMatchObject({ visible: true, rect: [900, 500, 460, 720, 0] })
  expect(panelOf(shown, ids.music)).toMatchObject({ visible: true, focusView: false, rect: [musicOrdinary.x, musicOrdinary.y, musicOrdinary.w, musicOrdinary.h, 0] })
  expect(shown.facts).toEqual({})
  // Undo the three shows and the arrangement: the whole chain is back.
  for (let i = 0; i < 4; i++) { await undo(page); await settle(page, 300) }
  const back = await snapshot(page)
  expect(back.facts).toEqual(before.facts)
  for (const id of [notes2, ids.music, ids.images]) expect(panelOf(back, id)).toMatchObject({ focusView: panelOf(before, id).focusView, visible: panelOf(before, id).visible })
})

// --------------------------------------------------------------- scenario E

test('E: arranged Music is protected composition: environment and playing leave it, deliberate changes release it, history and reopening keep the right state', async ({ page }) => {
  const ids = await board(page)
  await withTrack(page, ids.music)
  await saved(page)
  expect(await arrange(page, THREE, { slideshow: ids.images, notes: ids.notes, spotify: ids.music })).toEqual({ ok: true, reason: 'published' })
  await settle(page, 1200)
  const arranged = panelOf(await snapshot(page), ids.music).rect
  expect(await isProtected(page, ids.music)).toBe(true)
  for (const f of [0.6, 1 / 0.6]) { await zoomBy(page, f); await settle(page, 1200) }
  await page.setViewportSize({ width: 1180, height: 760 }); await settle(page, 1200)
  await page.evaluate(() => { const e = (window as any).__spike.editor; const c = e.getCamera(); e.setCamera({ ...c, x: c.x + 90, y: c.y - 40 }) }); await settle(page)
  await returnFromPlayer(page)
  let snap = await snapshot(page)
  expect(panelOf(snap, ids.music).rect).toEqual(arranged)
  expect(snap.facts).toEqual({}) // the search was not put away
  const cut = await page.evaluate((id) => { const e = (window as any).__spike.editor; const s = e.getCurrentPageShapes().find((x: any) => x.props.panelId === id); const el = document.querySelector(`.tl-shape[data-shape-id="${s.id}"]`)!; const f = el.querySelector('iframe')!.getBoundingClientRect(); const b = el.querySelector('.panel-body')!.getBoundingClientRect(); return Math.max(0, Math.round(f.bottom - b.bottom)) }, ids.music)
  expect(cut).toBe(0)
  // Moved: still protected. Hidden and shown: still protected.
  await dispatch(page, { kind: 'panel.move', panelId: ids.music, x: arranged[0] + 40, y: arranged[1] + 20 }); await settle(page)
  expect(await isProtected(page, ids.music)).toBe(true)
  await command(page, 'hidePanel', ids.music); await command(page, 'restorePanel', ids.music); await settle(page, 1200)
  expect(await isProtected(page, ids.music)).toBe(true)
  // The person's own size: released, set by hand. Undo: protected again.
  await dispatch(page, { kind: 'panel.resize', panelId: ids.music, w: 880, h: 360 }); await settle(page)
  expect(await isProtected(page, ids.music)).toBe(false)
  await saved(page)
  expect((await stored(page)).board.local.presentationRecovery.provenance[ids.music]).toMatchObject({ current: { h: 360 } })
  await undo(page); await settle(page)
  expect(await isProtected(page, ids.music)).toBe(true)
  // Another track: still the composition (since R1 a layout's size outlasts
  // the music in it). Undo and redo: protected throughout.
  await dispatch(page, { kind: 'panel.update', panelId: ids.music, config: { track: track2 } }); await settle(page, 1200)
  expect(await isProtected(page, ids.music)).toBe(true)
  expect(panelOf(await snapshot(page), ids.music).rect.slice(2, 4)).toEqual(arranged.slice(2, 4)) // moved earlier; the size is the layout's
  await undo(page); await settle(page)
  expect(await isProtected(page, ids.music)).toBe(true)
  await redo(page); await settle(page)
  expect(await isProtected(page, ids.music)).toBe(true)
  await undo(page); await settle(page)
  // Switching boards and reopening keep it.
  await saved(page)
  const name = (await describeCanvas(page)).board!.name
  page.once('dialog', (d) => void d.accept('Arranged board'))
  await chooseBoardMenuItem(page, 'Rename board')
  await expect.poll(async () => (await describeCanvas(page)).board?.name).toBe('Arranged board')
  void name
  await createBoardFromToolbar(page, 'Elsewhere'); await settle(page)
  await switchBoard(page, 'Arranged board'); await settle(page, 1500)
  expect(await isProtected(page, ids.music)).toBe(true)
  await page.reload(); await waitForCanvas(page); await playerReady(page); await settle(page, 1500)
  expect(await isProtected(page, ids.music)).toBe(true)
  snap = await snapshot(page)
  expect(panelOf(snap, ids.music).rect.slice(2, 4)).toEqual([880, 300])
})

test('E2: after an arrangement, ordinary editing is unrestricted and each step undoes in turn', async ({ page }) => {
  const ids = await board(page)
  await withTrack(page, ids.music)
  const start = await snapshot(page)
  expect(await arrange(page, THREE, { slideshow: ids.images, notes: ids.notes, spotify: ids.music })).toMatchObject({ ok: true })
  const arranged = await snapshot(page)
  await dispatch(page, { kind: 'panel.resize', panelId: ids.music, w: 880, h: 340 }); await settle(page)
  const resized = await snapshot(page)
  await dispatch(page, { kind: 'panel.move', panelId: ids.notes, x: -1000, y: -1000 }); await settle(page)
  expect(panelOf(await snapshot(page), ids.notes).rect.slice(0, 2)).toEqual([-1000, -1000])
  // Nothing pulls the panels back to the layout.
  await zoomBy(page, 0.7); await settle(page, 1200)
  expect(panelOf(await snapshot(page), ids.notes).rect.slice(0, 2)).toEqual([-1000, -1000])
  await undo(page); await settle(page)
  expect((await snapshot(page)).panels.map((p) => p.rect)).toEqual(resized.panels.map((p) => p.rect))
  await undo(page); await settle(page)
  expect((await snapshot(page)).panels.map((p) => p.rect)).toEqual(arranged.panels.map((p) => p.rect))
  expect(await isProtected(page, ids.music)).toBe(true)
  await undo(page); await settle(page)
  expect((await snapshot(page)).panels.map((p) => p.rect)).toEqual(start.panels.map((p) => p.rect))
  expect(await isProtected(page, ids.music)).toBe(false)
})

// --------------------------------------------------------------- scenario F

test.describe('F: Music already at its slot (equal geometry)', () => {
  /**
   * Arranged, then resized by hand and back to the slot's size (protection
   * released; same rectangle). Until R1 a change of music released it; since
   * R1 only a resize does.
   */
  async function releasedAtSlot(page: Page) {
    const ids = await board(page)
    await withTrack(page, ids.music)
    const assignment = { slideshow: ids.images, notes: ids.notes, spotify: ids.music }
    expect(await arrange(page, THREE, assignment)).toMatchObject({ ok: true })
    const slot = panelOf(await snapshot(page), ids.music).rect
    await dispatch(page, { kind: 'panel.resize', panelId: ids.music, w: slot[2] + 40, h: slot[3] + 40 }); await settle(page)
    await dispatch(page, { kind: 'panel.resize', panelId: ids.music, w: slot[2], h: slot[3] }); await settle(page, 1200)
    expect(panelOf(await snapshot(page), ids.music).rect).toEqual(slot)
    expect(await isProtected(page, ids.music)).toBe(false)
    const slotRect = panelOf(await snapshot(page), ids.music).rect
    return { ids, assignment, slotRect }
  }
  const musicRecord = (page: Page, id: string) => page.evaluate((id) => { const e = (window as any).__spike.editor; const s = e.getCurrentPageShapes().find((x: any) => x.props.panelId === id); (window as any).__probeRecord = s; return true }, id)
  const sameRecord = (page: Page, id: string) => page.evaluate((id) => { const e = (window as any).__spike.editor; return e.getCurrentPageShapes().find((x: any) => x.props.panelId === id) === (window as any).__probeRecord }, id)

  for (const change of ['another panel moved', 'a panel shown', 'facts changed'] as const) {
    test(`${change}: the unchanged Music record becomes protected; undo gives it back unprotected, redo protected, and the store follows`, async ({ page }) => {
      const { ids, assignment, slotRect } = await releasedAtSlot(page)
      // Writing moved within the arranged bounds, so the anchor -- and Music's slot -- stay where they are.
      if (change === 'another panel moved') { const w = panelOf(await snapshot(page), ids.notes).rect; await dispatch(page, { kind: 'panel.move', panelId: ids.notes, x: w[0], y: w[1] + 10 }) }
      if (change === 'a panel shown') await command(page, 'hidePanel', ids.images)
      if (change === 'facts changed') await command(page, 'togglePanelFocusView', ids.images)
      await settle(page)
      await musicRecord(page, ids.music)
      expect(await arrange(page, THREE, assignment)).toEqual({ ok: true, reason: 'published' })
      // tldraw kept the very same Music record (its rectangle was already the slot's).
      expect(await sameRecord(page, ids.music)).toBe(true)
      expect(panelOf(await snapshot(page), ids.music).rect).toEqual(slotRect)
      expect(await isProtected(page, ids.music)).toBe(true)
      await saved(page)
      expect((await stored(page)).board.local.presentationRecovery.composition?.[ids.music]).toMatchObject({ current: { w: 880, h: 300 } })
      await undo(page); await settle(page)
      expect(await sameRecord(page, ids.music)).toBe(true)
      expect(await isProtected(page, ids.music)).toBe(false)
      await saved(page)
      expect((await stored(page)).board.local.presentationRecovery.composition?.[ids.music]).toBeUndefined()
      await redo(page); await settle(page)
      expect(await isProtected(page, ids.music)).toBe(true)
      // Later ordinary changes keep it: Writing moved (a witness replaced), then Music moved (a new record).
      await dispatch(page, { kind: 'panel.move', panelId: ids.notes, x: -1300, y: -950 }); await settle(page)
      expect(await isProtected(page, ids.music)).toBe(true)
      await dispatch(page, { kind: 'panel.move', panelId: ids.music, x: slotRect[0] + 30, y: slotRect[1] }); await settle(page)
      expect(await isProtected(page, ids.music)).toBe(true)
      await undo(page); await undo(page); await settle(page)
      expect(await isProtected(page, ids.music)).toBe(true)
      await saved(page)
      await page.reload(); await waitForCanvas(page); await playerReady(page); await settle(page, 1500)
      expect(await isProtected(page, ids.music)).toBe(true)
    })
  }

  test('already protected and already arranged: unchanged, no step; applying the same arrangement again is unchanged too', async ({ page }) => {
    const ids = await board(page)
    await withTrack(page, ids.music)
    const assignment = { slideshow: ids.images, notes: ids.notes, spotify: ids.music }
    expect(await arrange(page, THREE, assignment)).toEqual({ ok: true, reason: 'published' })
    const after = await snapshot(page)
    expect(await arrange(page, THREE, assignment)).toEqual({ ok: true, reason: 'unchanged' })
    expect(await snapshot(page)).toEqual(after)
    expect(await isProtected(page, ids.music)).toBe(true)
    await undo(page); await settle(page)
    expect(await isProtected(page, ids.music)).toBe(false)
  })

  test('nothing but the protection would change: unchanged, no step, and Music stays unprotected (the no-op contract)', async ({ page }) => {
    const { ids, assignment } = await releasedAtSlot(page)
    const before = await snapshot(page)
    expect(await arrange(page, THREE, assignment)).toEqual({ ok: true, reason: 'unchanged' })
    expect(await snapshot(page)).toEqual(before)
    expect(await isProtected(page, ids.music)).toBe(false)
  })

  test('an arrangement undone, then a different step: the abandoned redo cannot protect anything; then a different arrangement', async ({ page }) => {
    const { ids, assignment } = await releasedAtSlot(page)
    await dispatch(page, { kind: 'panel.move', panelId: ids.notes, x: -1200, y: -900 }); await settle(page)
    expect(await arrange(page, THREE, assignment)).toMatchObject({ ok: true })
    await undo(page); await settle(page)
    await dispatch(page, { kind: 'panel.move', panelId: ids.images, x: -1500, y: -900 }); await settle(page)
    expect(await page.evaluate(() => (window as any).__spike.editor.getCanRedo())).toBe(false)
    expect(await isProtected(page, ids.music)).toBe(false)
    // A different arrangement, without Music: Music is hidden, and not made protected.
    expect(await arrange(page, SQUARE, { slideshow: ids.images, notes: ids.notes })).toMatchObject({ ok: true })
    expect(panelOf(await snapshot(page), ids.music)).toMatchObject({ visible: false })
    expect(await isProtected(page, ids.music)).toBe(false)
  })

  // Stage 2B (Part J): the panels whose records witness an equal-geometry establishment can be deleted.
  for (const reload of [false, true]) {
    test(`deleting the witness panels${reload ? ' after a reload' : ''} does not release Music; undo and redo of the deletion keep it right`, async ({ page }) => {
      const { ids, assignment, slotRect } = await releasedAtSlot(page)
      // Images hidden: the arrangement writes only Images (shown again), and leaves Music's record as it was (the shown
      // participants, Writing and Music, already sit at their slots). Images' record is then the only witness.
      await command(page, 'hidePanel', ids.images); await settle(page)
      await musicRecord(page, ids.music)
      expect(await arrange(page, THREE, assignment)).toEqual({ ok: true, reason: 'published' })
      expect(await sameRecord(page, ids.music)).toBe(true)
      expect(await isProtected(page, ids.music)).toBe(true)
      if (reload) { await saved(page); await page.reload(); await waitForCanvas(page); await playerReady(page); await settle(page, 1500) }
      // Delete Images -- the only record the arrangement wrote -- then Writing: unrelated to Music's size or music.
      await command(page, 'deletePanel', ids.images); await settle(page)
      expect(await page.evaluate((id) => !!(window as any).__spike.editor.getCurrentPageShapes().find((x: any) => x.props.panelId === id), ids.images)).toBe(false)
      expect(await isProtected(page, ids.music)).toBe(true)
      await command(page, 'deletePanel', ids.notes); await settle(page)
      expect(await isProtected(page, ids.music)).toBe(true)
      await zoomBy(page, 0.6); await settle(page, 1200)
      await returnFromPlayer(page)
      const after = await snapshot(page)
      expect(panelOf(after, ids.music).rect).toEqual(slotRect)
      expect(after.facts).toEqual({})
      await saved(page)
      expect((await stored(page)).board.local.presentationRecovery.composition?.[ids.music]).toMatchObject({ current: { w: 880, h: 300 } })
      // Undo and redo the deletions: protected throughout.
      for (let i = 0; i < 2; i++) { await undo(page); await settle(page, 400); expect(await isProtected(page, ids.music)).toBe(true) }
      for (let i = 0; i < 2; i++) { await redo(page); await settle(page, 400); expect(await isProtected(page, ids.music)).toBe(true) }
      if (!reload) {
        // Back past the deletions and the arrangement: unprotected, as before it.
        for (let i = 0; i < 3; i++) { await undo(page); await settle(page, 400) }
        expect(await isProtected(page, ids.music)).toBe(false)
        // A different branch: Writing deleted there (an arrangement never wrote that record) changes nothing.
        await command(page, 'deletePanel', ids.notes); await settle(page)
        expect(await isProtected(page, ids.music)).toBe(false)
      }
      // A deliberate change still releases.
      await dispatch(page, { kind: 'panel.resize', panelId: ids.music, w: 880, h: 340 }); await settle(page)
      expect(await isProtected(page, ids.music)).toBe(false)
    })
  }

  test('Music sized by hand to exactly its slot size keeps that mark; it is not added where it was not', async ({ page }) => {
    const ids = await board(page)
    await withTrack(page, ids.music)
    await dispatch(page, { kind: 'panel.resize', panelId: ids.music, w: 880, h: 300 }); await settle(page)
    await saved(page)
    expect((await stored(page)).board.local.presentationRecovery.provenance[ids.music]).toMatchObject({ current: { w: 880, h: 300 } })
    expect(await arrange(page, THREE, { slideshow: ids.images, notes: ids.notes, spotify: ids.music })).toMatchObject({ ok: true })
    await saved(page)
    const recovery = (await stored(page)).board.local.presentationRecovery
    // The same size kept: still the person's size; and now part of the composition.
    expect(recovery.provenance[ids.music]).toMatchObject({ current: { w: 880, h: 300 } })
    expect(recovery.composition[ids.music]).toMatchObject({ current: { w: 880, h: 300 } })
    // Writing was never sized by hand: no mark appears.
    expect(recovery.provenance[ids.notes]).toBeUndefined()
  })
})

// --------------------------------------------------------------- scenario G

test('G: refused arrangements change nothing -- not the board, the facts, protection, the camera, history or storage', async ({ page }) => {
  const ids = await board(page)
  await withTrack(page, ids.music)
  const assignment = { slideshow: ids.images, notes: ids.notes, spotify: ids.music }
  // During a drag: refused as busy, and nothing changes (the drag is cancelled).
  const atRest = await snapshot(page)
  const header = page.locator(`.tl-shape[data-shape-id="${(await page.evaluate((id) => (window as any).__spike.editor.getCurrentPageShapes().find((x: any) => x.props.panelId === id).id, ids.music))}"] .card-header`).first()
  const box = (await header.boundingBox())!
  await page.mouse.move(box.x + 30, box.y + box.height / 2); await page.mouse.down(); await page.mouse.move(box.x + 80, box.y + 40, { steps: 6 })
  expect(await page.evaluate(() => (window as any).__spike.editor.getPath())).toBe('select.translating')
  const duringDrag = await arrange(page, THREE, assignment)
  await page.keyboard.press('Escape'); await page.mouse.up(); await settle(page)
  expect(duringDrag).toMatchObject({ ok: false, reason: 'busy' })
  expect((await snapshot(page)).panels).toEqual(atRest.panels)
  await command(page, 'togglePanelFullScreen', ids.notes); await settle(page, 1200)
  await saved(page)
  const before = await snapshot(page)
  const storedBefore = (await stored(page)).board.updatedAt
  const unchanged = async () => {
    expect(await snapshot(page)).toEqual(before)
    expect(await isProtected(page, ids.music)).toBe(false)
  }
  const withShape = (panelId: string, patch: Record<string, unknown>, run: string) => page.evaluate(({ panelId, patch, run, definition, assignment }) => {
    const e = (window as any).__spike.editor
    const s = e.getCurrentPageShapes().find((x: any) => x.props.panelId === panelId)
    e.run(() => e.store.put([{ ...s, ...patch }]), { history: 'ignore' })
    try { return JSON.parse(JSON.stringify((window.__presentation!.commands()! as any)[run](definition, assignment))) } finally { e.run(() => e.store.put([s]), { history: 'ignore' }) }
  }, { panelId, patch, run, definition: THREE, assignment })
  expect(await withShape(ids.images, { rotation: 0.3 }, 'applyArrangement')).toEqual({ ok: false, reason: 'rotated', panelIds: [ids.images] })
  await unchanged()
  const extra = await addPanel(page, 'video')
  await settle(page)
  const before2 = await snapshot(page)
  expect(await withShape(extra, { isLocked: true }, 'applyArrangement')).toEqual({ ok: false, reason: 'locked', panelIds: [extra] })
  expect(await snapshot(page)).toEqual(before2)
  await dispatch(page, { kind: 'panel.remove', panelId: extra }); await settle(page)
  // An invalid definition, a stale assignment, no participants.
  expect(await arrange(page, { ...THREE, slots: [{ ...THREE.slots[0], w: 100 }] }, assignment)).toEqual({ ok: false, reason: 'invalid-definition', detail: 'slot-below-minimum' })
  expect(await arrange(page, THREE, { ...assignment, notes: 'panel-that-is-gone' })).toEqual({ ok: false, reason: 'missing-panel', panelIds: ['panel-that-is-gone'] })
  expect(await arrange(page, THREE, {})).toEqual({ ok: false, reason: 'no-participants' })
  // Read-only.
  const readOnly = await page.evaluate(({ definition, assignment }) => {
    const e = (window as any).__spike.editor
    e.updateInstanceState({ isReadonly: true })
    try { return JSON.parse(JSON.stringify((window.__presentation!.commands()! as any).applyArrangement(definition, assignment))) } finally { e.updateInstanceState({ isReadonly: false }) }
  }, { definition: THREE, assignment })
  expect(readOnly).toMatchObject({ ok: false })
  expect(await snapshot(page)).toEqual(before)
  // Missing memory: Music in focus view whose remembered rectangle is gone (a reload before Step 5, say).
  await command(page, 'togglePanelFullScreen', ids.notes); await settle(page, 1200)
  await command(page, 'togglePanelFocusView', ids.music); await settle(page, 1500)
  await page.evaluate(() => window.__presentation!.restoration.initialiseHere({}))
  const lost = await snapshot(page)
  expect(await arrange(page, THREE, assignment)).toEqual({ ok: false, reason: 'restore-unavailable', panelIds: [ids.music] })
  expect(await snapshot(page)).toEqual(lost)
  await saved(page)
  expect((await stored(page)).board.updatedAt).toBeGreaterThanOrEqual(storedBefore)
  // A grouped participant (grouping and ungrouping here re-stack the panels, so this comes last).
  const grouped = await page.evaluate(({ images, notes, definition, assignment }) => {
    const e = (window as any).__spike.editor
    const id = (p: string) => e.getCurrentPageShapes().find((x: any) => x.props.panelId === p).id
    e.run(() => e.groupShapes([id(images), id(notes)]), { history: 'ignore' })
    const result = JSON.parse(JSON.stringify((window.__presentation!.commands()! as any).applyArrangement(definition, assignment)))
    e.run(() => e.ungroupShapes([e.getShape(id(images)).parentId]), { history: 'ignore' })
    return result
  }, { images: ids.images, notes: ids.notes, definition: THREE, assignment })
  expect(grouped).toMatchObject({ ok: false, reason: 'nested' })
})

test('G2: an unexpected failure while publishing is contained: the arrangement is not kept, earlier work is, and the next change works', async ({ page }) => {
  const ids = await board(page)
  await dispatch(page, { kind: 'panel.move', panelId: ids.notes, x: -260, y: -280 })
  const before = await snapshot(page)
  await page.evaluate(() => {
    const editor = (window as any).__spike.editor
    const remove = editor.sideEffects.registerAfterChangeHandler('instance_page_state', (_p: any, next: any) => {
      if (next.meta?.myStatesPresentation !== undefined) { remove(); throw new Error('injected failure after the change was recorded') }
    })
  })
  const result = await arrange(page, THREE, { slideshow: ids.images, notes: ids.notes, spotify: ids.music })
  expect(result.ok).toBe(false)
  await settle(page)
  expect((await snapshot(page)).panels).toEqual(before.panels)
  await saved(page)
  // The earlier move is what storage holds; nothing of the arrangement.
  expect(storedShape(await stored(page), ids.notes)).toMatchObject({ x: -260, y: -280 })
  expect(storedShape(await stored(page), ids.images).props.w).not.toBe(700)
  expect(await page.evaluate(() => window.__presentation!.safety().status)).toBe('ok')
  expect(await arrange(page, THREE, { slideshow: ids.images, notes: ids.notes, spotify: ids.music })).toEqual({ ok: true, reason: 'published' })
})

// --------------------------------------------------------------- scenario H

test('H: two different arrangements in turn; undo and redo walk through each recorded result; no layout stays in force', async ({ page }) => {
  const ids = await board(page)
  const start = await snapshot(page)
  expect(await arrange(page, THREE, { slideshow: ids.images, notes: ids.notes, spotify: ids.music })).toMatchObject({ ok: true })
  const first = await snapshot(page)
  expect(panelOf(first, ids.notes).rect.slice(2, 4)).toEqual([880, 580])
  expect(await arrange(page, SQUARE, { slideshow: ids.images, notes: ids.notes })).toMatchObject({ ok: true })
  const second = await snapshot(page)
  expect(panelOf(second, ids.images).rect.slice(2, 4)).toEqual([1000, 480])
  expect(panelOf(second, ids.notes).rect.slice(2, 4)).toEqual([1000, 500])
  expect(panelOf(second, ids.music).visible).toBe(false)
  await undo(page); await settle(page)
  expect((await snapshot(page)).panels).toEqual(first.panels)
  await undo(page); await settle(page)
  expect((await snapshot(page)).panels).toEqual(start.panels)
  await redo(page); await redo(page); await settle(page)
  expect((await snapshot(page)).panels).toEqual(second.panels)
  // Ordinary edits afterwards are not undone by anything.
  await dispatch(page, { kind: 'panel.resize', panelId: ids.images, w: 600, h: 400 }); await settle(page)
  await zoomBy(page, 0.8); await settle(page, 1000)
  expect(panelOf(await snapshot(page), ids.images).rect.slice(2, 4)).toEqual([600, 400])
})

// --------------------------------------------------------------- scenario I

test('I: an arranged board is saved, switched, reopened, exported, duplicated and shared as an ordinary board, with nothing of the layout in it', async ({ page, browser }) => {
  const ids = await board(page)
  const extra = await addPanel(page, 'notes')
  await dispatch(page, { kind: 'note.setContent', panelId: extra, content: 'Hidden writing' })
  await withTrack(page, ids.music)
  page.once('dialog', (d) => void d.accept('Arranged to share'))
  await chooseBoardMenuItem(page, 'Rename board')
  await expect.poll(async () => (await describeCanvas(page)).board?.name).toBe('Arranged to share')
  expect(await arrange(page, THREE, { slideshow: ids.images, notes: ids.notes, spotify: ids.music })).toMatchObject({ ok: true })
  const arranged = await snapshot(page)
  await saved(page)
  const record = await stored(page)
  // All three shown: Images, Writing and Music anchor (-720..740 x -300..420, centre (10, 60)); offset (-790, -390).
  expect(storedShape(record, ids.music)).toMatchObject({ x: -70, y: 210, props: { w: 880, h: 300, visible: true } })
  expect(storedShape(record, extra)).toMatchObject({ isLocked: true, props: { visible: false } })
  expect(record.board.local.presentationRecovery).toMatchObject({ facts: {}, composition: { [ids.music]: { current: { w: 880, h: 300 } } } })
  expect(JSON.stringify(record.board)).not.toMatch(/test-three-panel-layout|arrangement|preset|slots/)
  // Switched away and back; reopened.
  await createBoardFromToolbar(page, 'Another'); await settle(page)
  await switchBoard(page, 'Arranged to share'); await settle(page, 1500)
  const byId = (snap: Snap) => snap.panels.map((p) => [p.panelId, p.rect, p.visible] as const).sort((a, b) => a[0].localeCompare(b[0]))
  expect(byId(await snapshot(page))).toEqual(byId(arranged))
  expect(await isProtected(page, ids.music)).toBe(true)
  // Export: an ordinary archive (as before: no presentation section, no layout).
  const downloadPromise = page.waitForEvent('download')
  await chooseBoardMenuItem(page, 'Export board')
  const download = await downloadPromise
  const exported = unzipSync(new Uint8Array(readFileSync(await download.path())))
  const exportedManifest = strFromU8(exported['manifest.json'])
  expect(exportedManifest).not.toMatch(/test-three-panel-layout|preset|slots|"composition"/)
  // Duplicate: an independent copy with the same panels, its recovery empty as before.
  await chooseBoardMenuItem(page, 'Duplicate board')
  await expect.poll(async () => (await describeCanvas(page)).board?.name).toContain('(copy)')
  const copy = await stored(page)
  expect(JSON.stringify(copy.board)).not.toMatch(/test-three-panel-layout|preset/)
  await switchBoard(page, 'Arranged to share'); await settle(page, 1500)
  // Shared as composed, received in another window.
  const shareId = createHash('sha256').update(new TextEncoder().encode(`${Math.random()}`)).digest('hex').slice(0, 48)
  let uploaded: Uint8Array | null = null
  await page.route('**/api/boardShares?action=create*', (route) => route.fulfill({ status: 201, contentType: 'application/json', body: JSON.stringify({ id: shareId, uploadToken: 't', url: 'https://trial-r2.example.test/staging/a.zip', headers: { 'Content-Type': 'application/zip', 'If-None-Match': '*' } }) }))
  await page.route('https://trial-r2.example.test/staging/a.zip', (route) => { if (route.request().method() === 'PUT') uploaded = new Uint8Array(route.request().postDataBuffer() ?? []); return route.fulfill({ status: route.request().method() === 'OPTIONS' ? 204 : 200, headers: { 'Access-Control-Allow-Origin': new URL(page.url()).origin, 'Access-Control-Allow-Methods': 'PUT', 'Access-Control-Allow-Headers': 'Content-Type, If-None-Match' } }) })
  await page.route('**/api/boardShares?action=complete*', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ id: shareId, link: `https://x.test/share/${shareId}`, expiresAt: Date.now() + 86_400_000 }) }))
  await page.getByRole('button', { name: 'Share', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Share a board' })
  await dialog.getByRole('button', { name: 'Share', exact: true }).click()
  await expect(page.getByLabel('Share link')).toBeVisible()
  await dialog.getByRole('button', { name: 'Close sharing' }).click()
  const files = unzipSync(uploaded!)
  const manifestText = strFromU8(files['manifest.json'])
  expect(manifestText).not.toMatch(/test-three-panel-layout|preset|slots|"composition"/)
  const recipient = await receive(browser, { id: shareId, archive: uploaded! })
  const r = recipient.page
  const got = await describeCanvas(r)
  const rMusic = got.panels.find((p) => p.type === 'spotify')!
  const rNotes = got.panels.filter((p) => p.type === 'notes')
  expect(rMusic).toMatchObject({ w: 880, h: 300, visible: true })
  expect(rNotes.find((p) => !p.visible)?.note?.content).toContain('Hidden writing')
  expect(await isProtected(r, rMusic.panelId)).toBe(true)
  // An independent copy: changing it leaves the sender's board alone.
  await dispatch(r, { kind: 'panel.move', panelId: rMusic.panelId, x: 0, y: 0 }); await settle(r)
  expect(panelOf(await snapshot(page), ids.music).rect.slice(0, 2)).toEqual([-70, 210])
  await recipient.context.close()
})

async function receive(browser: Browser, shared: { id: string; archive: Uint8Array }) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 } })
  await standInPlayer(context)
  const sha256 = createHash('sha256').update(shared.archive).digest('hex')
  await context.route('**/api/boardShares?action=resolve*', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ url: 'https://trial-r2.example.test/r.zip', byteLength: shared.archive.length, sha256 }) }))
  await context.route('https://trial-r2.example.test/r.zip', (route) => route.fulfill({ status: 200, contentType: 'application/zip', body: Buffer.from(shared.archive), headers: { 'Access-Control-Allow-Origin': '*' } }))
  const page = await context.newPage()
  await page.goto(`/share/${shared.id}`)
  await page.getByRole('button', { name: 'Continue to board' }).click()
  const gotIt = page.getByRole('button', { name: 'Got it' })
  if (await gotIt.isVisible().catch(() => false)) await gotIt.click()
  await waitForCanvas(page); await playerReady(page); await settle(page, 1500)
  return { context, page }
}
