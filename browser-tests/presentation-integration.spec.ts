import { expect, test, type Page } from '@playwright/test'
import { choosePanelMenuItem, createBoardFromToolbar, describeCanvas, noteBodyOf, openApp, readStorage, switchBoard, waitForCanvas } from './helpers'

/**
 * The app's own full-screen, focus-view, hide/show, restore and reset
 * commands on the history-aware restoration model (Stage 1, Step 3).
 *
 * Operations go through the real commands: the panel menus where a person
 * can reach them, otherwise the same command functions through the
 * development-only `window.__presentation.commands()` (a full-screen panel
 * covers the other panels' menus). Undo and redo are tldraw's own.
 */

type Snapshot = {
  panelId: string
  exists: boolean
  locked?: boolean
  rect?: [number, number, number, number]
  rotation?: number
  focusView?: boolean
  visible?: boolean
  index?: string
  facts: unknown
  active: string | null
}

async function setUp(page: Page) {
  await openApp(page)
  const panels = (await describeCanvas(page)).panels
  const of = (type: string) => panels.find((p) => p.type === type)!.panelId
  return { notes: of('notes'), music: of('spotify'), images: of('slideshow'), boardId: (await describeCanvas(page)).board!.id }
}

/** One panel's record, the restoration facts and the derived full-screen panel. */
const read = (page: Page, panelId: string): Promise<Snapshot> => page.evaluate((id) => {
  const e = (window as any).__spike.editor
  const s = e.getCurrentPageShapes().find((x: any) => x.props.panelId === id)
  const r = window.__presentation!.restoration.readHere()
  return {
    panelId: id,
    exists: !!s,
    locked: s?.isLocked,
    rect: s ? [Math.round(s.x), Math.round(s.y), Math.round(s.props.w), Math.round(s.props.h)] : undefined,
    rotation: s?.rotation,
    focusView: s?.props.focusView,
    visible: s?.props.visible,
    index: s?.index,
    facts: r.status === 'valid' ? r.state : r,
    active: window.__presentation!.restoration.activeFullScreenHere(),
  }
}, panelId)

/** Calls one of the app's panel commands. */
const command = (page: Page, name: string, ...args: unknown[]) => page.evaluate(({ name, args }) => {
  const commands = window.__presentation!.commands()! as Record<string, (...a: unknown[]) => unknown>
  return JSON.parse(JSON.stringify(commands[name](...args) ?? null))
}, { name, args })

/**
 * Undo or redo, with the panels read in the same moment: the records exactly as
 * history put them back, before React runs any automatic adjustment (the
 * full-screen refit). Compare these exactly; compare after `settle` with expectSame.
 */
const replay = (page: Page, action: 'undo' | 'redo' | { command: string; args: unknown[] }, panelIds: Record<string, string>) => page.evaluate(({ action, panelIds }) => {
  const e = (window as any).__spike.editor
  if (typeof action === 'string') e[action]()
  else (window.__presentation!.commands()! as any)[action.command](...action.args)
  const r = window.__presentation!.restoration.readHere()
  const out: Record<string, unknown> = {}
  for (const [key, id] of Object.entries(panelIds)) {
    const s = e.getCurrentPageShapes().find((x: any) => x.props.panelId === id)
    out[key] = {
      panelId: id,
      exists: !!s,
      locked: s?.isLocked,
      rect: s ? [Math.round(s.x), Math.round(s.y), Math.round(s.props.w), Math.round(s.props.h)] : undefined,
      rotation: s?.rotation,
      focusView: s?.props.focusView,
      visible: s?.props.visible,
      index: s?.index,
      facts: r.status === 'valid' ? r.state : r,
      active: window.__presentation!.restoration.activeFullScreenHere(),
    }
  }
  return out as Record<string, Snapshot>
}, { action, panelIds })
const undo = (page: Page) => page.evaluate(() => { (window as any).__spike.editor.undo() })
const redo = (page: Page) => page.evaluate(() => { (window as any).__spike.editor.redo() })
const history = (page: Page) => page.evaluate(() => [(window as any).__spike.editor.getCanUndo(), (window as any).__spike.editor.getCanRedo()] as [boolean, boolean])
const memory = (page: Page, boardId: string) => page.evaluate((b) => localStorage.getItem(`mic:full-screen:${b}`), boardId)
/** Lets React effects (the full-screen refit) and observers run. */
const settle = (page: Page) => page.waitForTimeout(400)
/** A panel's shape on screen, whatever its rotation or parent. */
const shapeLocator = async (page: Page, panelId: string) => {
  const id = await page.evaluate((p) => (window as any).__spike.editor.getCurrentPageShapes().find((x: any) => x.props.panelId === p).id, panelId)
  return page.locator(`.tl-shape[data-shape-id="${id}"]`)
}
/**
 * Compares settled snapshots (after `settle`), allowing one thing only: the
 * rectangle of the panel that is full screen in both may differ by a pixel.
 * After an undo or redo the app re-fits that panel to the window as measured
 * then, outside undo history (deferred to Step 4), which can round
 * differently. Everything else -- remembered rectangles and all other facts,
 * rotation, visibility, lock, stacking, focus view, every other panel -- must
 * match exactly. What history itself restored is checked exactly with
 * `replay`.
 */
const expectSame = (actual: Record<string, Snapshot>, expected: Record<string, Snapshot>) => {
  for (const key of Object.keys(expected)) {
    const a = actual[key]
    const e = expected[key]
    const fullScreen = e.active === e.panelId && a.active === e.panelId
    if (!fullScreen) { expect(a).toEqual(e); continue }
    a.rect!.forEach((value, i) => expect(Math.abs(value - e.rect![i])).toBeLessThanOrEqual(1))
    expect({ ...a, rect: undefined }).toEqual({ ...e, rect: undefined })
  }
}
const fullScreenOf = (snapshot: Snapshot) => (snapshot.facts as { fullScreen?: { panelId: string } }).fullScreen?.panelId ?? null

