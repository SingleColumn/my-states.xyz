import { readFileSync } from 'node:fs'
import { expect, test, type BrowserContext, type Page } from '@playwright/test'
import { strFromU8, unzipSync } from 'fflate'
import { boardPicker, chooseBoardMenuItem, createBoardFromToolbar, describeCanvas, dispatch, openApp, selectPanel, switchBoard, waitForCanvas } from './helpers'

/**
 * Stage 2C: the Layouts picker (src/LayoutPicker.tsx) and panel matching
 * (src/layoutMatching.ts). Everything here goes through the toolbar control
 * a person uses; the arrangement itself is Stage 2A's production operation,
 * covered in depth by layout-arrangement.spec.ts.
 *
 * This is a development build, so the catalogue's drafts are offered. The
 * geometry below is the catalogue's (src/layoutCatalogue.ts) as drafted;
 * a revised draft changes these numbers and nothing else.
 *
 * Spotify's iFrame API is replaced by a blank player (see
 * composition-protection.spec.ts), so Music is deterministic and offline.
 */

test.setTimeout(180_000)

const CLASSIC_16_9 = { slideshow: [0, 0, 760, 900], notes: [780, 0, 820, 540], spotify: [780, 560, 820, 340] } as const
const CLASSIC_1_1 = { slideshow: [0, 0, 900, 435], notes: [0, 450, 399, 450], spotify: [414, 450, 486, 450] } as const
type Slots = Partial<Record<'slideshow' | 'notes' | 'spotify', readonly number[]>>

const settle = (page: Page, ms = 600) => page.waitForTimeout(ms)

