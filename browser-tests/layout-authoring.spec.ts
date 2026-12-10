import { expect, test, type Page } from '@playwright/test'
import { describeCanvas, dispatch, openApp } from './helpers'

/**
 * Stage 2B: the development layout authoring tool (Settings > Developer >
 * Layout authoring; development builds only) and the layout catalogue.
 * Extraction reads the canvas records and changes nothing; applying goes
 * through the production arrangement operation.
 */

test.setTimeout(240_000)

const settle = (page: Page, ms = 600) => page.waitForTimeout(ms)
const tool = (page: Page) => page.getByRole('dialog', { name: 'Layout authoring' })

async function standInPlayer(page: Page) {
  await page.route('**/api/spotify/**', (route) => route.fulfill({ json: { items: [] } }))
  await page.route(/https:\/\/(?!open\.spotify\.com\/embed\/iframe-api)[^/]*spotify\.com\//, (route) => route.abort())
  await page.route('https://open.spotify.com/embed/iframe-api/v1', (route) => route.fulfill({ contentType: 'application/javascript', body: `(() => { const api = { createController(element, options, callback) { const frame = document.createElement('iframe'); frame.title = 'Test player'; frame.srcdoc = '<button>Play</button>'; element.replaceWith(frame); callback({ loadEntity() {}, play() {}, pause() {}, resume() {}, togglePlay() {}, addListener() {}, destroy() { frame.remove() } }) } }; if (window.onSpotifyIframeApiReady) window.onSpotifyIframeApiReady(api) })()` }))
}
async function board(page: Page) {
  await standInPlayer(page)
  await openApp(page)
  const { panels } = await describeCanvas(page)
  const of = (type: string) => panels.find((p) => p.type === type)!.panelId
  return { images: of('slideshow'), notes: of('notes'), music: of('spotify') }
}
async function openTool(page: Page) {
  await page.getByRole('button', { name: 'Settings' }).click()
  const settings = page.getByRole('dialog', { name: 'Settings' })
  await settings.getByRole('button', { name: 'Developer' }).click()
  await settings.getByRole('button', { name: 'Open layout authoring' }).click()
  await expect(tool(page)).toBeVisible()
}
const select = (page: Page, panelIds: string[]) => page.evaluate((ids) => {
  const e = (window as any).__spike.editor
  e.setSelectedShapes(e.getCurrentPageShapes().filter((s: any) => ids.includes(s.props?.panelId)).map((s: any) => s.id))
}, panelIds)
const place = async (page: Page, panelId: string, r: [number, number, number, number]) => {
  await dispatch(page, { kind: 'panel.resize', panelId, w: r[2], h: r[3] })
  await dispatch(page, { kind: 'panel.move', panelId, x: r[0], y: r[1] })
}
/** The board as the authoring tool must leave it: records, facts, selection, camera, history depth. */
const state = (page: Page) => page.evaluate(() => {
  const e = (window as any).__spike.editor
  const r = window.__presentation!.restoration.readHere()
  return {
    panels: e.getCurrentPageShapes().filter((s: any) => s.props?.panelId).map((s: any) => [s.props.panelId, s.x, s.y, s.props.w, s.props.h, s.rotation, s.props.visible, s.isLocked, s.props.focusView, s.index]),
    facts: r.status === 'valid' ? r.state : r.status, selection: [...e.getSelectedShapeIds()], camera: [e.getCamera().x, e.getCamera().y, e.getCamera().z],
    undos: e.history.getNumUndos(), redos: e.history.getNumRedos(),
  }
})
const rect = (page: Page, panelId: string) => page.evaluate((id) => { const s = (window as any).__spike.editor.getCurrentPageShapes().find((x: any) => x.props.panelId === id); return { x: s.x, y: s.y, w: s.props.w, h: s.props.h, visible: s.props.visible } }, panelId)
const storedAt = (page: Page) => page.evaluate(() => new Promise<number>((resolve) => { const b = window.myStates!.describe().board!.id; const open = indexedDB.open('my-states'); open.onsuccess = () => { const get = open.result.transaction('boards').objectStore('boards').get(b); get.onsuccess = () => { open.result.close(); resolve(get.result.updatedAt) } } }))

test('extracts the selected panels\' layout exactly, from the records, changing nothing', async ({ page }) => {
  const ids = await board(page)
  await place(page, ids.images, [-890, -390, 700, 900])
  await place(page, ids.notes, [-170, -390, 880, 580])
  await place(page, ids.music, [-170, 210, 880, 300])
  await settle(page, 1200)
  // A second Writing panel, hidden away: selecting both Writing panels is refused, not guessed.
  const second = await (async () => { const known = new Set((await describeCanvas(page)).panels.map((p) => p.panelId)); await dispatch(page, { kind: 'panel.add', type: 'notes' }); return (await describeCanvas(page)).panels.find((p) => !known.has(p.panelId))!.panelId })()
  await dispatch(page, { kind: 'panel.move', panelId: second, x: 2000, y: 2000 })
  await settle(page, 1200)
  await select(page, [ids.music, ids.images, ids.notes])
  const before = await state(page)
  const savedAt = await storedAt(page)
  await openTool(page)
  await expect(tool(page).getByTestId('layout-selected')).toHaveText('Selected: Images, Writing, Music')
  await expect(tool(page).getByTestId('layout-family')).toHaveText('images-writing-music')
  await tool(page).getByLabel('Variant').selectOption('classic')
  await tool(page).getByLabel('Aspect ratio').selectOption('16:9')
  await expect(tool(page).getByTestId('layout-reference')).toHaveText('Reference: 1600 × 900 (ratio 1.7778, exactly 16:9)')
  await expect(tool(page).getByTestId('layout-validation')).toHaveText('Validation: valid — ready for the catalogue')
  await expect(tool(page).getByRole('img', { name: 'Layout preview' }).first()).toBeVisible()
  const json = JSON.parse(await tool(page).getByLabel('Layout JSON').inputValue())
  expect(json).toEqual({
    id: 'images-writing-music-classic-16-9', family: 'images-writing-music', variant: 'classic', aspectRatio: '16:9', status: 'draft',
    reference: { w: 1600, h: 900 },
    slots: [
      { type: 'slideshow', x: 0, y: 0, w: 700, h: 900 },
      { type: 'notes', x: 720, y: 0, w: 880, h: 580 },
      { type: 'spotify', x: 720, y: 600, w: 880, h: 300 },
    ],
  })
  // Geometry and catalogue metadata only: nothing of this board.
  const text = await tool(page).getByLabel('Layout JSON').inputValue()
  for (const id of Object.values(ids)) expect(text).not.toContain(id)
  expect(text).not.toMatch(/board|note-|camera|theme|uri/i)
  // Another ratio: reported, not ready.
  await tool(page).getByLabel('Aspect ratio').selectOption('1:1')
  await expect(tool(page).getByTestId('layout-reference')).toHaveText('Reference: 1600 × 900 (ratio 1.7778, 77.78% from 1:1)')
  await expect(tool(page).getByTestId('layout-validation')).toHaveText('Validation: valid')
  // Download gives the same JSON as a file.
  const downloadPromise = page.waitForEvent('download')
  await tool(page).getByRole('button', { name: 'Download JSON' }).click()
  expect((await downloadPromise).suggestedFilename()).toBe('images-writing-music-classic-1-1.layout.json')
  await select(page, [ids.images, ids.notes, second])
  await expect(tool(page).getByTestId('layout-extraction-problem')).toHaveText('Cannot extract: duplicate-type (2 panels).')
  await select(page, [ids.music, ids.images, ids.notes])
  await tool(page).getByRole('button', { name: 'Close layout authoring' }).click()
  await settle(page, 900)
  // Opening, extracting, choosing, downloading and closing changed nothing, and saved nothing new.
  expect(await state(page)).toEqual(before)
  expect(await storedAt(page)).toBe(savedAt)
})

test('an extracted layout applied again gives back the same sizes and relative positions, placed by the anchor; one undo', async ({ page }) => {
  const ids = await board(page)
  await place(page, ids.images, [100, 50, 600, 700])
  await place(page, ids.notes, [720, 50, 640, 420])
  await place(page, ids.music, [720, 490, 640, 330])
  await settle(page, 1000)
  await select(page, [ids.images, ids.notes, ids.music])
  await openTool(page)
  const json = JSON.parse(await tool(page).getByLabel('Layout JSON').inputValue())
  expect(json.reference).toEqual({ w: 1260, h: 770 })
  await tool(page).getByRole('button', { name: 'Keep to apply' }).click()
  expect(JSON.parse(await tool(page).getByLabel('Layout to apply').inputValue())).toEqual(json)
  // The panels moved and resized elsewhere.
  await place(page, ids.images, [-720, -300, 460, 720])
  await place(page, ids.notes, [-220, -300, 460, 720])
  await place(page, ids.music, [280, -300, 460, 720])
  await settle(page, 800)
  const before = await state(page)
  await select(page, [ids.images, ids.notes, ids.music])
  await tool(page).getByRole('button', { name: 'Apply kept layout to selection' }).click()
  await expect(tool(page).getByTestId('layout-notice')).toHaveText('Applied (published). One undo takes it back.')
  const [i, n, m] = [await rect(page, ids.images), await rect(page, ids.notes), await rect(page, ids.music)]
  expect([i.w, i.h, n.w, n.h, m.w, m.h]).toEqual([600, 700, 640, 420, 640, 330])
  expect([n.x - i.x, n.y - i.y, m.x - i.x, m.y - i.y]).toEqual([620, 0, 620, 440])
  // Placed by the anchor: the shown panels' ordinary bounds (-720..740 x -300..420, centre (10, 60)) keep their centre.
  expect([(i.x + (m.x + m.w)) / 2, (i.y + (i.y + 770)) / 2]).toEqual([10, 60])
  await page.evaluate(() => { (window as any).__spike.editor.undo() }); await settle(page)
  expect((await state(page)).panels).toEqual(before.panels)
})

test('each of the eight catalogue drafts applies to the selected panels: exact sizes, others hidden, Music protected, camera unchanged, one undo', async ({ page }) => {
  const ids = await board(page)
  await dispatch(page, { kind: 'panel.update', panelId: ids.music, config: { track: { id: 't1', uri: 'spotify:track:4uLU6hMCjMI75M1A2tKUQC', name: 'Both Sides Now', artists: 'Joni Mitchell', album: 'Clouds', url: 'https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC', image: null, durationMs: 180000 } } })
  await dispatch(page, { kind: 'panel.add', type: 'video' })
  const video = (await describeCanvas(page)).panels.find((p) => p.type === 'video')!.panelId
  await settle(page, 1500)
  const catalogue = await page.evaluate(async () => (await import(/* @vite-ignore */ '/src/layoutCatalogue.ts' as string)).getLayoutPresets())
  expect(catalogue.length).toBe(8)
  const byType: Record<string, string> = { slideshow: ids.images, notes: ids.notes, spotify: ids.music }
  await openTool(page)
  const start = await state(page)
  for (const entry of catalogue as Array<{ id: string; slots: Array<{ type: string; w: number; h: number }> }>) {
    await select(page, entry.slots.map((slot) => byType[slot.type]))
    await tool(page).getByLabel('Catalogue draft').selectOption(entry.id)
    await tool(page).getByRole('button', { name: 'Apply draft to selection' }).click()
    await expect(tool(page).getByTestId('layout-notice'), entry.id).toHaveText('Applied (published). One undo takes it back.')
    for (const slot of entry.slots) expect(await rect(page, byType[slot.type]), `${entry.id} ${slot.type}`).toMatchObject({ w: slot.w, h: slot.h, visible: true })
    for (const [type, panelId] of [...Object.entries(byType), ['video', video]]) if (!entry.slots.some((slot) => slot.type === type)) expect((await rect(page, panelId)).visible, `${entry.id} ${type}`).toBe(false)
    const musicProtected = await page.evaluate((id) => (window.__presentation!.commands()! as any).isCompositionProtected(id), ids.music)
    expect(musicProtected, entry.id).toBe(entry.slots.some((slot) => slot.type === 'spotify'))
    expect((await state(page)).camera, entry.id).toEqual(start.camera)
    await page.evaluate(() => { (window as any).__spike.editor.undo() }); await settle(page, 400)
    const back = await state(page)
    expect(back.panels, entry.id).toEqual(start.panels)
    expect(back.facts, entry.id).toEqual(start.facts)
  }
})

test('a three-panel draft with only two panels selected: Music\'s slot stays empty, Music is hidden, the definition is unchanged', async ({ page }) => {
  const ids = await board(page)
  const definitionBefore = await page.evaluate(async () => JSON.stringify((await import(/* @vite-ignore */ '/src/layoutCatalogue.ts' as string)).getLayoutPreset('images-writing-music-classic-16-9')))
  await select(page, [ids.images, ids.notes])
  await openTool(page)
  await tool(page).getByLabel('Catalogue draft').selectOption('images-writing-music-classic-16-9')
  await tool(page).getByRole('button', { name: 'Apply draft to selection' }).click()
  await expect(tool(page).getByTestId('layout-notice')).toHaveText('Applied (published). One undo takes it back.')
  const definition = JSON.parse(definitionBefore)
  const slot = (type: string) => definition.slots.find((s: any) => s.type === type)
  const [i, n] = [await rect(page, ids.images), await rect(page, ids.notes)]
  expect([i.w, i.h, n.w, n.h]).toEqual([slot('slideshow').w, slot('slideshow').h, slot('notes').w, slot('notes').h])
  expect([n.x - i.x, n.y - i.y]).toEqual([slot('notes').x - slot('slideshow').x, slot('notes').y - slot('slideshow').y])
  expect((await rect(page, ids.music)).visible).toBe(false)
  expect((await describeCanvas(page)).panels.filter((p) => p.type === 'spotify').length).toBe(1)
  expect(await page.evaluate(async () => JSON.stringify((await import(/* @vite-ignore */ '/src/layoutCatalogue.ts' as string)).getLayoutPreset('images-writing-music-classic-16-9')))).toBe(definitionBefore)
})