test('full screen from the panel menu: on, off, undo and redo carry geometry, facts and memory', async ({ page }) => {
  const ids = await setUp(page)
  const R = await read(page, ids.notes)
  await choosePanelMenuItem(await shapeLocator(page, ids.notes), 'Expand panel to full screen')
  await settle(page)
  const S = await read(page, ids.notes)
  expect(S.rect![2]).toBeGreaterThan(1000)
  expect(S.facts).toEqual({ fullScreen: { panelId: ids.notes, restore: { x: R.rect![0], y: R.rect![1], w: R.rect![2], h: R.rect![3], rotation: 0 } } })
  expect(S.active).toBe(ids.notes)
  await expect(page.locator('.is-full-screen')).toHaveCount(1)
  expect(JSON.parse((await memory(page, ids.boardId))!).panelId).toBe(ids.notes)

  await choosePanelMenuItem(await shapeLocator(page, ids.notes), 'Restore previous panel size')
  await settle(page)
  const back = await read(page, ids.notes)
  expect(back.rect).toEqual(R.rect)
  expect(back.facts).toEqual({})
  await expect(page.locator('.is-full-screen')).toHaveCount(0)
  expect(await memory(page, ids.boardId)).toBeNull()

  // Undo the exit: full screen and its remembered rectangle come back, and stay after effects run.
  expect(await replay(page, 'undo', { p: ids.notes })).toEqual({ p: S })
  await settle(page)
  expectSame({ p: await read(page, ids.notes) }, { p: S })
  expect(JSON.parse((await memory(page, ids.boardId))!).panelId).toBe(ids.notes)
  // Restore again after the undo: back to exactly R.
  await command(page, 'togglePanelFullScreen', ids.notes); await settle(page)
  expect((await read(page, ids.notes)).rect).toEqual(R.rect)
  await undo(page); await settle(page)
  // Undo the activation: ordinary, nothing remembered, redo still there.
  await undo(page); await settle(page)
  expect(await read(page, ids.notes)).toMatchObject({ rect: R.rect, facts: {}, active: null })
  expect((await history(page))[1]).toBe(true)
  // Activation once more, read in the same moment it is published: redo must
  // give back exactly that record. The refit then fits it to the window as
  // measured afterwards (outside history), which may round a pixel apart.
  const published = await replay(page, { command: 'togglePanelFullScreen', args: [ids.notes] }, { p: ids.notes })
  await settle(page)
  const settledS = await read(page, ids.notes)
  expect(await replay(page, 'undo', { p: ids.notes })).toMatchObject({ p: { rect: R.rect, facts: {}, active: null } })
  expect(await replay(page, 'redo', { p: ids.notes })).toEqual(published)
  await settle(page)
  expectSame({ p: await read(page, ids.notes) }, { p: settledS })
})

test('switching full screen to another panel is one step; undo and redo restore both panels and the stacking order', async ({ page }) => {
  const ids = await setUp(page)
  const notesR = await read(page, ids.notes)
  const imagesR = await read(page, ids.images)
  await command(page, 'togglePanelFullScreen', ids.notes); await settle(page)
  const before = { notes: await read(page, ids.notes), images: await read(page, ids.images) }
  expect(before.notes.index! > before.images.index!).toBe(true)
  // Full screen on Images while Writing is full screen: Writing goes back, Images expands and comes to the front.
  const published = await replay(page, { command: 'togglePanelFullScreen', args: [ids.images] }, { notes: ids.notes, images: ids.images })
  expect(published.images.active).toBe(ids.images)
  expect(published.notes.rect).toEqual(notesR.rect)
  await settle(page)
  const after = { notes: await read(page, ids.notes), images: await read(page, ids.images) }
  expect(after.notes.rect).toEqual(notesR.rect)
  expect(after.images.rect![2]).toBeGreaterThan(1000)
  expect(after.images.index! > after.notes.index!).toBe(true)
  expect(after.images.facts).toEqual({ fullScreen: { panelId: ids.images, restore: { x: imagesR.rect![0], y: imagesR.rect![1], w: imagesR.rect![2], h: imagesR.rect![3], rotation: 0 } } })
  // One undo: the whole earlier arrangement, stacking included -- exactly as recorded.
  expect(await replay(page, 'undo', { notes: ids.notes, images: ids.images })).toEqual(before)
  await settle(page)
  expectSame({ notes: await read(page, ids.notes), images: await read(page, ids.images) }, before)
  // Redo gives back exactly the published change; the refit may then settle it.
  expect(await replay(page, 'redo', { notes: ids.notes, images: ids.images })).toEqual(published)
  await settle(page)
  expectSame({ notes: await read(page, ids.notes), images: await read(page, ids.images) }, after)
})

test('a switch is refused whole when the first panel cannot go back', async ({ page }) => {
  const ids = await setUp(page)
  await command(page, 'togglePanelFullScreen', ids.notes); await settle(page)
  // The remembered rectangle is made unusable (below the panel minimum), with history left out of it.
  await page.evaluate((id) => {
    const e = (window as any).__spike.editor
    const r = window.__presentation!.restoration.readHere() as any
    e.run(() => window.__presentation!.restoration.initialiseHere({ ...r.state, fullScreen: { panelId: id, restore: { ...r.state.fullScreen.restore, w: 10 } } }), { history: 'ignore' })
  }, ids.notes)
  const before = { notes: await read(page, ids.notes), images: await read(page, ids.images) }
  const outcome = await command(page, 'togglePanelFullScreen', ids.images)
  expect(outcome.ok).toBe(false)
  await settle(page)
  expect({ notes: await read(page, ids.notes), images: await read(page, ids.images) }).toEqual(before)
  // Reset layout is the way out.
  page.once('dialog', (d) => void d.accept())
  await command(page, 'resetPanelLayout'); await settle(page)
  expect(await read(page, ids.notes)).toMatchObject({ facts: {}, active: null })
})

test('Music focus view from the menu: remembered, undone, redone and left', async ({ page }) => {
  const ids = await setUp(page)
  const R = await read(page, ids.music)
  await choosePanelMenuItem(await shapeLocator(page, ids.music), 'Focus view')
  await settle(page)
  const F = await read(page, ids.music)
  expect(F).toMatchObject({ focusView: true, facts: { focus: { [ids.music]: { restore: { x: R.rect![0], y: R.rect![1], w: R.rect![2], h: R.rect![3], rotation: 0 } } } } })
  expect([F.rect![2], F.rect![3]]).toEqual([520, 210])
  await undo(page); await settle(page)
  expect(await read(page, ids.music)).toMatchObject({ rect: R.rect, focusView: false, facts: {} })
  await redo(page); await settle(page)
  expect(await read(page, ids.music)).toEqual(F)
  await choosePanelMenuItem(await shapeLocator(page, ids.music), 'Focus view')
  await settle(page)
  expect(await read(page, ids.music)).toMatchObject({ rect: R.rect, focusView: false, facts: {} })
  await undo(page); await settle(page)
  expect(await read(page, ids.music)).toEqual(F)
})

test('a focus view that does not resize only switches the view, and remembers nothing', async ({ page }) => {
  const ids = await setUp(page)
  const R = await read(page, ids.images)
  // (The menu item is disabled while the Images panel has no pictures; the command is the same.)
  await command(page, 'togglePanelFocusView', ids.images)
  await settle(page)
  expect(await read(page, ids.images)).toMatchObject({ rect: R.rect, focusView: true, facts: {} })
  await undo(page)
  expect(await read(page, ids.images)).toMatchObject({ rect: R.rect, focusView: false, facts: {} })
  await redo(page)
  expect(await read(page, ids.images)).toMatchObject({ rect: R.rect, focusView: true, facts: {} })
  // Full screen on top of it, then the view toggled off: full screen stays, as before.
  await command(page, 'togglePanelFullScreen', ids.images); await settle(page)
  await command(page, 'togglePanelFocusView', ids.images); await settle(page)
  expect(await read(page, ids.images)).toMatchObject({ focusView: false, active: ids.images })
})