async function standInPlayer(target: Page | BrowserContext) {
  await target.route('**/api/spotify/**', (route) => route.fulfill({ json: { items: [] } }))
  await target.route(/https:\/\/(?!open\.spotify\.com\/embed\/iframe-api)[^/]*spotify\.com\//, (route) => route.abort())
  await target.route('https://open.spotify.com/embed/iframe-api/v1', (route) => route.fulfill({
    contentType: 'application/javascript',
    body: `(() => { const api = { createController(element, options, callback) { const frame = document.createElement('iframe'); frame.title = 'Test player'; frame.srcdoc = '<button>Play</button>'; frame.style.border = '0'; element.replaceWith(frame); callback({ loadEntity() {}, play() {}, pause() {}, resume() {}, togglePlay() {}, addListener() {}, destroy() { frame.remove() } }) } }; if (window.onSpotifyIframeApiReady) window.onSpotifyIframeApiReady(api) })()`,
  }))
}

type PanelSnap = { panelId: string; type: string; rect: number[]; visible: boolean }
type Snap = { panels: PanelSnap[]; facts: unknown; selection: string[]; camera: number[]; canUndo: boolean }
/** The board, the facts, selection, camera and undo, read in one moment. */
const snapshot = (page: Page): Promise<Snap> => page.evaluate(() => {
  const e = (window as any).__spike.editor
  const panels = e.getCurrentPageShapes().filter((s: any) => s.props?.panelId).map((s: any) => ({ panelId: s.props.panelId, type: s.props.panel.type, rect: [s.x, s.y, s.props.w, s.props.h, s.rotation], visible: s.props.visible }))
  const r = window.__presentation!.restoration.readHere()
  return { panels, facts: r.status === 'valid' ? r.state : r.status, selection: [...e.getSelectedShapeIds()], camera: [e.getCamera().x, e.getCamera().y, e.getCamera().z], canUndo: e.getCanUndo() }
})
const panelOf = (snap: Snap, panelId: string) => snap.panels.find((p) => p.panelId === panelId)!
const undo = (page: Page) => page.evaluate(() => { (window as any).__spike.editor.undo() })

/** Each placed panel has its slot's size, and they sit relative to one another exactly as their slots do. */
function expectArranged(snap: Snap, assignment: Record<string, string>, slots: Slots) {
  const entries = Object.entries(assignment)
  const [firstType, firstId] = entries[0]
  const origin = panelOf(snap, firstId).rect
  const firstSlot = slots[firstType as keyof Slots]!
  for (const [type, panelId] of entries) {
    const slot = slots[type as keyof Slots]!
    const rect = panelOf(snap, panelId).rect
    expect(rect.slice(2), `${type} size`).toEqual([slot[2], slot[3], 0])
    expect([rect[0] - origin[0], rect[1] - origin[1]], `${type} position`).toEqual([slot[0] - firstSlot[0], slot[1] - firstSlot[1]])
    expect(panelOf(snap, panelId).visible).toBe(true)
  }
}

async function board(page: Page) {
  await standInPlayer(page)
  await openApp(page)
  const { panels } = await describeCanvas(page)
  const of = (type: string) => panels.find((p) => p.type === type)!.panelId
  return { images: of('slideshow'), notes: of('notes'), music: of('spotify') }
}
async function addWriting(page: Page, text: string) {
  const before = new Set((await describeCanvas(page)).panels.map((p) => p.panelId))
  await dispatch(page, { kind: 'panel.add', type: 'notes' })
  const panelId = (await describeCanvas(page)).panels.find((p) => !before.has(p.panelId))!.panelId
  await dispatch(page, { kind: 'note.create', panelId })
  await dispatch(page, { kind: 'note.setContent', panelId, content: text })
  await page.evaluate(() => { (window as any).__spike.editor.selectNone() })
  return panelId
}

const trigger = (page: Page) => page.getByRole('button', { name: 'Layouts', exact: true })
const picker = (page: Page) => page.getByRole('dialog', { name: 'Layouts' })
const chooser = (page: Page) => page.getByRole('dialog', { name: 'Choose panels for the layout' })
const card = (page: Page, name: string) => picker(page).getByRole('button', { name: new RegExp(`^${name.replace(/[+:]/g, (c) => `\\${c}`)}`) })
const classic = (page: Page, ratio = '16:9') => card(page, `Classic layout, Images, Writing and Music, ${ratio}`)
async function openPicker(page: Page) {
  await trigger(page).click()
  await expect(picker(page)).toBeVisible()
}

// --------------------------------------------------------------- scenario A

test('A: one of each: the layout is applied at once as one undo step; a result already on screen leaves the view; choosing it again is quiet', async ({ page }) => {
  const ids = await board(page)
  // Zoomed out far enough that the arranged panels are on screen where they land.
  await page.evaluate(() => { const e = (window as any).__spike.editor; e.zoomOut(e.getViewportScreenCenter(), { immediate: true }); e.zoomOut(e.getViewportScreenCenter(), { immediate: true }) })
  await settle(page)
  const before = await snapshot(page)
  await openPicker(page)
  // Every layout offered, all approved (owner, 2026-12-10), so none carries a Draft label; 16:9 first.
  await expect(picker(page).getByRole('radio', { name: '16:9' })).toHaveAttribute('aria-checked', 'true')
  await expect(picker(page).getByRole('button', { name: /layout,/ })).toHaveCount(4)
  await expect(picker(page).getByText('Draft')).toHaveCount(0)
  await expect(picker(page)).toContainText('Other panels are hidden, not deleted.')
  await classic(page).click()
  await expect(picker(page)).toBeHidden()
  await settle(page)
  const after = await snapshot(page)
  expectArranged(after, { slideshow: ids.images, notes: ids.notes, spotify: ids.music }, CLASSIC_16_9)
  expect(after.camera).toEqual(before.camera)
  // Chosen again: already arranged, nothing changes and no step is added.
  await openPicker(page)
  await classic(page).click()
  await expect(picker(page)).toBeHidden()
  await settle(page)
  expect((await snapshot(page)).panels).toEqual(after.panels)
  await undo(page); await settle(page)
  expect((await snapshot(page)).panels).toEqual(before.panels)
})

// ------------------------------------------------- the result on screen

/** Each shown panel's rectangle on screen, against the window below the toolbar. */
const offScreen = (page: Page) => page.evaluate(() => {
  const chromeBottom = document.querySelector('.app-chrome')!.getBoundingClientRect().bottom
  const e = (window as any).__spike.editor
  const shown = e.getCurrentPageShapes().filter((s: any) => s.props?.panelId && s.props.visible)
  return shown.flatMap((s: any) => {
    const r = document.querySelector(`[data-shape-id="${s.id}"]`)!.getBoundingClientRect()
    const cut = r.top < chromeBottom - 1 || r.left < -1 || r.right > window.innerWidth + 1 || r.bottom > window.innerHeight + 1
    return cut ? [`${s.props.panel.type} ${Math.round(r.left)},${Math.round(r.top)},${Math.round(r.right)},${Math.round(r.bottom)} (window ${window.innerWidth}x${window.innerHeight}, toolbar ${Math.round(chromeBottom)})`] : []
  })
})

const LAYOUT_CARDS = [
  ['16:9', 'Classic layout, Images, Writing and Music'], ['16:9', 'Writing-led layout, Images, Writing and Music'],
  ['16:9', 'Balanced layout, Images and Writing'], ['16:9', 'Balanced layout, Images and Music'],
  ['1:1', 'Classic layout, Images, Writing and Music'], ['1:1', 'Writing-led layout, Images, Writing and Music'],
  ['1:1', 'Balanced layout, Images and Writing'], ['1:1', 'Balanced layout, Images and Music'],
] as const
for (const size of [{ width: 1440, height: 900 }, { width: 1024, height: 768 }]) {
  for (const [ratio, name] of LAYOUT_CARDS) {
    test(`on screen: ${name}, ${ratio}, from a newly opened board at ${size.width}x${size.height}`, async ({ page }) => {
      await page.setViewportSize(size)
      await board(page)
      const before = await snapshot(page)
      await openPicker(page)
      if (ratio === '1:1') await picker(page).getByRole('radio', { name: '1:1' }).click()
      await card(page, `${name}, ${ratio}`).click()
      await expect(picker(page)).toBeHidden(); await settle(page)
      expect(await offScreen(page)).toEqual([])
      const after = await snapshot(page)
      // Brought into view without magnifying.
      expect(after.camera[2]).toBeLessThanOrEqual(before.camera[2])
      // Undo puts the panels back and leaves the view where it now is.
      await undo(page); await settle(page)
      const undone = await snapshot(page)
      expect(undone.panels).toEqual(before.panels)
      expect(undone.camera).toEqual(after.camera)
    })
  }
}

test('on screen: zoomed far out with the panels pushed past the edge, the layout is panned into view, not magnified', async ({ page }) => {
  await board(page)
  await page.evaluate(() => {
    const e = (window as any).__spike.editor
    for (let i = 0; i < 3; i++) e.zoomOut(e.getViewportScreenCenter(), { immediate: true })
    const c = e.getCamera()
    // Half a window to the right: the panels now run off the right edge.
    e.setCamera({ ...c, x: c.x + (window.innerWidth / 2) / c.z }, { immediate: true })
  })
  await settle(page)
  expect(await offScreen(page)).not.toEqual([])
  const before = await snapshot(page)
  await openPicker(page)
  await card(page, 'Balanced layout, Images and Music, 16:9').click()
  await expect(picker(page)).toBeHidden(); await settle(page)
  expect(await offScreen(page)).toEqual([])
  const after = await snapshot(page)
  expect(after.camera[2]).toBeCloseTo(before.camera[2], 6)
  expect(after.camera.slice(0, 2)).not.toEqual(before.camera.slice(0, 2))
})

// --------------------------------------------------------------- scenario B

test('B: two Writing panels: the selected one is used; with none selected the person chooses; Cancel changes nothing', async ({ page }) => {
  const ids = await board(page)
  const second = await addWriting(page, '# Morning pages\nSome text')
  // Selected: used without asking.
  await selectPanel(page, second)
  await openPicker(page)
  await classic(page).click()
  await expect(picker(page)).toBeHidden()
  await settle(page)
  let snap = await snapshot(page)
  expectArranged(snap, { slideshow: ids.images, notes: second, spotify: ids.music }, CLASSIC_16_9)
  expect(panelOf(snap, ids.notes).visible).toBe(false)
  await undo(page); await settle(page)
  await page.evaluate(() => { (window as any).__spike.editor.selectNone() })

  // Nothing selected: the card says a choice is needed; the chooser lists both, by their own words.
  const before = await snapshot(page)
  await openPicker(page)
  await expect(classic(page)).toHaveAccessibleName(/Choose which Writing panel/)
  await classic(page).click()
  await expect(chooser(page)).toBeVisible()
  const options = chooser(page).getByRole('radio')
  await expect(options).toHaveCount(2)
  await expect(chooser(page).getByRole('group', { name: 'Choose Writing' })).toContainText('Morning pages')
  await expect(chooser(page).getByRole('button', { name: 'Apply layout' })).toBeDisabled()
  // Only the ambiguous slot is asked about.
  await expect(chooser(page).getByRole('group')).toHaveCount(1)
  await chooser(page).getByRole('button', { name: 'Cancel' }).click()
  await expect(chooser(page)).toBeHidden()
  await expect(picker(page)).toBeVisible()
  expect(await snapshot(page)).toEqual(before)

  // Chosen: applied in one step with the chosen panel; the other hidden, not deleted.
  await classic(page).click()
  await chooser(page).getByRole('radio', { name: /Morning pages/ }).check()
  await chooser(page).getByRole('button', { name: 'Apply layout' }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await settle(page)
  snap = await snapshot(page)
  expectArranged(snap, { slideshow: ids.images, notes: second, spotify: ids.music }, CLASSIC_16_9)
  expect(panelOf(snap, ids.notes).visible).toBe(false)
  expect((await describeCanvas(page)).panels.find((p) => p.panelId === ids.notes)).toBeTruthy()
  await undo(page); await settle(page)
  expect((await snapshot(page)).panels).toEqual(before.panels)
})

// --------------------------------------------------------------- scenario C

test('C: hidden panels take part like shown ones: a hidden sole candidate is shown and placed; the chooser says which are hidden', async ({ page }) => {
  const ids = await board(page)
  await dispatch(page, { kind: 'panel.setVisible', panelId: ids.images, visible: false }); await settle(page)
  await openPicker(page)
  await expect(classic(page)).not.toHaveAccessibleName(/empty|Choose/)
  await classic(page).click()
  await expect(picker(page)).toBeHidden(); await settle(page)
  expectArranged(await snapshot(page), { slideshow: ids.images, notes: ids.notes, spotify: ids.music }, CLASSIC_16_9)
  // A hidden and a shown Writing panel: neither is preferred; the chooser labels them.
  const second = await addWriting(page, 'Hidden draft')
  await dispatch(page, { kind: 'panel.setVisible', panelId: second, visible: false }); await settle(page)
  await openPicker(page)
  await classic(page).click()
  const hiddenOption = chooser(page).locator('label').filter({ hasText: 'Hidden draft' })
  await expect(hiddenOption).toContainText('Hidden')
  await expect(chooser(page).locator('label').filter({ hasNotText: 'Hidden draft' })).toContainText('Shown')
  await hiddenOption.getByRole('radio').check()
  await chooser(page).getByRole('button', { name: 'Apply layout' }).click(); await settle(page)
  const snap = await snapshot(page)
  expectArranged(snap, { slideshow: ids.images, notes: second, spotify: ids.music }, CLASSIC_16_9)
  expect(panelOf(snap, ids.notes).visible).toBe(false)
})

// --------------------------------------------------------------- scenario D

test('D: a missing panel leaves its slot empty, said on the card; a board with none of a layout\'s panels cannot use it', async ({ page }) => {
  const ids = await board(page)
  await dispatch(page, { kind: 'panel.remove', panelId: ids.music }); await settle(page)
  await openPicker(page)
  await expect(classic(page)).toContainText('Music slot will be empty')
  await expect(classic(page).locator('.layout-thumb-slot.is-spotify.is-empty')).toHaveCount(1)
  await expect(card(page, 'Balanced layout, Images and Writing, 16:9')).not.toContainText('empty')
  await classic(page).click()
  await expect(picker(page)).toBeHidden(); await settle(page)
  expectArranged(await snapshot(page), { slideshow: ids.images, notes: ids.notes }, CLASSIC_16_9)

  // Only a Video panel: no layout has a place for it.
  await createBoardFromToolbar(page, 'Video only')
  for (const p of (await describeCanvas(page)).panels) await dispatch(page, { kind: 'panel.remove', panelId: p.panelId })
  await dispatch(page, { kind: 'panel.add', type: 'video' }); await settle(page)
  const before = await snapshot(page)
  await openPicker(page)
  await expect(classic(page)).toHaveAttribute('aria-disabled', 'true')
  await expect(classic(page)).toContainText('No panels for this layout')
  await classic(page).click({ force: true }); await settle(page)
  await expect(picker(page)).toBeVisible()
  expect(await snapshot(page)).toEqual(before)
})

// --------------------------------------------------------------- scenario E

test('E: a layout that cannot be applied says why and changes nothing; a board that cannot be changed offers no layouts', async ({ page }) => {
  const ids = await board(page)
  await page.evaluate((id) => { const e = (window as any).__spike.editor; const s = e.getCurrentPageShapes().find((x: any) => x.props?.panelId === id); e.updateShape({ id: s.id, type: s.type, rotation: 0.2 }) }, ids.notes)
  await settle(page)
  const before = await snapshot(page)
  await openPicker(page)
  await expect(classic(page)).toHaveAttribute('aria-disabled', 'true')
  await expect(classic(page)).toContainText('A rotated panel cannot be arranged. Straighten it first.')
  // No reason code is shown to the person (codes are lower-case and hyphenated).
  await expect(picker(page)).not.toContainText(/[a-z]+-[a-z]+/)
  await classic(page).click({ force: true }); await settle(page)
  expect(await snapshot(page)).toEqual(before)
  // A layout without Writing is still offered.
  await expect(card(page, 'Balanced layout, Images and Music, 16:9')).not.toHaveAttribute('aria-disabled', 'true')
  await page.keyboard.press('Escape')

  // Read-only: the control is there but cannot be used.
  await page.evaluate(() => { (window as any).__spike.editor.updateInstanceState({ isReadonly: true }) })
  await expect(trigger(page)).toBeDisabled()
  await page.evaluate(() => { (window as any).__spike.editor.updateInstanceState({ isReadonly: false }) })
  await expect(trigger(page)).toBeEnabled()

  // Not offered in Editor mode.
  await page.getByRole('group', { name: 'View' }).getByRole('button', { name: 'Editor' }).click(); await settle(page)
  await expect(trigger(page)).toHaveCount(0)
  await page.getByRole('group', { name: 'View' }).getByRole('button', { name: 'Canvas' }).click(); await settle(page)
  await expect(trigger(page)).toBeVisible()
})

// --------------------------------------------------------------- scenario F

test('F: choices are checked again at Apply: a chosen panel gone is said, never replaced; another board discards everything', async ({ page }) => {
  const ids = await board(page)
  const second = await addWriting(page, 'Second writing')
  const third = await addWriting(page, 'Third writing')
  await openPicker(page)
  await classic(page).click()
  await chooser(page).getByRole('radio', { name: /Second writing/ }).check()
  // Removed while the chooser is open (another tab or an agent could do this).
  await dispatch(page, { kind: 'panel.remove', panelId: second }); await settle(page)
  const before = await snapshot(page)
  await chooser(page).getByRole('button', { name: 'Apply layout' }).click(); await settle(page)
  await expect(chooser(page)).toContainText('The Writing panel you chose is no longer available. Choose Writing again.')
  expect(await snapshot(page)).toEqual(before)
  // The list is now the board's: two options, nothing chosen.
  await expect(chooser(page).getByRole('radio')).toHaveCount(2)
  await expect(chooser(page).getByRole('button', { name: 'Apply layout' })).toBeDisabled()
  await chooser(page).getByRole('radio', { name: /Third writing/ }).check()
  await chooser(page).getByRole('button', { name: 'Apply layout' }).click(); await settle(page)
  expectArranged(await snapshot(page), { slideshow: ids.images, notes: third, spotify: ids.music }, CLASSIC_16_9)

  // Another board while choosing: the chooser goes, and nothing is applied there.
  await createBoardFromToolbar(page, 'Other board')
  await addWriting(page, 'Other second')
  await switchBoard(page, 'A new board')
  await openPicker(page)
  await dispatch(page, { kind: 'panel.setVisible', panelId: ids.notes, visible: true }); await settle(page)
  await classic(page).click()
  await expect(chooser(page)).toBeVisible()
  // Switched with the keyboard, so nothing outside the chooser is pressed.
  await boardPicker(page).focus()
  await page.keyboard.press('Enter')
  const option = page.getByRole('listbox', { name: 'Boards' }).getByRole('option', { name: 'Other board', exact: true })
  await option.focus(); await page.keyboard.press('Enter')
  await expect.poll(async () => (await describeCanvas(page)).board?.name).toBe('Other board')
  await expect(page.locator('.layout-picker')).toHaveCount(0)
  const other = await snapshot(page)
  await settle(page, 800)
  expect(await snapshot(page)).toEqual(other)
})

// --------------------------------------------------------------- scenario G

test('G: the ratio toggle shows one ratio at a time; a square layout applies its own geometry; the chosen ratio is kept while the page is open', async ({ page }) => {
  const ids = await board(page)
  await openPicker(page)
  await expect(picker(page).getByRole('button', { name: /, 1:1/ })).toHaveCount(0)
  await picker(page).getByRole('radio', { name: '1:1' }).click()
  await expect(picker(page).getByRole('radio', { name: '1:1' })).toHaveAttribute('aria-checked', 'true')
  await expect(picker(page).getByRole('button', { name: /, 16:9/ })).toHaveCount(0)
  await expect(picker(page).getByRole('button', { name: /, 1:1/ })).toHaveCount(5)
  // Families in order; each family's square schematic drawn at its own ratio.
  await expect(picker(page).getByRole('heading')).toHaveText(['Images, Writing and Music', 'Images and Writing', 'Images and Music'])
  await expect(classic(page, '1:1').locator('svg.layout-thumb')).toHaveAttribute('viewBox', '0 0 900 900')
  await classic(page, '1:1').click()
  await expect(picker(page)).toBeHidden(); await settle(page)
  expectArranged(await snapshot(page), { slideshow: ids.images, notes: ids.notes, spotify: ids.music }, CLASSIC_1_1)
  // Opened again, and after a second layout: still square, with no need to choose it again.
  await openPicker(page)
  await expect(picker(page).getByRole('radio', { name: '1:1' })).toHaveAttribute('aria-checked', 'true')
  await card(page, 'Writing-led layout, Images, Writing and Music, 1:1').click()
  await expect(picker(page)).toBeHidden(); await settle(page)
  // Through Editor mode and back (the control leaves and returns).
  await page.getByRole('group', { name: 'View' }).getByRole('button', { name: 'Editor' }).click(); await settle(page)
  await page.getByRole('group', { name: 'View' }).getByRole('button', { name: 'Canvas' }).click(); await settle(page)
  await openPicker(page)
  await expect(picker(page).getByRole('radio', { name: '1:1' })).toHaveAttribute('aria-checked', 'true')
  // Changed back: that is remembered too.
  await picker(page).getByRole('radio', { name: '16:9' }).click()
  await page.keyboard.press('Escape')
  await openPicker(page)
  await expect(picker(page).getByRole('radio', { name: '16:9' })).toHaveAttribute('aria-checked', 'true')
})

// --------------------------------------------------------------- scenario H

test('H: after a layout, ordinary editing is unrestricted; another layout follows; undo walks back each step', async ({ page }) => {
  const ids = await board(page)
  const start = await snapshot(page)
  await openPicker(page); await classic(page).click(); await settle(page)
  const first = await snapshot(page)
  await dispatch(page, { kind: 'panel.resize', panelId: ids.notes, w: 600, h: 400 })
  await dispatch(page, { kind: 'panel.move', panelId: ids.images, x: -2000, y: -2000 }); await settle(page)
  const edited = await snapshot(page)
  expect(panelOf(edited, ids.notes).rect.slice(2, 4)).toEqual([600, 400])
  await openPicker(page)
  await card(page, 'Writing-led layout, Images, Writing and Music, 16:9').click(); await settle(page)
  const second = await snapshot(page)
  expect(panelOf(second, ids.notes).rect.slice(2, 4)).toEqual([1020, 990])
  await undo(page); await settle(page)
  expect((await snapshot(page)).panels).toEqual(edited.panels)
  await undo(page); await undo(page); await settle(page)
  expect((await snapshot(page)).panels).toEqual(first.panels)
  await undo(page); await settle(page)
  expect((await snapshot(page)).panels).toEqual(start.panels)
})

// --------------------------------------------------------------- scenario I

test('I: an arranged board is saved and reopened as it is, and exported as an ordinary board; nothing of the picker is kept', async ({ page }) => {
  const ids = await board(page)
  const second = await addWriting(page, 'Second writing')
  await openPicker(page)
  await picker(page).getByRole('radio', { name: '1:1' }).click()
  await classic(page, '1:1').click()
  await chooser(page).getByRole('radio', { name: /Second writing/ }).check()
  await chooser(page).getByRole('button', { name: 'Apply layout' }).click(); await settle(page, 1500)
  const arranged = await snapshot(page)
  await page.reload()
  await waitForCanvas(page)
  await settle(page, 1200)
  const byId = (snap: Snap) => snap.panels.map((p) => [p.panelId, p.rect, p.visible] as const).sort((a, b) => a[0].localeCompare(b[0]))
  expect(byId(await snapshot(page))).toEqual(byId(arranged))
  // Nothing of the picker is stored: no layout id, ratio or choice.
  const stored = await page.evaluate(() => new Promise<string>((resolve) => {
    const open = indexedDB.open('my-states')
    open.onsuccess = () => {
      const tx = open.result.transaction(['boards'])
      const all = tx.objectStore('boards').getAll()
      tx.oncomplete = () => { open.result.close(); resolve(JSON.stringify(all.result)) }
    }
  }))
  expect(stored).not.toMatch(/classic|writing-led|balanced|layout-?preset|aspectRatio|"1:1"/)
  // All of local storage but the analytics library's own entries (keys "ph_..."):
  // those hold the person properties the app reports, among them layout_mode
  // (Canvas or Editor view), which is not the picker's.
  const local = await page.evaluate(() => Object.fromEntries(Object.entries({ ...localStorage }).filter(([key]) => !key.startsWith('ph_'))))
  expect(Object.keys(local).length).toBeGreaterThan(0)
  expect(JSON.stringify(local)).not.toMatch(/classic|layout|1:1/i)
  const downloadPromise = page.waitForEvent('download')
  await chooseBoardMenuItem(page, 'Export board')
  const files = unzipSync(new Uint8Array(readFileSync(await (await downloadPromise).path())))
  expect(strFromU8(files['manifest.json'])).not.toMatch(/classic|writing-led|layout-?preset|aspectRatio/)
  // The ratio is kept only while the page is open: after the reload the picker starts at 16:9 (square was used above).
  await openPicker(page)
  await expect(picker(page).getByRole('radio', { name: '16:9' })).toHaveAttribute('aria-checked', 'true')
  expect(panelOf(arranged, ids.notes).visible).toBe(false)
  expect(panelOf(arranged, second).visible).toBe(true)
})

// --------------------------------------------------------------- scenario J

test('J: keyboard: open, move between ratios and cards, choose and apply; Escape closes without touching the canvas; focus returns', async ({ page }) => {
  const ids = await board(page)
  await selectPanel(page, ids.notes)
  const selected = (await snapshot(page)).selection
  await trigger(page).focus()
  await page.keyboard.press('Enter')
  await expect(picker(page)).toBeVisible()
  // Focus starts on the chosen ratio.
  await expect(picker(page).getByRole('radio', { name: '16:9' })).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(picker(page)).toBeHidden()
  await expect(trigger(page)).toBeFocused()
  // Escape went to the picker only: the selection is as it was.
  expect((await snapshot(page)).selection).toEqual(selected)

  // Two Writing panels; selection cleared so a choice is needed.
  const second = await addWriting(page, 'Keyboard writing')
  await trigger(page).focus(); await page.keyboard.press('Enter')
  await classic(page).focus(); await page.keyboard.press('Enter')
  await expect(chooser(page)).toBeVisible()
  // Focus is in the chooser, on the first option; arrows move between options.
  await expect(chooser(page).getByRole('radio').first()).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await expect(chooser(page).getByRole('radio', { name: /Keyboard writing/ })).toBeChecked()
  // Escape in the chooser goes back to the layouts, not out of the picker.
  await page.keyboard.press('Escape')
  await expect(chooser(page)).toBeHidden()
  await expect(picker(page)).toBeVisible()
  await classic(page).focus(); await page.keyboard.press('Enter')
  await page.keyboard.press('ArrowDown')
  await chooser(page).getByRole('button', { name: 'Apply layout' }).focus()
  await page.keyboard.press('Enter'); await settle(page)
  await expect(page.locator('.layout-picker')).toHaveCount(0)
  expectArranged(await snapshot(page), { slideshow: ids.images, notes: second, spotify: ids.music }, CLASSIC_16_9)
  // Every card has a name that says what it is.
  await trigger(page).click()
  for (const name of await picker(page).getByRole('button', { name: /layout,/ }).evaluateAll((els) => els.map((el) => el.getAttribute('aria-label')))) {
    expect(name).toMatch(/^(Classic|Writing-led|Balanced) layout, Images( and|,) .+, (16:9|1:1)(, draft)?/)
  }
})

test('on a narrow window the picker stays inside it', async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 640 })
  await board(page)
  await openPicker(page)
  const box = (await picker(page).boundingBox())!
  expect(box.x).toBeGreaterThanOrEqual(0)
  expect(box.x + box.width).toBeLessThanOrEqual(900)
})