test('focus view and full screen together unwind in the right order, including leaving both at once', async ({ page }) => {
  const ids = await setUp(page)
  const R = await read(page, ids.music)
  // R -> F -> S -> leave full screen -> F -> leave focus -> R
  await command(page, 'togglePanelFocusView', ids.music); await settle(page)
  const F = await read(page, ids.music)
  await command(page, 'togglePanelFullScreen', ids.music); await settle(page)
  const S = await read(page, ids.music)
  expect(Object.keys(S.facts as object).sort()).toEqual(['focus', 'fullScreen'])
  await command(page, 'togglePanelFullScreen', ids.music); await settle(page)
  expect(await read(page, ids.music)).toEqual(F)
  await command(page, 'togglePanelFocusView', ids.music); await settle(page)
  expect(await read(page, ids.music)).toMatchObject({ rect: R.rect, focusView: false, facts: {} })

  // R -> F -> S -> leave focus: both at once, back to R; undo brings back S with both remembered rectangles.
  await command(page, 'togglePanelFocusView', ids.music); await settle(page)
  await command(page, 'togglePanelFullScreen', ids.music); await settle(page)
  const S2 = await read(page, ids.music)
  expect(await command(page, 'togglePanelFocusView', ids.music)).toEqual({ ok: true, reason: 'published' })
  await settle(page)
  expect(await read(page, ids.music)).toMatchObject({ rect: R.rect, focusView: false, facts: {}, active: null })
  expect(await replay(page, 'undo', { p: ids.music })).toEqual({ p: S2 })
  await settle(page)
  expectSame({ p: await read(page, ids.music) }, { p: S2 })
  await redo(page); await settle(page)
  expect(await read(page, ids.music)).toMatchObject({ rect: R.rect, focusView: false, facts: {} })

  // R -> S -> focus: full screen ends, R is remembered -> leave focus -> R.
  await command(page, 'togglePanelFullScreen', ids.music); await settle(page)
  await command(page, 'togglePanelFocusView', ids.music); await settle(page)
  expect(await read(page, ids.music)).toMatchObject({ focusView: true, active: null, facts: { focus: { [ids.music]: { restore: { x: R.rect![0], y: R.rect![1], w: R.rect![2], h: R.rect![3], rotation: 0 } } } } })
  await command(page, 'togglePanelFocusView', ids.music); await settle(page)
  expect(await read(page, ids.music)).toMatchObject({ rect: R.rect, focusView: false, facts: {} })
})

test('a focused Music panel reopened without its remembered rectangle leaves focus view at its default size', async ({ page }) => {
  const ids = await setUp(page)
  await command(page, 'togglePanelFocusView', ids.music); await settle(page)
  const F = await read(page, ids.music)
  await page.waitForTimeout(600)
  await page.reload(); await waitForCanvas(page); await settle(page)
  const reopened = await read(page, ids.music)
  expect(reopened).toMatchObject({ focusView: true, facts: {} })
  await choosePanelMenuItem(await shapeLocator(page, ids.music), 'Focus view')
  await settle(page)
  // Default size (460x720) where it stood; the original rectangle is not claimed.
  expect(await read(page, ids.music)).toMatchObject({ rect: [F.rect![0], F.rect![1], 460, 720], focusView: false, facts: {} })
  await undo(page); await settle(page)
  expect(await read(page, ids.music)).toMatchObject({ rect: reopened.rect, focusView: true, facts: {} })
})

test('a rotated panel keeps its rotation through full screen, a reload, and back', async ({ page }) => {
  const ids = await setUp(page)
  await page.evaluate((id) => { const e = (window as any).__spike.editor; const s = e.getCurrentPageShapes().find((x: any) => x.props.panelId === id); e.markHistoryStoppingPoint('rotate'); e.updateShapes([{ id: s.id, type: s.type, rotation: 0.3 }]) }, ids.notes)
  const R = await read(page, ids.notes)
  await choosePanelMenuItem(await shapeLocator(page, ids.notes), 'Expand panel to full screen')
  await settle(page)
  const S = await read(page, ids.notes)
  expect(S).toMatchObject({ rotation: 0.3, active: ids.notes })
  expect(JSON.parse((await memory(page, ids.boardId))!).restore.rotation).toBe(0.3)
  await page.waitForTimeout(600)
  await page.reload(); await waitForCanvas(page); await settle(page)
  expect(await read(page, ids.notes)).toMatchObject({ rotation: 0.3, active: ids.notes })
  await choosePanelMenuItem(await shapeLocator(page, ids.notes), 'Restore previous panel size')
  await settle(page)
  expect(await read(page, ids.notes)).toMatchObject({ rect: R.rect, rotation: 0.3, facts: {} })
  // A rotated Music panel's focus view keeps the rotation too.
  await page.evaluate((id) => { const e = (window as any).__spike.editor; const s = e.getCurrentPageShapes().find((x: any) => x.props.panelId === id); e.markHistoryStoppingPoint('rotate'); e.updateShapes([{ id: s.id, type: s.type, rotation: 0.3 }]) }, ids.music)
  const musicR = await read(page, ids.music)
  await command(page, 'togglePanelFocusView', ids.music); await settle(page)
  expect(await read(page, ids.music)).toMatchObject({ rotation: 0.3, focusView: true })
  await command(page, 'togglePanelFocusView', ids.music); await settle(page)
  expect(await read(page, ids.music)).toMatchObject({ rect: musicR.rect, rotation: 0.3, focusView: false })
})

test('a panel inside a group is refused full screen with a message, and is left as it is', async ({ page }) => {
  const ids = await setUp(page)
  await page.evaluate(({ notes, images }) => {
    const e = (window as any).__spike.editor
    const id = (p: string) => e.getCurrentPageShapes().find((x: any) => x.props.panelId === p).id
    e.markHistoryStoppingPoint('group'); e.groupShapes([id(notes), id(images)])
  }, ids)
  // Music, not grouped, is full screen and focused, so there are facts for Reset layout to clear.
  await command(page, 'togglePanelFocusView', ids.music); await settle(page)
  await command(page, 'togglePanelFullScreen', ids.music); await settle(page)
  const before = { notes: await read(page, ids.notes), images: await read(page, ids.images), music: await read(page, ids.music) }
  const historyBefore = await history(page)
  expect(await command(page, 'togglePanelFullScreen', ids.notes)).toEqual({ ok: false, reason: 'nested' })
  await expect(page.getByText(/inside a group/)).toBeVisible()
  expect(await command(page, 'togglePanelFocusView', ids.images)).toEqual({ ok: false, reason: 'nested' })
  expect(await command(page, 'hidePanel', ids.images)).toEqual({ ok: false, reason: 'nested' })
  await settle(page)
  expect({ notes: await read(page, ids.notes), images: await read(page, ids.images), music: await read(page, ids.music) }).toEqual(before)
  expect(await history(page)).toEqual(historyBefore)

  // Reset layout still recovers grouped panels: one step, valid geometry, every fact cleared.
  // (As before Step 3, the canonical place is written in the group's own coordinates, so a
  // moved group carries the panel with it; the panel stays inside its group.)
  await page.evaluate((notes) => {
    const e = (window as any).__spike.editor
    const shape = e.getCurrentPageShapes().find((x: any) => x.props.panelId === notes)
    const group = e.getShape(shape.parentId)
    e.markHistoryStoppingPoint('move group'); e.updateShapes([{ id: group.id, type: group.type, x: group.x + 300, y: group.y + 200 }])
  }, ids.notes)
  const moved = { notes: await read(page, ids.notes), images: await read(page, ids.images), music: await read(page, ids.music) }
  page.once('dialog', (d) => void d.accept())
  await command(page, 'resetPanelLayout'); await settle(page)
  const after = await page.evaluate((notes) => {
    const e = (window as any).__spike.editor
    const shape = e.getCurrentPageShapes().find((x: any) => x.props.panelId === notes)
    const group = e.getShape(shape.parentId)
    const bounds = e.getShapePageBounds(shape.id)
    return { stillGrouped: group?.type === 'group', local: [shape.x, shape.y], page: [Math.round(bounds.x), Math.round(bounds.y)], groupAt: group ? [Math.round(group.x), Math.round(group.y)] : null }
  }, ids.notes)
  expect(after.stillGrouped).toBe(true)
  expect(after.local).toEqual([-220, -300])
  expect(after.page).toEqual([after.groupAt![0] - 220, after.groupAt![1] - 300])
  expect(await read(page, ids.notes)).toMatchObject({ rect: [-220, -300, 460, 720], rotation: 0, visible: true, locked: false, facts: {}, active: null })
  expect(await read(page, ids.music)).toMatchObject({ rect: [280, -300, 460, 720], focusView: false, facts: {}, active: null })
  await expect(page.locator('.is-full-screen')).toHaveCount(0)
  // One undo puts back the moved group's panels and Music's full screen over focus, exactly.
  expect(await replay(page, 'undo', { notes: ids.notes, images: ids.images, music: ids.music })).toEqual(moved)
})

test('deleting a full-screen panel, using full screen elsewhere, then undoing both brings everything back', async ({ page }) => {
  const ids = await setUp(page)
  const R = await read(page, ids.notes)
  await command(page, 'togglePanelFullScreen', ids.notes); await settle(page)
  const S = await read(page, ids.notes)
  // The panel menu's Delete panel (the app's delete): the entry stays, unread.
  await choosePanelMenuItem(await shapeLocator(page, ids.notes), 'Delete panel')
  await settle(page)
  expect(await read(page, ids.notes)).toMatchObject({ exists: false, active: null })
  await expect(page.locator('[data-panel-full-screen]')).toHaveCount(0)
  // Full screen on Images: the dormant entry is tidied away in the same step.
  expect(await command(page, 'togglePanelFullScreen', ids.images)).toEqual({ ok: true, reason: 'published' })
  await settle(page)
  expect(fullScreenOf(await read(page, ids.images))).toBe(ids.images)
  await undo(page); await settle(page) // Images' full screen
  expect(await replay(page, 'undo', { p: ids.notes })).toEqual({ p: S }) // the deletion
  await settle(page)
  expectSame({ p: await read(page, ids.notes) }, { p: S })
  await command(page, 'togglePanelFullScreen', ids.notes); await settle(page)
  expect((await read(page, ids.notes)).rect).toEqual(R.rect)
  // tldraw's own Delete key does the same.
  await command(page, 'togglePanelFocusView', ids.music); await settle(page)
  const F = await read(page, ids.music)
  await page.evaluate((id) => { const e = (window as any).__spike.editor; e.select(e.getCurrentPageShapes().find((x: any) => x.props.panelId === id).id) }, ids.music)
  await page.mouse.click(10, 880)
  await page.evaluate((id) => { const e = (window as any).__spike.editor; e.select(e.getCurrentPageShapes().find((x: any) => x.props.panelId === id).id) }, ids.music)
  await page.keyboard.press('Delete')
  await settle(page)
  expect((await read(page, ids.music)).exists).toBe(false)
  await undo(page); await settle(page)
  expect(await read(page, ids.music)).toEqual(F)
})

test('a copy of a full-screen or focused panel does not share its facts', async ({ page }) => {
  const ids = await setUp(page)
  await command(page, 'togglePanelFullScreen', ids.notes); await settle(page)
  const facts = (await read(page, ids.notes)).facts
  await page.evaluate((id) => { const e = (window as any).__spike.editor; e.markHistoryStoppingPoint('dup'); e.duplicateShapes([e.getCurrentPageShapes().find((x: any) => x.props.panelId === id).id]) }, ids.notes)
  await settle(page)
  const notesPanels = (await describeCanvas(page)).panels.filter((p) => p.type === 'notes')
  expect(notesPanels.length).toBe(2)
  const copy = notesPanels.find((p) => p.panelId !== ids.notes)!
  expect((await read(page, ids.notes)).facts).toEqual(facts)
  expect((await read(page, copy.panelId)).active).toBe(ids.notes)
  // The copy can be given its default size, the way out for a copied temporary size.
  await command(page, 'restorePanelDefaultSize', copy.panelId); await settle(page)
  expect((await read(page, ids.notes)).facts).toEqual(facts)
})

test('restoring default sizes and resetting the layout clear only what they should, in one step each', async ({ page }) => {
  const ids = await setUp(page)
  await page.evaluate((id) => window.myStates!.dispatch({ kind: 'panel.resize', panelId: id, w: 500, h: 500 }), ids.images)
  await command(page, 'togglePanelFullScreen', ids.notes); await settle(page)
  await command(page, 'togglePanelFocusView', ids.music); await settle(page)
  const both = { notes: await read(page, ids.notes), music: await read(page, ids.music) }
  // Default size for Images (ordinary): the others' facts stay.
  expect(await command(page, 'restorePanelDefaultSize', ids.images)).toEqual({ ok: true, reason: 'published' }); await settle(page)
  expect((await read(page, ids.images)).facts).toEqual(both.notes.facts)
  await undo(page); await settle(page)
  // Default size for the focused Music panel: out of focus view, its entry gone, Writing's full screen kept.
  await command(page, 'restorePanelDefaultSize', ids.music); await settle(page)
  expect(await read(page, ids.music)).toMatchObject({ rect: [280, -300, 460, 720], focusView: false })
  expect(fullScreenOf(await read(page, ids.music))).toBe(ids.notes)
  expect(await replay(page, 'undo', { notes: ids.notes, music: ids.music })).toEqual(both)
  await settle(page)
  expectSame({ notes: await read(page, ids.notes), music: await read(page, ids.music) }, both)
  // Default size for the full-screen panel: canonical place and size, full screen over.
  await command(page, 'restorePanelDefaultSize', ids.notes); await settle(page)
  expect(await read(page, ids.notes)).toMatchObject({ rect: [-220, -300, 460, 720], active: null })
  await undo(page); await settle(page)
  // Reset the selected panel (in place).
  await page.evaluate((id) => { const e = (window as any).__spike.editor; e.select(e.getCurrentPageShapes().find((x: any) => x.props.panelId === id).id) }, ids.music)
  await command(page, 'resetSelectedPanel'); await settle(page)
  expect(await read(page, ids.music)).toMatchObject({ rect: [both.music.rect![0], both.music.rect![1], 460, 720], focusView: false })
  expect(await replay(page, 'undo', { notes: ids.notes, music: ids.music })).toEqual(both)
  await settle(page)
  expectSame({ notes: await read(page, ids.notes), music: await read(page, ids.music) }, both)
  // Reset panel layout: everything canonical, nothing remembered, one step.
  page.once('dialog', (d) => void d.accept())
  await command(page, 'resetPanelLayout'); await settle(page)
  expect(await read(page, ids.notes)).toMatchObject({ rect: [-220, -300, 460, 720], facts: {}, active: null })
  expect(await read(page, ids.music)).toMatchObject({ rect: [280, -300, 460, 720], focusView: false })
  const reset = { notes: await read(page, ids.notes), music: await read(page, ids.music) }
  // Undo of the reset: history puts back exactly what was there...
  expect(await replay(page, 'undo', { notes: ids.notes, music: ids.music })).toEqual(both)
  await settle(page)
  // ...then, because the reset also moved the camera, the refit (outside history,
  // a Step 4 matter) fits the full-screen panel to the window as it now is.
  // Only that rectangle changes, by more than rounding: facts, identity, the
  // other panel and every other property stay exactly as history left them.
  const settled = await read(page, ids.notes)
  expect(await read(page, ids.music)).toEqual(both.music)
  expect({ ...settled, rect: undefined }).toEqual({ ...both.notes, rect: undefined })
  expect(settled.rect![2]).toBeGreaterThan(1000)
  // Redo still gives the reset exactly; undo again brings back full screen.
  expect(await replay(page, 'redo', { notes: ids.notes, music: ids.music })).toEqual(reset)
  await undo(page); await settle(page)
  // Leaving full screen still goes back to the remembered rectangle exactly.
  const remembered = (both.notes.facts as { fullScreen: { restore: { x: number; y: number; w: number; h: number } } }).fullScreen.restore
  await command(page, 'togglePanelFullScreen', ids.notes); await settle(page)
  expect(await read(page, ids.notes)).toMatchObject({ rect: [remembered.x, remembered.y, remembered.w, remembered.h], active: null })
})