test('the Layouts control is not shown in screenshot mode', async ({ page }) => {
  await board(page)
  await expect(trigger(page)).toBeVisible()
  await page.getByRole('button', { name: 'Board and panel options' }).click()
  await page.getByRole('menuitem', { name: 'Prepare board for screenshot' }).click()
  await expect(trigger(page)).toBeHidden()
})

// ------------------------------------------------- Images + Writing, Writing-led

test('the Writing-led square for Images and Writing is a draft offered for squares only, drawn at its geometry, and arranges just those two panels', async ({ page }) => {
  await board(page)
  await openPicker(page)
  await expect(picker(page).getByRole('button', { name: /Writing-led layout, Images and Writing/ })).toHaveCount(0)
  await picker(page).getByRole('radio', { name: '1:1' }).click()
  const card = picker(page).getByRole('button', { name: 'Writing-led layout, Images and Writing, 1:1, draft' })
  await expect(card).toHaveCount(1)
  await expect(card.getByText('Draft')).toHaveCount(1)
  // The schematic reflects the geometry: Images 320 of 900 wide, Writing 565, both full height.
  // Measured against the composition's own bounds, whatever the thumbnail's padding.
  const slots = await card.locator('.layout-thumb-slot').evaluateAll((nodes) => {
    const rects = nodes.map((node) => ({ cls: node.getAttribute('class') ?? '', r: node.getBoundingClientRect() }))
    const left = Math.min(...rects.map((s) => s.r.left)), top = Math.min(...rects.map((s) => s.r.top))
    const width = Math.max(...rects.map((s) => s.r.right)) - left, height = Math.max(...rects.map((s) => s.r.bottom)) - top
    return rects.map((s) => ({ cls: s.cls, x: (s.r.left - left) / width, w: s.r.width / width, h: s.r.height / height }))
  })
  expect(slots).toHaveLength(2)
  const images = slots.find((s) => s.cls.includes('is-slideshow'))!
  const writing = slots.find((s) => s.cls.includes('is-notes'))!
  expect(images.w).toBeCloseTo(320 / 900, 2)
  expect(writing.w).toBeCloseTo(565 / 900, 2)
  expect(writing.x).toBeCloseTo(335 / 900, 2)
  expect(images.h).toBeCloseTo(1, 2)
  expect(writing.h).toBeCloseTo(1, 2)

  // Applying it is a one-time arrangement: panels take the slots' sizes and the
  // Writing text size and the note's words are left as they were.
  await page.evaluate(() => window.localStorage.setItem('mic:notes-editor-font-size', 'social-compact'))
  await card.click()
  await settle(page, 1000)
  const snap = await snapshot(page)
  const images2 = snap.panels.find((p) => p.type === 'slideshow')!
  const notes2 = snap.panels.find((p) => p.type === 'notes')!
  expect(images2.rect.slice(2, 4)).toEqual([320, 900])
  expect(notes2.rect.slice(2, 4)).toEqual([565, 900])
  expect(notes2.rect[0] - images2.rect[0]).toBe(335)
  expect(notes2.rect[1]).toBe(images2.rect[1])
  expect(await page.evaluate(() => window.localStorage.getItem('mic:notes-editor-font-size'))).toBe('social-compact')
  await undo(page)
  expect((await snapshot(page)).panels.find((p) => p.type === 'notes')!.rect.slice(2, 4)).not.toEqual([565, 900])
})