test('hiding a full-screen panel ends its full screen; showing it brings back the ordinary panel', async ({ page }) => {
  const ids = await setUp(page)
  const R = await read(page, ids.notes)
  await command(page, 'togglePanelFullScreen', ids.notes); await settle(page)
  const S = await read(page, ids.notes)
  await choosePanelMenuItem(await shapeLocator(page, ids.notes), 'Hide panel')
  await settle(page)
  expect(await read(page, ids.notes)).toMatchObject({ rect: R.rect, visible: false, locked: true, facts: {}, active: null })
  await expect(page.locator('[data-panel-full-screen]')).toHaveCount(0)
  expect(await memory(page, ids.boardId)).toBeNull()
  await page.evaluate((id) => window.myStates!.dispatch({ kind: 'panel.setVisible', panelId: id, visible: true }), ids.notes)
  await settle(page)
  expect(await read(page, ids.notes)).toMatchObject({ rect: R.rect, visible: true, locked: false, facts: {}, active: null })
  await undo(page); await settle(page) // show
  expect(await replay(page, 'undo', { p: ids.notes })).toEqual({ p: S }) // hide
  await settle(page)
  expectSame({ p: await read(page, ids.notes) }, { p: S })
  // A hidden Music panel keeps its focus view and remembered size.
  await command(page, 'togglePanelFocusView', ids.music); await settle(page)
  const F = await read(page, ids.music)
  await command(page, 'hidePanel', ids.music); await settle(page)
  await command(page, 'restorePanel', ids.music); await settle(page)
  expect(await read(page, ids.music)).toMatchObject({ rect: F.rect, focusView: true, facts: F.facts })
})

test('hiding a focused panel that is also full screen ends only full screen; its focus view and remembered size stay', async ({ page }) => {
  const ids = await setUp(page)
  const R = await read(page, ids.music)
  await command(page, 'togglePanelFocusView', ids.music); await settle(page)
  const F = await read(page, ids.music)
  await command(page, 'togglePanelFullScreen', ids.music); await settle(page)
  const S = await read(page, ids.music)
  const focusEntry = { [ids.music]: { restore: { x: R.rect![0], y: R.rect![1], w: R.rect![2], h: R.rect![3], rotation: 0 } } }
  expect(S.facts).toMatchObject({ focus: focusEntry, fullScreen: { panelId: ids.music } })
  expect(await command(page, 'hidePanel', ids.music)).toEqual({ ok: true, reason: 'published' })
  await settle(page)
  // Back to the focus-view rectangle, hidden and locked, full screen gone, focus entry kept.
  expect(await read(page, ids.music)).toMatchObject({ rect: F.rect, focusView: true, visible: false, locked: true, facts: { focus: focusEntry }, active: null })
  expect(await memory(page, ids.boardId)).toBeNull()
  // Showing it: focus view, not full screen.
  await command(page, 'restorePanel', ids.music); await settle(page)
  expect(await read(page, ids.music)).toMatchObject({ rect: F.rect, focusView: true, visible: true, locked: false, facts: { focus: focusEntry }, active: null })
  // Leaving focus view: R.
  await command(page, 'togglePanelFocusView', ids.music); await settle(page)
  expect(await read(page, ids.music)).toMatchObject({ rect: R.rect, focusView: false, facts: {} })
  // Undo all three: exactly the full-screen-over-focus state, as history recorded it.
  await undo(page); await undo(page)
  expect(await replay(page, 'undo', { music: ids.music })).toEqual({ music: S })
})

test('malformed restoration facts: ordinary commands are refused with nothing changed; Reset panel layout recovers', async ({ page }) => {
  const ids = await setUp(page)
  await command(page, 'togglePanelFocusView', ids.music); await settle(page)
  await command(page, 'togglePanelFullScreen', ids.notes); await settle(page)
  await page.waitForTimeout(800)
  const memoryBefore = await memory(page, ids.boardId)
  // Facts that cannot be read as a whole, written outside history (as if loaded that way).
  await page.evaluate(() => {
    const e = (window as any).__spike.editor
    const state = e.getCurrentPageState()
    e.run(() => e.store.put([{ ...state, meta: { ...state.meta, myStatesPresentation: { fullScreen: 'not a panel', focus: 7 } } }]), { history: 'ignore' })
  })
  await settle(page)
  const snapshot = async () => ({ notes: await read(page, ids.notes), music: await read(page, ids.music), images: await read(page, ids.images) })
  const before = await snapshot()
  expect((before.notes.facts as { status: string }).status).toBe('invalid')
  // Derived full-screen identity does not read past malformed facts.
  expect(before.notes.active).toBeNull()
  const historyBefore = await history(page)
  const attempts = {
    fullScreenOn: await command(page, 'togglePanelFullScreen', ids.images),
    fullScreenOff: await command(page, 'togglePanelFullScreen', ids.notes),
    focusOn: await command(page, 'togglePanelFocusView', ids.images),
    focusOff: await command(page, 'togglePanelFocusView', ids.music),
    restoreDefault: await command(page, 'restorePanelDefaultSize', ids.notes),
    resetSelected: await page.evaluate((id) => {
      const e = (window as any).__spike.editor
      e.select(e.getCurrentPageShapes().find((x: any) => x.props.panelId === id).id)
      return JSON.parse(JSON.stringify((window.__presentation!.commands()! as any).resetSelectedPanel()))
    }, ids.music),
    hide: await command(page, 'hidePanel', ids.music),
  }
  for (const outcome of Object.values(attempts)) expect(outcome).toEqual({ ok: false, reason: 'invalid-restoration-state' })
  await expect(page.getByText(/settings could not be read/)).toBeVisible()
  await settle(page)
  expect(await snapshot()).toEqual(before)
  expect(await history(page)).toEqual(historyBefore)
  expect(await memory(page, ids.boardId)).toBe(memoryBefore)
  // Showing a hidden panel is refused the same way (Images hidden outside history for this).
  const hideOutsideHistory = (visible: boolean) => page.evaluate(({ id, visible }) => {
    const e = (window as any).__spike.editor
    const s = e.getCurrentPageShapes().find((x: any) => x.props.panelId === id)
    e.run(() => e.updateShapes([{ id: s.id, type: s.type, isLocked: !visible, props: { visible } }]), { history: 'ignore', ignoreShapeLock: true })
  }, { id: ids.images, visible })
  await hideOutsideHistory(false); await settle(page)
  const hidden = await snapshot()
  expect(await command(page, 'restorePanel', ids.images)).toEqual({ ok: false, reason: 'invalid-restoration-state' })
  await settle(page)
  expect(await snapshot()).toEqual(hidden)
  expect(await history(page)).toEqual(historyBefore)
  await hideOutsideHistory(true); await settle(page)

  // Reset panel layout: every panel canonical, the malformed facts cleared, memory reconciled.
  page.once('dialog', (d) => void d.accept())
  await command(page, 'resetPanelLayout'); await settle(page)
  const recovered = await snapshot()
  expect(recovered.notes).toMatchObject({ rect: [-220, -300, 460, 720], facts: {}, active: null, visible: true })
  expect(recovered.music).toMatchObject({ rect: [280, -300, 460, 720], focusView: false })
  await expect(page.locator('.is-full-screen')).toHaveCount(0)
  expect(await memory(page, ids.boardId)).toBeNull()
  // Undo of the recovery brings the malformed facts back (one step, as any command)...
  expect(await replay(page, 'undo', { notes: ids.notes, music: ids.music, images: ids.images })).toEqual(before)
  await settle(page)
  // ...and they are refused again, safely, with nothing changed.
  expect(await command(page, 'togglePanelFullScreen', ids.images)).toEqual({ ok: false, reason: 'invalid-restoration-state' })
  expect(await snapshot()).toEqual(before)
  // Redo recovers again, and ordinary commands work.
  expect(await replay(page, 'redo', { notes: ids.notes, music: ids.music, images: ids.images })).toEqual(recovered)
  await settle(page)
  expect(await command(page, 'togglePanelFullScreen', ids.images)).toEqual({ ok: true, reason: 'published' })
  await settle(page)
  expect((await read(page, ids.images)).active).toBe(ids.images)
})

test('focus view and visibility sent through myStates.dispatch use the same commands', async ({ page }) => {
  const ids = await setUp(page)
  const R = await read(page, ids.music)
  await page.evaluate((id) => window.myStates!.dispatch({ kind: 'panel.setFocusView', panelId: id, focusView: true }), ids.music)
  await settle(page)
  expect(await read(page, ids.music)).toMatchObject({ focusView: true, facts: { focus: { [ids.music]: { restore: { x: R.rect![0], y: R.rect![1], w: R.rect![2], h: R.rect![3], rotation: 0 } } } } })
  expect((await read(page, ids.music)).rect!.slice(2)).toEqual([520, 210])
  await page.evaluate((id) => window.myStates!.dispatch({ kind: 'panel.setFocusView', panelId: id, focusView: false }), ids.music)
  await settle(page)
  expect(await read(page, ids.music)).toMatchObject({ rect: R.rect, focusView: false, facts: {} })
})

test('reloads: full screen comes back only when the history says it is on', async ({ page }) => {
  const ids = await setUp(page)
  const reloadAndRead = async () => { await page.waitForTimeout(600); await page.reload(); await waitForCanvas(page); await settle(page); return read(page, ids.notes) }
  await command(page, 'togglePanelFullScreen', ids.notes); await settle(page)
  expect((await reloadAndRead()).active).toBe(ids.notes)
  await command(page, 'togglePanelFullScreen', ids.notes); await settle(page)
  expect((await reloadAndRead()).active).toBeNull()
  // Undo of an activation, then reload: not full screen.
  await command(page, 'togglePanelFullScreen', ids.notes); await settle(page)
  await undo(page); await settle(page)
  expect((await reloadAndRead()).active).toBeNull()
  // Undo of an exit, then reload: full screen.
  await command(page, 'togglePanelFullScreen', ids.notes); await settle(page)
  await command(page, 'togglePanelFullScreen', ids.notes); await settle(page)
  await undo(page); await settle(page)
  const reopened = await reloadAndRead()
  expect(reopened.active).toBe(ids.notes)
  expect(await history(page)).toEqual([false, false])
})

test('boards keep their own full screen: A to B to A through the board picker, and new, duplicated and deleted boards', async ({ page }) => {
  const ids = await setUp(page)
  const boardA = (await describeCanvas(page)).board!.name
  await command(page, 'togglePanelFullScreen', ids.notes); await settle(page)
  const memoryA = await memory(page, ids.boardId)
  expect(memoryA).not.toBeNull()
  await createBoardFromToolbar(page, 'Board B')
  await settle(page)
  const onB = await describeCanvas(page)
  const bNotes = onB.panels.find((p) => p.type === 'notes')!.panelId
  expect(await read(page, bNotes)).toMatchObject({ facts: {}, active: null })
  expect(await history(page)).toEqual([expect.any(Boolean), false])
  expect(await memory(page, ids.boardId)).toBe(memoryA)
  // Board B gets its own full screen, then undoes everything it has: none of it is Board A's.
  await command(page, 'togglePanelFullScreen', bNotes); await settle(page)
  expect(JSON.parse((await memory(page, onB.board!.id))!).panelId).toBe(bNotes)
  await page.evaluate(() => { const e = (window as any).__spike.editor; while (e.getCanUndo()) e.undo() })
  await settle(page)
  expect(await read(page, bNotes)).toMatchObject({ facts: {}, active: null })
  expect(await memory(page, ids.boardId)).toBe(memoryA)
  // Back to A: its own full screen, hydrated, and restorable by hand.
  await switchBoard(page, boardA)
  await settle(page)
  expect(await read(page, ids.notes)).toMatchObject({ active: ids.notes })
  await choosePanelMenuItem(await shapeLocator(page, ids.notes), 'Restore previous panel size')
  await settle(page)
  expect(await read(page, ids.notes)).toMatchObject({ rect: [-220, -300, 460, 720], active: null })
  expect(await memory(page, ids.boardId)).toBeNull()
  // A board without memory opens without full screen.
  await switchBoard(page, 'Board B')
  await settle(page)
  expect(await read(page, bNotes)).toMatchObject({ active: null, facts: {} })
})

test('a refused memory write keeps the change and says so', async ({ page }) => {
  const ids = await setUp(page)
  const result = await page.evaluate((id) => {
    const setItem = Storage.prototype.setItem
    Storage.prototype.setItem = function (key: string, value: string) {
      if (key.startsWith('mic:full-screen')) throw new DOMException('full', 'QuotaExceededError')
      return setItem.call(this, key, value)
    }
    ;(window as any).__restoreSetItem = () => { Storage.prototype.setItem = setItem }
    const commands = window.__presentation!.commands()! as Record<string, (...a: unknown[]) => unknown>
    const outcome = commands.togglePanelFullScreen(id)
    return { outcome, canUndo: (window as any).__spike.editor.getCanUndo() }
  }, ids.notes)
  expect(result).toEqual({ outcome: { ok: true, reason: 'published' }, canUndo: true })
  await settle(page)
  expect(await read(page, ids.notes)).toMatchObject({ active: ids.notes })
  await expect(page.getByText(/did not keep the full-screen setting/)).toBeVisible()
  expect(await memory(page, ids.boardId)).toBeNull()
  await page.evaluate(() => (window as any).__restoreSetItem())
})

/** Makes the browser refuse to remove one board's full-screen memory, until `allowRemoval`. */
const refuseRemoval = (page: Page, boardId: string) => page.evaluate((b) => {
  const removeItem = Storage.prototype.removeItem
  Storage.prototype.removeItem = function (key: string) {
    if (key === `mic:full-screen:${b}`) throw new DOMException('refused', 'SecurityError')
    return removeItem.call(this, key)
  }
  ;(window as any).__allowRemoval = () => { Storage.prototype.removeItem = removeItem }
}, boardId)
const allowRemoval = (page: Page) => page.evaluate(() => (window as any).__allowRemoval())
const storedPanel = async (page: Page, boardId: string, panelId: string) => {
  const stored = await readStorage(page, boardId)
  const p = stored.panels.find((x) => x.panelId === panelId)!
  return [Math.round(p.x), Math.round(p.y), Math.round(p.w), Math.round(p.h)]
}

test('a refused removal of full-screen memory: the exit stands, the person is told, a later change clears it', async ({ page }) => {
  const ids = await setUp(page)
  const R = await read(page, ids.notes)
  await command(page, 'togglePanelFullScreen', ids.notes); await settle(page)
  const S = await read(page, ids.notes)
  expect(S.facts).toEqual({ fullScreen: { panelId: ids.notes, restore: { x: R.rect![0], y: R.rect![1], w: R.rect![2], h: R.rect![3], rotation: 0 } } })
  const remembered = await memory(page, ids.boardId)
  expect(JSON.parse(remembered!)).toMatchObject({ panelId: ids.notes, restore: { x: R.rect![0], y: R.rect![1] } })
  await page.waitForTimeout(800)
  await refuseRemoval(page, ids.boardId)
  await choosePanelMenuItem(await shapeLocator(page, ids.notes), 'Restore previous panel size')
  await settle(page)
  // The exit is committed and undoable; history was not cleared.
  expect(await read(page, ids.notes)).toMatchObject({ rect: R.rect, facts: {}, active: null })
  expect(await history(page)).toEqual([true, false])
  await expect(page.getByText(/did not clear the full-screen setting/)).toBeVisible()
  // The old memory is still there; the board itself was saved with the panel back at R.
  expect(await memory(page, ids.boardId)).toBe(remembered)
  await page.waitForTimeout(800)
  expect(await storedPanel(page, ids.boardId, ids.notes)).toEqual(R.rect)
  // Writing is unaffected.
  const body = noteBodyOf(await shapeLocator(page, ids.notes))
  await body.click()
  await page.keyboard.type('Still here.')
  await expect(body).toContainText('Still here.')
  // Once the browser allows it, the next change on the board retries the removal.
  await allowRemoval(page)
  await page.evaluate((id) => window.myStates!.dispatch({ kind: 'panel.move', panelId: id, x: -760, y: -300 }), ids.images)
  await settle(page)
  expect(await memory(page, ids.boardId)).toBeNull()
  await page.waitForTimeout(800)
  await page.reload(); await waitForCanvas(page); await settle(page)
  expect(await read(page, ids.notes)).toMatchObject({ rect: R.rect, active: null, facts: {} })
})

test('a refused removal followed straight away by a reload brings full screen back (a known limitation), and it can be left again', async ({ page }) => {
  const ids = await setUp(page)
  const R = await read(page, ids.notes)
  await command(page, 'togglePanelFullScreen', ids.notes); await settle(page)
  await page.waitForTimeout(800)
  await refuseRemoval(page, ids.boardId)
  await command(page, 'togglePanelFullScreen', ids.notes); await settle(page)
  await page.waitForTimeout(800)
  expect(await storedPanel(page, ids.boardId, ids.notes)).toEqual(R.rect)
  await allowRemoval(page)
  // No change in between, so nothing has retried the removal yet.
  expect(await memory(page, ids.boardId)).not.toBeNull()
  await page.reload(); await waitForCanvas(page); await settle(page)
  // The board was saved at R, but the browser's left-over memory opens it full screen again.
  const reopened = await read(page, ids.notes)
  expect(reopened).toMatchObject({ active: ids.notes, facts: { fullScreen: { panelId: ids.notes, restore: { x: R.rect![0], y: R.rect![1], w: R.rect![2], h: R.rect![3] } } } })
  expect(reopened.rect![2]).toBeGreaterThan(1000)
  // Leaving full screen puts it back at R and clears the memory.
  await choosePanelMenuItem(await shapeLocator(page, ids.notes), 'Restore previous panel size')
  await settle(page)
  expect(await read(page, ids.notes)).toMatchObject({ rect: R.rect, active: null, facts: {} })
  expect(await memory(page, ids.boardId)).toBeNull()
})

test('a refused removal when hiding a full-screen panel does not bring full screen back after a reload', async ({ page }) => {
  const ids = await setUp(page)
  const R = await read(page, ids.notes)
  await command(page, 'togglePanelFullScreen', ids.notes); await settle(page)
  await page.waitForTimeout(800)
  await refuseRemoval(page, ids.boardId)
  await command(page, 'hidePanel', ids.notes); await settle(page)
  await page.waitForTimeout(800)
  await allowRemoval(page)
  expect(await memory(page, ids.boardId)).not.toBeNull()
  await page.reload(); await waitForCanvas(page); await settle(page)
  // The memory names a hidden panel, so it is not taken up.
  expect(await read(page, ids.notes)).toMatchObject({ visible: false, active: null, facts: {} })
  await command(page, 'restorePanel', ids.notes); await settle(page)
  expect(await read(page, ids.notes)).toMatchObject({ rect: R.rect, visible: true, active: null, facts: {} })
})

/** A failure inside tldraw's write, after the change was recorded for undo. */
const failNextWrite = (page: Page) => page.evaluate(() => {
  const e = (window as any).__spike.editor
  const remove = e.sideEffects.registerAfterChangeHandler('instance_page_state', (previous: any, next: any) => {
    if (JSON.stringify(previous.meta) !== JSON.stringify(next.meta)) { remove(); throw new Error('injected failure') }
  })
})

for (const operation of ['full screen on', 'full screen switch', 'focus view on', 'restore default size'] as const) {
  test(`a failure during "${operation}" is taken back with its facts, and work carries on`, async ({ page }) => {
    const ids = await setUp(page)
    // An earlier valid change still waiting to be saved, and writing typed just before.
    await page.evaluate((id) => window.myStates!.dispatch({ kind: 'panel.move', panelId: id, x: -240, y: -300 }), ids.images)
    if (operation === 'full screen switch' || operation === 'restore default size') { await command(page, 'togglePanelFullScreen', ids.notes); await settle(page) }
    const body = noteBodyOf(await shapeLocator(page, ids.notes))
    if (operation !== 'full screen switch' && operation !== 'restore default size') {
      await page.evaluate(() => { (window as any).__spike.editor.selectNone() })
      await body.click()
      await page.keyboard.type('Kept writing.')
    }
    await page.waitForTimeout(700)
    const before = { notes: await read(page, ids.notes), images: await read(page, ids.images), music: await read(page, ids.music) }
    const memoryBefore = await memory(page, ids.boardId)
    await failNextWrite(page)
    const outcome = operation === 'full screen on' ? await command(page, 'togglePanelFullScreen', ids.notes)
      : operation === 'full screen switch' ? await command(page, 'togglePanelFullScreen', ids.images)
        : operation === 'focus view on' ? await command(page, 'togglePanelFocusView', ids.music)
          : await command(page, 'restorePanelDefaultSize', ids.notes)
    expect(outcome).toEqual({ ok: false, reason: 'contained' })
    await settle(page)
    expect({ notes: await read(page, ids.notes), images: await read(page, ids.images), music: await read(page, ids.music) }).toEqual(before)
    expect(await history(page)).toEqual([false, false])
    expect(await memory(page, ids.boardId)).toBe(memoryBefore)
    await expect(page.getByText(/Canvas undo history has been cleared/)).toBeVisible()
    // Carries on: the same command now works.
    const retry = operation === 'full screen on' ? await command(page, 'togglePanelFullScreen', ids.notes)
      : operation === 'full screen switch' ? await command(page, 'togglePanelFullScreen', ids.images)
        : operation === 'focus view on' ? await command(page, 'togglePanelFocusView', ids.music)
          : await command(page, 'restorePanelDefaultSize', ids.notes)
    expect(retry).toEqual({ ok: true, reason: 'published' })
    await page.waitForTimeout(800)
    const stored = await readStorage(page, ids.boardId)
    // The earlier unsaved move was saved, not lost (after a switch, Images is now full screen).
    const storedX = stored.panels.find((p) => p.panelId === ids.images)!.x
    expect(Math.round(storedX)).toBe(operation === 'full screen switch' ? (await read(page, ids.images)).rect![0] : -240)
  })
}

test('while the canvas is stopped, presentation commands change nothing and leave nothing behind', async ({ page }) => {
  const ids = await setUp(page)
  await command(page, 'togglePanelFullScreen', ids.notes); await settle(page)
  // Undo history that cannot be cleared after a failure stops the canvas.
  await page.evaluate(() => { (window as any).__spike.editor.clearHistory = () => { throw new Error('injected: cannot clear') } })
  await failNextWrite(page)
  expect(await command(page, 'togglePanelFocusView', ids.music)).toEqual({ ok: false, reason: 'unsafe' })
  const before = { notes: await read(page, ids.notes), music: await read(page, ids.music), images: await read(page, ids.images) }
  const memoryBefore = await memory(page, ids.boardId)
  const attempts = [
    await command(page, 'togglePanelFullScreen', ids.notes),
    await command(page, 'togglePanelFullScreen', ids.images),
    await command(page, 'togglePanelFocusView', ids.music),
    await command(page, 'restorePanelDefaultSize', ids.notes),
    await command(page, 'hidePanel', ids.images),
    await command(page, 'restorePanel', ids.images),
  ]
  page.once('dialog', (d) => void d.accept())
  await command(page, 'resetPanelLayout')
  const api = await page.evaluate((id) => window.myStates!.dispatch({ kind: 'panel.setFocusView', panelId: id, focusView: true }).then(() => 'done', (e: Error) => e.message), ids.music)
  await settle(page)
  for (const attempt of attempts) expect(attempt).toEqual({ ok: false, reason: 'canvas-unsafe' })
  expect(api).toMatch(/canvas is paused/)
  expect({ notes: await read(page, ids.notes), music: await read(page, ids.music), images: await read(page, ids.images) }).toEqual(before)
  expect(await memory(page, ids.boardId)).toBe(memoryBefore)
  // Writing still works in the open note.
  const body = noteBodyOf(await shapeLocator(page, ids.notes))
  await body.click()
  await page.keyboard.type(' still writing')
  await expect(body).toContainText('still writing')
})

test('Editor mode and Moment View leave the facts coherent', async ({ page }) => {
  const ids = await setUp(page)
  await command(page, 'togglePanelFocusView', ids.music); await settle(page)
  const F = await read(page, ids.music)
  await command(page, 'togglePanelFullScreen', ids.notes); await settle(page)
  // Entering Editor mode puts an expanded panel back (existing behaviour), now as one step with its facts.
  await page.getByRole('group', { name: 'View' }).getByRole('button', { name: 'Editor' }).click()
  await page.waitForTimeout(600)
  await page.getByRole('group', { name: 'View' }).getByRole('button', { name: 'Canvas' }).click()
  await settle(page)
  expect(await read(page, ids.notes)).toMatchObject({ rect: [-220, -300, 460, 720], active: null })
  expect(await read(page, ids.music)).toEqual({ ...F, facts: (await read(page, ids.music)).facts })
  expect((await read(page, ids.music)).facts).toEqual({ focus: (F.facts as { focus: unknown }).focus })
  // Moment View neither uses nor changes them.
  await command(page, 'togglePanelFullScreen', ids.notes); await settle(page)
  const S = { notes: await read(page, ids.notes), music: await read(page, ids.music) }
  const [canUndo] = await history(page)
  await page.getByRole('button', { name: 'Board and panel options' }).click()
  await page.getByRole('menuitem', { name: 'Prepare board for screenshot' }).click()
  await expect(page.locator('.app-chrome')).toBeHidden()
  await page.keyboard.press('Escape')
  await expect(page.locator('.app-chrome')).toBeVisible()
  await settle(page)
  expect({ notes: await read(page, ids.notes), music: await read(page, ids.music) }).toEqual(S)
  expect((await history(page))[0]).toBe(canUndo)
})

test('a full-screen change adds no board write of its own', async ({ page }) => {
  await page.addInitScript(() => {
    const counter = window as unknown as { __boardWrites: number }
    counter.__boardWrites = 0
    const put = IDBObjectStore.prototype.put
    IDBObjectStore.prototype.put = function (this: IDBObjectStore, ...args: Parameters<typeof put>) {
      if (this.name === 'boards') counter.__boardWrites++
      return put.apply(this, args)
    } as typeof put
  })
  const ids = await setUp(page)
  await page.waitForTimeout(800)
  await page.evaluate(() => { (window as unknown as { __boardWrites: number }).__boardWrites = 0 })
  await page.evaluate((id) => window.myStates!.dispatch({ kind: 'panel.move', panelId: id, x: -240, y: -300 }), ids.images)
  // A rejected command and a full-screen change straight after an unsaved move.
  expect(await command(page, 'togglePanelFullScreen', 'no-such-panel')).toEqual({ ok: false, reason: 'missing-panel' })
  await command(page, 'togglePanelFullScreen', ids.notes)
  await page.waitForTimeout(1200)
  // The debounced save, and possibly one more for the refit to the window: never one before the change.
  expect(await page.evaluate(() => (window as unknown as { __boardWrites: number }).__boardWrites)).toBeLessThanOrEqual(2)
})
