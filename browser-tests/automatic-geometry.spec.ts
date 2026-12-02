import { expect, test, type Page } from '@playwright/test'
import { choosePanelMenuItem, createBoardFromToolbar, describeCanvas, dispatch, openApp, readStorage, switchBoard, waitForCanvas } from './helpers'

/**
 * Stage 1, Step 4: automatic geometry and undo history.
 *
 * - Full screen keeps filling the window as the window, camera and toolbar
 *   change, outside the undo history (category C).
 * - Music's search put away is an undo step with its fitted height; showing
 *   it again is one too (D2, D5, D6).
 * - A Music focus view's fitted height joins the focus step.
 * - A new panel grows when first used, as an undo step, and only for a new
 *   event -- never because undo left it short (D8).
 *
 * Records are read at the moment history replays them (`replay`), before any
 * effect runs, and again once settled. Comparisons are exact.
 */

type Snap = { rect: number[]; focusView: boolean; visible: boolean; locked: boolean; facts: unknown; active: string | null; collapsed: boolean; canUndo: boolean; canRedo: boolean }
const track = { id: 't1', uri: 'spotify:track:4uLU6hMCjMI75M1A2tKUQC', name: 'Both Sides Now', artists: 'Joni Mitchell', album: 'Clouds', url: 'https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC', image: null, durationMs: 180000 }
const settle = (page: Page, ms = 500) => page.waitForTimeout(ms)

async function setUp(page: Page) {
  await page.route('**/api/spotify/**', (route) => route.fulfill({ json: { items: [] } }))
  await openApp(page)
  const { panels, board } = await describeCanvas(page)
  const of = (type: string) => panels.find((p) => p.type === type)!.panelId
  return { notes: of('notes'), music: of('spotify'), images: of('slideshow'), boardId: board!.id }
}

const SNAP = `(() => {
  const e = window.__spike.editor
  return (id) => {
    const s = e.getCurrentPageShapes().find((x) => x.props.panelId === id)
    const r = window.__presentation.restoration.readHere()
    const facts = r.status === 'valid' ? r.state : r
    return {
      rect: s ? [s.x, s.y, s.props.w, s.props.h] : [],
      focusView: s ? s.props.focusView : false,
      visible: s ? s.props.visible : false,
      locked: s ? s.isLocked : false,
      facts,
      active: window.__presentation.restoration.activeFullScreenHere(),
      collapsed: !!(facts.searchCollapse && facts.searchCollapse[id]),
      canUndo: e.getCanUndo(),
      canRedo: e.getCanRedo(),
    }
  }
})()`
const read = (page: Page, panelId: string): Promise<Snap> => page.evaluate(({ id, src }) => (0, eval)(src)(id), { id: panelId, src: SNAP })
/** Undo, redo or a command, and the panel read in the same moment (before effects). */
const replay = (page: Page, panelId: string, action: 'undo' | 'redo' | { command: string; args: unknown[] }): Promise<Snap & { outcome?: unknown }> => page.evaluate(({ id, action, src }) => {
  const e = (window as any).__spike.editor
  let outcome: unknown
  if (typeof action === 'string') e[action]()
  else outcome = (window.__presentation!.commands()! as any)[action.command](...action.args)
  return { ...(0, eval)(src)(id), outcome: outcome === undefined ? undefined : JSON.parse(JSON.stringify(outcome)) }
}, { id: panelId, action, src: SNAP })
const command = (page: Page, name: string, ...args: unknown[]) => page.evaluate(({ name, args }) => JSON.parse(JSON.stringify((window.__presentation!.commands()! as any)[name](...args) ?? null)), { name, args })
const undo = (page: Page) => page.evaluate(() => { (window as any).__spike.editor.undo() })
const redo = (page: Page) => page.evaluate(() => { (window as any).__spike.editor.redo() })
const shapeLocator = async (page: Page, panelId: string) => {
  const id = await page.evaluate((p) => (window as any).__spike.editor.getCurrentPageShapes().find((x: any) => x.props.panelId === p).id, panelId)
  return page.locator(`.tl-shape[data-shape-id="${id}"]`)
}
/** Counts writes to one panel's record from now on. */
const countWrites = (page: Page, panelId: string) => page.evaluate((id) => {
  const e = (window as any).__spike.editor
  const shapeId = e.getCurrentPageShapes().find((x: any) => x.props.panelId === id).id
  const w = window as any
  w.__stopWrites?.()
  w.__writes = 0
  w.__stopWrites = e.sideEffects.registerAfterChangeHandler('shape', (_prev: any, next: any) => { if (next.id === shapeId) w.__writes++ })
}, panelId)
const writes = (page: Page) => page.evaluate(() => (window as any).__writes as number)
/** The panel on screen against the window below the flush toolbar. */
const fill = (page: Page, panelId: string) => page.evaluate((id) => {
  const e = (window as any).__spike.editor
  const s = e.getCurrentPageShapes().find((x: any) => x.props.panelId === id)
  const tl = e.pageToScreen({ x: s.x, y: s.y })
  const br = e.pageToScreen({ x: s.x + s.props.w, y: s.y + s.props.h })
  const chrome = document.querySelector('.app-chrome')!.getBoundingClientRect()
  const round = (n: number) => Math.round(n * 1000) / 1000
  return { panel: [tl.x, tl.y, br.x, br.y].map(round), window: [0, round(chrome.bottom), innerWidth, innerHeight] }
}, panelId)
const expectFills = async (page: Page, panelId: string) => {
  const { panel, window } = await fill(page, panelId)
  expect(panel).toEqual(window)
}
const R = (s: Snap) => ({ x: s.rect[0], y: s.rect[1], w: s.rect[2], h: s.rect[3], rotation: 0 })
/** The presentation recovery saved with the board (Step 5), or undefined. */
const storedRecovery = (page: Page, boardId: string) => page.evaluate((b) => new Promise<any>((resolve) => {
  const open = indexedDB.open('my-states')
  open.onsuccess = () => {
    const get = open.result.transaction('boards').objectStore('boards').get(b)
    get.onsuccess = () => { open.result.close(); resolve(get.result?.local?.presentationRecovery) }
  }
}), boardId)
/** A redo branch to keep an eye on: an unrelated recorded move, undone. */
const makeRedoBranch = async (page: Page, panelId: string) => {
  const before = (await describeCanvas(page)).panels.find((p) => p.panelId === panelId)!
  await dispatch(page, { kind: 'panel.move', panelId, x: before.x - 40, y: before.y })
  await undo(page)
}

test.describe('full screen follows the window', () => {
  test('activation writes once; undo and redo at the same window replay exactly with no refit', async ({ page }) => {
    const ids = await setUp(page)
    const r = await read(page, ids.notes)
    await countWrites(page, ids.notes)
    const published = await replay(page, ids.notes, { command: 'togglePanelFullScreen', args: [ids.notes] })
    await settle(page)
    expect((await read(page, ids.notes)).rect).toEqual(published.rect)
    expect(await writes(page)).toBe(1)
    await expectFills(page, ids.notes)
    const u = await replay(page, ids.notes, 'undo'); await settle(page)
    expect(u.rect).toEqual(r.rect)
    const rd = await replay(page, ids.notes, 'redo'); await settle(page)
    expect(rd.rect).toEqual(published.rect)
    expect((await read(page, ids.notes)).rect).toEqual(published.rect)
    expect(await writes(page)).toBe(3)
    const exit = await replay(page, ids.notes, { command: 'togglePanelFullScreen', args: [ids.notes] })
    expect(exit.rect).toEqual(r.rect)
  })

  test('width, height and both: the panel keeps filling the window, outside undo, redo kept; exit gives R exactly', async ({ page }) => {
    const ids = await setUp(page)
    const r = await read(page, ids.notes)
    await command(page, 'togglePanelFullScreen', ids.notes); await settle(page)
    await makeRedoBranch(page, ids.images)
    const history = await read(page, ids.notes)
    expect([history.canUndo, history.canRedo]).toEqual([true, true])
    for (const [w, h] of [[1200, 900], [1200, 700], [1000, 640], [1440, 900]] as const) {
      await page.setViewportSize({ width: w, height: h }); await settle(page, 700)
      await expectFills(page, ids.notes)
      const now = await read(page, ids.notes)
      expect([now.canUndo, now.canRedo]).toEqual([true, true])
      expect(now.facts).toEqual(history.facts)
    }
    const exit = await replay(page, ids.notes, { command: 'togglePanelFullScreen', args: [ids.notes] })
    expect(exit.rect).toEqual(r.rect)
  })

  test('panning and zooming keep it filling the window; several refits, then R exactly', async ({ page }) => {
    const ids = await setUp(page)
    const r = await read(page, ids.notes)
    await command(page, 'togglePanelFullScreen', ids.notes); await settle(page)
    await makeRedoBranch(page, ids.images)
    for (const move of [{ dx: 120, dy: 60, z: null }, { dx: -300, dy: 10, z: 0.7 }, { dx: 0, dy: 0, z: 1.3 }]) {
      await page.evaluate((m) => { const e = (window as any).__spike.editor; const c = e.getCamera(); e.setCamera({ x: c.x + m.dx, y: c.y + m.dy, z: m.z ?? c.z }) }, move)
      await settle(page, 600)
      await expectFills(page, ids.notes)
      expect((await read(page, ids.notes)).canRedo).toBe(true)
    }
    expect((await read(page, ids.notes)).facts).toEqual({ fullScreen: { panelId: ids.notes, restore: R(r) } })
    const exit = await replay(page, ids.notes, { command: 'togglePanelFullScreen', args: [ids.notes] })
    expect(exit.rect).toEqual(r.rect)
  })

  test('replay at a different window: history gives back exactly what it recorded, then it fills the new window', async ({ page }) => {
    const ids = await setUp(page)
    const r = await read(page, ids.notes)
    const published = await replay(page, ids.notes, { command: 'togglePanelFullScreen', args: [ids.notes] }); await settle(page)
    await command(page, 'togglePanelFullScreen', ids.notes); await settle(page)
    await page.setViewportSize({ width: 1100, height: 720 }); await settle(page, 700)
    // Undo of the exit: the full-screen record as it was recorded, then refitted.
    const undoExit = await replay(page, ids.notes, 'undo')
    expect(undoExit.rect).toEqual(published.rect)
    await settle(page, 700)
    await expectFills(page, ids.notes)
    await undo(page); await settle(page)
    expect((await read(page, ids.notes)).rect).toEqual(r.rect)
    await page.setViewportSize({ width: 1440, height: 900 }); await settle(page, 700)
    const redoActivation = await replay(page, ids.notes, 'redo')
    expect(redoActivation.rect).toEqual(published.rect)
    await settle(page, 700)
    await expectFills(page, ids.notes)
    expect((await read(page, ids.notes)).canRedo).toBe(true)
  })

  test('switch, hide, delete, focus underneath and Reset layout undo all settle filling the window, facts exact', async ({ page }) => {
    const ids = await setUp(page)
    const images = await read(page, ids.images)
    await command(page, 'togglePanelFullScreen', ids.notes); await settle(page)
    await command(page, 'togglePanelFullScreen', ids.images); await settle(page)
    await expectFills(page, ids.images)
    await page.setViewportSize({ width: 1200, height: 760 }); await settle(page, 700)
    await undo(page); await settle(page, 700)
    await expectFills(page, ids.notes)
    expect((await read(page, ids.images)).rect).toEqual(images.rect)
    await command(page, 'hidePanel', ids.notes); await settle(page)
    await undo(page); await settle(page, 700)
    await expectFills(page, ids.notes)
    await page.evaluate((id) => { const e = (window as any).__spike.editor; e.markHistoryStoppingPoint('del'); e.deleteShapes([e.getCurrentPageShapes().find((x: any) => x.props.panelId === id).id]) }, ids.notes)
    await page.setViewportSize({ width: 1440, height: 900 }); await settle(page, 600)
    await undo(page); await settle(page, 700)
    await expectFills(page, ids.notes)
    // Music focused, then full screen above it.
    await command(page, 'togglePanelFullScreen', ids.notes); await settle(page)
    await command(page, 'togglePanelFocusView', ids.music); await settle(page)
    const focused = await read(page, ids.music)
    await command(page, 'togglePanelFullScreen', ids.music); await settle(page)
    await expectFills(page, ids.music)
    await command(page, 'togglePanelFullScreen', ids.music); await settle(page)
    expect((await read(page, ids.music)).rect).toEqual(focused.rect)
    // Reset layout moves the camera; undo brings full screen back filling the window as it is now.
    await command(page, 'togglePanelFullScreen', ids.notes); await settle(page)
    const S = await read(page, ids.notes)
    page.once('dialog', (d) => void d.accept())
    await command(page, 'resetPanelLayout'); await settle(page)
    const reset = await read(page, ids.notes)
    const u = await replay(page, ids.notes, 'undo')
    expect(u.rect).toEqual(S.rect)
    expect(u.facts).toEqual(S.facts)
    await settle(page, 700)
    await expectFills(page, ids.notes)
    expect((await read(page, ids.notes)).facts).toEqual(S.facts)
    const rd = await replay(page, ids.notes, 'redo')
    expect(rd.rect).toEqual(reset.rect)
    expect(rd.facts).toEqual(reset.facts)
  })

  test('no maintenance while read-only (Moment View), during a drag, or while the canvas is stopped', async ({ page }) => {
    const ids = await setUp(page)
    await command(page, 'togglePanelFullScreen', ids.notes); await settle(page)
    // Moment View: read-only. The window changes; nothing is written until it ends.
    await page.getByRole('button', { name: 'Board and panel options' }).click()
    await page.getByRole('menuitem', { name: 'Prepare board for screenshot' }).click()
    await countWrites(page, ids.notes)
    await page.setViewportSize({ width: 1200, height: 800 }); await settle(page, 600)
    expect(await writes(page)).toBe(0)
    await page.keyboard.press('Escape'); await settle(page, 700)
    await expectFills(page, ids.notes)
    // A drag under way: no write until it ends, then the panel is fitted again.
    const header = (await shapeLocator(page, ids.notes)).locator('.card-header').first()
    const box = (await header.boundingBox())!
    await page.mouse.move(box.x + 200, box.y + box.height / 2)
    await page.mouse.down()
    await page.mouse.move(box.x + 260, box.y + 40, { steps: 5 })
    await countWrites(page, ids.notes)
    await page.setViewportSize({ width: 1300, height: 820 }); await settle(page, 600)
    const duringDrag = await writes(page)
    await page.keyboard.press('Escape')
    await page.mouse.up(); await settle(page, 700)
    expect(duringDrag).toBeLessThanOrEqual(5) // the drag's own moves only (records changed by tldraw while dragging)
    await expectFills(page, ids.notes)
    // Stopped canvas: no maintenance at all.
    await page.evaluate(() => {
      const e = (window as any).__spike.editor
      e.clearHistory = () => { throw new Error('injected: cannot clear') }
      const remove = e.sideEffects.registerAfterChangeHandler('instance_page_state', (p: any, n: any) => { if (JSON.stringify(p.meta) !== JSON.stringify(n.meta)) { remove(); throw new Error('injected') } })
    })
    expect(await command(page, 'togglePanelFocusView', ids.music)).toMatchObject({ ok: false, reason: 'unsafe' })
    await countWrites(page, ids.notes)
    await page.setViewportSize({ width: 1100, height: 700 }); await settle(page, 600)
    expect(await writes(page)).toBe(0)
  })
})

test.describe('Music search put away', () => {
  async function withMusic(page: Page) {
    const ids = await setUp(page)
    await dispatch(page, { kind: 'panel.update', panelId: ids.music, config: { track } })
    await settle(page, 1200)
    return ids
  }
  const hide = async (page: Page, panelId: string) => choosePanelMenuItem(await shapeLocator(page, panelId), 'Show the search')
  const findMusic = async (page: Page, panelId: string) => (await shapeLocator(page, panelId)).getByRole('button', { name: 'Find music' })
  const searchField = async (page: Page, panelId: string) => (await shapeLocator(page, panelId)).getByLabel('Search playlists')

  test('hiding fits the panel in the same step as the fact; undo and redo bring search and height back together', async ({ page }) => {
    const ids = await withMusic(page)
    await makeRedoBranch(page, ids.images)
    const r = await read(page, ids.music)
    const hidden = await replay(page, ids.music, { command: 'hideSearch', args: [ids.music] })
    expect(hidden.outcome).toMatchObject({ ok: true, reason: 'published', amendment: 'applied' })
    expect(hidden.collapsed).toBe(true)
    expect(hidden.rect[3]).toBeLessThan(r.rect[3])
    expect(hidden.facts).toEqual({ searchCollapse: { [ids.music]: { restoreHeight: r.rect[3] } } })
    await settle(page)
    const C = await read(page, ids.music)
    expect(C.rect).toEqual(hidden.rect)
    await expect(await findMusic(page, ids.music)).toBeVisible()
    const u = await replay(page, ids.music, 'undo')
    expect(u).toMatchObject({ rect: r.rect, collapsed: false, facts: {} })
    await settle(page)
    expect((await read(page, ids.music)).rect).toEqual(r.rect)
    await expect(await searchField(page, ids.music)).toBeVisible()
    const rd = await replay(page, ids.music, 'redo')
    expect(rd).toMatchObject({ rect: C.rect, collapsed: true })
    await settle(page)
    expect((await read(page, ids.music)).rect).toEqual(C.rect)
    // Show: one step, back to R; undo gives C and the collapse back.
    const shown = await replay(page, ids.music, { command: 'showSearch', args: [ids.music] })
    expect(shown).toMatchObject({ rect: r.rect, collapsed: false, facts: {} })
    const u2 = await replay(page, ids.music, 'undo')
    expect(u2).toMatchObject({ rect: C.rect, collapsed: true })
    await settle(page)
    expect((await read(page, ids.music)).rect).toEqual(C.rect)
  })

  test('manual enlargement survives showing the search; a manual reduction gives the search its height back', async ({ page }) => {
    const ids = await withMusic(page)
    const r = await read(page, ids.music)
    await hide(page, ids.music); await settle(page)
    const C = await read(page, ids.music)
    await dispatch(page, { kind: 'panel.resize', panelId: ids.music, w: 460, h: r.rect[3] + 80 }); await settle(page)
    // Zoom: a panel resized by hand is not pulled back to the player.
    await page.evaluate(() => { const e = (window as any).__spike.editor; e.setCamera({ ...e.getCamera(), z: 0.7 }) }); await settle(page, 700)
    expect((await read(page, ids.music)).rect[3]).toBe(r.rect[3] + 80)
    await (await findMusic(page, ids.music)).click(); await settle(page)
    expect((await read(page, ids.music)).rect[3]).toBe(r.rect[3] + 80)
    await undo(page); await settle(page)
    await dispatch(page, { kind: 'panel.resize', panelId: ids.music, w: 460, h: C.rect[3] - 20 }); await settle(page)
    await command(page, 'showSearch', ids.music); await settle(page)
    expect((await read(page, ids.music)).rect[3]).toBe(r.rect[3])
  })

  test('collapse below focus view and full screen: R → C → F → S → F → C → R, and Find music in full screen', async ({ page }) => {
    const ids = await withMusic(page)
    const r = await read(page, ids.music)
    await hide(page, ids.music); await settle(page)
    const C = await read(page, ids.music)
    const F = await replay(page, ids.music, { command: 'togglePanelFocusView', args: [ids.music] })
    expect(F.outcome).toMatchObject({ ok: true, amendment: 'applied' })
    expect(F.facts).toMatchObject({ searchCollapse: { [ids.music]: { restoreHeight: r.rect[3] } }, focus: { [ids.music]: { restore: R(C) } } })
    await settle(page)
    const Fs = await read(page, ids.music)
    expect(Fs.rect).toEqual(F.rect)
    await command(page, 'togglePanelFullScreen', ids.music); await settle(page)
    await expectFills(page, ids.music)
    await command(page, 'togglePanelFullScreen', ids.music); await settle(page)
    expect((await read(page, ids.music)).rect).toEqual(Fs.rect)
    await command(page, 'togglePanelFocusView', ids.music); await settle(page)
    expect(await read(page, ids.music)).toMatchObject({ rect: C.rect, collapsed: true, focusView: false })
    await command(page, 'showSearch', ids.music); await settle(page)
    expect(await read(page, ids.music)).toMatchObject({ rect: r.rect, collapsed: false, facts: {} })
    // R → C → S → Find music (D5) → exit: full height with the search; undo puts the collapse back.
    await hide(page, ids.music); await settle(page)
    await command(page, 'togglePanelFullScreen', ids.music); await settle(page)
    const S = await read(page, ids.music)
    await (await findMusic(page, ids.music)).click(); await settle(page)
    const shownInFull = await read(page, ids.music)
    expect(shownInFull).toMatchObject({ rect: S.rect, collapsed: false, facts: { fullScreen: { panelId: ids.music, restore: { ...R(C), h: r.rect[3] } } } })
    await command(page, 'togglePanelFullScreen', ids.music); await settle(page)
    expect(await read(page, ids.music)).toMatchObject({ rect: [C.rect[0], C.rect[1], C.rect[2], r.rect[3]], collapsed: false })
    await undo(page); await undo(page); await settle(page)
    expect(await read(page, ids.music)).toMatchObject({ rect: S.rect, collapsed: true })
  })

  test('clearing the music ends the collapse in the same step; resets, hide and show, delete and copy', async ({ page }) => {
    const ids = await withMusic(page)
    const r = await read(page, ids.music)
    await hide(page, ids.music); await settle(page)
    const C = await read(page, ids.music)
    const cleared = await replay(page, ids.music, { command: 'clearMusic', args: [ids.music] })
    expect(cleared).toMatchObject({ rect: r.rect, collapsed: false, facts: {} })
    const u = await replay(page, ids.music, 'undo')
    expect(u).toMatchObject({ rect: C.rect, collapsed: true })
    await settle(page)
    // Hide and show the panel: the collapse stays.
    await command(page, 'hidePanel', ids.music); await command(page, 'restorePanel', ids.music); await settle(page)
    expect(await read(page, ids.music)).toMatchObject({ rect: C.rect, collapsed: true })
    // Restore default size: the panel's facts go with it.
    await command(page, 'restorePanelDefaultSize', ids.music); await settle(page)
    expect(await read(page, ids.music)).toMatchObject({ collapsed: false, facts: {} })
    await undo(page); await settle(page)
    // Reset layout clears everything.
    page.once('dialog', (d) => void d.accept())
    await command(page, 'resetPanelLayout'); await settle(page)
    expect(await read(page, ids.music)).toMatchObject({ collapsed: false, facts: {} })
    await undo(page); await settle(page)
    expect((await read(page, ids.music)).collapsed).toBe(true)
    // Deleted: dormant entry, back with undo.
    await page.evaluate((id) => { const e = (window as any).__spike.editor; e.markHistoryStoppingPoint('del'); e.deleteShapes([e.getCurrentPageShapes().find((x: any) => x.props.panelId === id).id]) }, ids.music)
    await undo(page); await settle(page)
    expect(await read(page, ids.music)).toMatchObject({ rect: C.rect, collapsed: true })
  })

  test('reload, and switching boards A to B to A: the search stays put away with its remembered height (Step 5)', async ({ page }) => {
    const ids = await withMusic(page)
    const r = await read(page, ids.music)
    await hide(page, ids.music); await settle(page, 900)
    const C = await read(page, ids.music)
    await page.reload(); await waitForCanvas(page); await settle(page, 1200)
    // The collapse and its remembered height come back with the board; no undo step.
    expect(await read(page, ids.music)).toMatchObject({ rect: C.rect, collapsed: true, facts: C.facts, canUndo: false })
    await expect(await findMusic(page, ids.music)).toBeVisible()
    // A to B to A: the same.
    const boardA = (await describeCanvas(page)).board!.name
    await createBoardFromToolbar(page, 'Board B'); await settle(page)
    const bMusic = (await describeCanvas(page)).panels.find((p) => p.type === 'spotify')!.panelId
    expect(await read(page, bMusic)).toMatchObject({ collapsed: false, facts: {} })
    await switchBoard(page, boardA); await settle(page, 1200)
    expect(await read(page, ids.music)).toMatchObject({ rect: C.rect, collapsed: true, facts: C.facts })
    // Showing the search gives back the height it had before.
    await command(page, 'showSearch', ids.music); await settle(page)
    expect(await read(page, ids.music)).toMatchObject({ rect: r.rect, collapsed: false, facts: {} })
  })

  test('malformed search facts are refused; Reset layout recovers', async ({ page }) => {
    const ids = await withMusic(page)
    await page.evaluate((id) => {
      const e = (window as any).__spike.editor
      const st = e.getCurrentPageState()
      e.run(() => e.store.put([{ ...st, meta: { ...st.meta, myStatesPresentation: { searchCollapse: { [id]: { restoreHeight: 'tall' } } } } }]), { history: 'ignore' })
    }, ids.music)
    expect(await command(page, 'hideSearch', ids.music)).toEqual({ ok: false, reason: 'invalid-restoration-state' })
    expect(await command(page, 'showSearch', ids.music)).toEqual({ ok: false, reason: 'invalid-restoration-state' })
    page.once('dialog', (d) => void d.accept())
    await command(page, 'resetPanelLayout'); await settle(page)
    expect(await command(page, 'hideSearch', ids.music)).toMatchObject({ ok: true })
  })
})

test.describe('fitted heights', () => {
  test('a Music focus view is fitted in the same step; undo and redo give exactly R and the fitted height', async ({ page }) => {
    const ids = await setUp(page)
    await dispatch(page, { kind: 'panel.update', panelId: ids.music, config: { track } }); await settle(page, 1200)
    await makeRedoBranch(page, ids.images)
    const r = await read(page, ids.music)
    await countWrites(page, ids.music)
    const F = await replay(page, ids.music, { command: 'togglePanelFocusView', args: [ids.music] })
    expect(F.outcome).toMatchObject({ ok: true, amendment: 'applied' })
    expect(F.rect[2]).toBe(520)
    expect(F.rect[3]).not.toBe(210)
    await settle(page)
    expect((await read(page, ids.music)).rect).toEqual(F.rect)
    expect(await writes(page)).toBe(2) // the command, and its measured height
    expect((await replay(page, ids.music, 'undo')).rect).toEqual(r.rect)
    const rd = await replay(page, ids.music, 'redo')
    expect(rd.rect).toEqual(F.rect)
    await settle(page)
    expect((await read(page, ids.music)).rect).toEqual(F.rect)
    expect(await writes(page)).toBe(4) // undo and redo only: nothing refitted after replay
  })

  test('zoom keeps a fitted panel fitted outside undo; history putting back a height from another zoom is corrected', async ({ page }) => {
    const ids = await setUp(page)
    await dispatch(page, { kind: 'panel.update', panelId: ids.music, config: { track } }); await settle(page, 1200)
    await command(page, 'togglePanelFocusView', ids.music); await settle(page)
    const atOne = await read(page, ids.music)
    await page.evaluate(() => { const e = (window as any).__spike.editor; e.setCamera({ ...e.getCamera(), z: 0.6 }) }); await settle(page, 800)
    const atPointSix = await read(page, ids.music)
    expect(atPointSix.rect[3]).not.toBe(atOne.rect[3])
    expect([atPointSix.canUndo, atPointSix.canRedo]).toEqual([atOne.canUndo, atOne.canRedo])
    // A recorded move at 0.6, then back to zoom 1 (refit), then undo the move: history puts back the 0.6 height.
    await dispatch(page, { kind: 'panel.move', panelId: ids.music, x: atPointSix.rect[0] + 30, y: atPointSix.rect[1] })
    await page.evaluate(() => { const e = (window as any).__spike.editor; e.setCamera({ ...e.getCamera(), z: 1 }) }); await settle(page, 800)
    const back = await read(page, ids.music)
    const u = await replay(page, ids.music, 'undo')
    expect(u.rect[3]).toBe(atPointSix.rect[3])
    await settle(page, 800)
    expect((await read(page, ids.music)).rect[3]).toBe(back.rect[3])
    // Leaving focus view still gives R exactly.
    const leave = await replay(page, ids.music, { command: 'togglePanelFocusView', args: [ids.music] })
    expect(leave.rect).toEqual([280, -300, 460, 720])
  })

  test('the measured height: skipped after an intervening write, failure contained, no-op', async ({ page }) => {
    const ids = await setUp(page)
    await dispatch(page, { kind: 'panel.update', panelId: ids.music, config: { track } }); await settle(page, 1200)
    const result = await page.evaluate(({ music, images }) => {
      const e = (window as any).__spike.editor
      const p = window.__presentation!
      const out: Record<string, unknown> = {}
      // A write in between: the height is not added.
      out.intervening = p.amendHere(music, () => { const s = e.getCurrentPageShapes().find((x: any) => x.props.panelId === images); e.updateShapes([{ id: s.id, type: s.type, x: s.x + 1 }]) }, () => 500)
      // Nothing measured; the same height.
      out.unavailable = p.amendHere(music, () => {}, () => undefined)
      const h = e.getCurrentPageShapes().find((x: any) => x.props.panelId === music).props.h
      out.noop = p.amendHere(music, () => {}, () => h)
      // The write fails: contained, records kept, undo cleared.
      e.markHistoryStoppingPoint('a command')
      const remove = e.sideEffects.registerAfterChangeHandler('shape', (_prev: any, next: any) => { if (next.props?.panelId === music) { remove(); throw new Error('injected') } })
      out.failed = p.amendHere(music, () => {}, () => h + 40)
      out.afterFailure = { h: e.getCurrentPageShapes().find((x: any) => x.props.panelId === music).props.h, canUndo: e.getCanUndo(), canRedo: e.getCanRedo(), safe: p.safety().status }
      // An invalid height is refused by validation; a measurement that throws measures nothing.
      out.rejected = p.amendHere(music, () => {}, () => -5)
      out.measureThrows = p.amendHere(music, () => {}, () => { throw new Error('layout gone') })
      return JSON.parse(JSON.stringify(out))
    }, ids)
    expect(result.intervening).toEqual({ status: 'skipped', detail: 'intervening-change' })
    expect(result.unavailable).toEqual({ status: 'unavailable' })
    expect(result.noop).toEqual({ status: 'not-needed' })
    expect(result.failed).toMatchObject({ status: 'failed' })
    expect(result.afterFailure).toEqual({ h: 720, canUndo: false, canRedo: false, safe: 'ok' })
    await expect(page.getByText(/Canvas undo history has been cleared/)).toBeVisible()
    expect(result.rejected).toEqual({ status: 'rejected', reason: 'invalid-geometry' })
    expect(result.measureThrows).toEqual({ status: 'unavailable' })
    // Work carries on after a contained failure: the next command, with its own height, works.
    expect(await command(page, 'hideSearch', ids.music)).toMatchObject({ ok: true, amendment: 'applied' })
  })

  test('the measured height when containment itself fails: canvas stopped, the board as it was saved, writing kept', async ({ page }) => {
    const ids = await setUp(page)
    await dispatch(page, { kind: 'panel.update', panelId: ids.music, config: { track } }); await settle(page, 1200)
    // Valid changes not yet saved, just before: a move, and (Step 5) a
    // presentation fact -- the notes panel in full screen.
    await page.waitForTimeout(900)
    await page.evaluate((notes) => { (window.__presentation!.commands()! as any).togglePanelFullScreen(notes) }, ids.notes)
    await dispatch(page, { kind: 'panel.move', panelId: ids.images, x: -760, y: -300 })
    const result = await page.evaluate((music) => {
      const e = (window as any).__spike.editor
      const p = window.__presentation!
      e.clearHistory = () => { throw new Error('injected: cannot clear') }
      const remove = e.sideEffects.registerAfterChangeHandler('shape', (_prev: any, next: any) => { if (next.props?.panelId === music) { remove(); throw new Error('injected') } })
      return JSON.parse(JSON.stringify({ amend: p.amendHere(music, () => {}, () => 400), safety: p.safety() }))
    }, ids.music)
    expect(result.amend).toMatchObject({ status: 'unsafe' })
    expect(result.safety).toMatchObject({ status: 'unsafe', reason: 'history-not-cleared' })
    await page.waitForTimeout(900)
    const stored = await readStorage(page, ids.boardId)
    expect(stored.panels.find((x) => x.panelId === ids.images)!.x).toBe(-760)
    expect(stored.panels.find((x) => x.panelId === ids.music)!.h).toBe(720)
    // The facts of that same valid moment were saved with it (Step 5).
    expect((await storedRecovery(page, ids.boardId)).facts.fullScreen.panelId).toBe(ids.notes)
    expect(stored.panels.find((x) => x.panelId === ids.notes)!.w).toBe((await read(page, ids.notes)).rect[2])
    const body = (await shapeLocator(page, ids.notes)).locator('.notes-editor-content').first()
    await body.click()
    await page.keyboard.type('still writing')
    await expect(body).toContainText('still writing')
  })
})

test.describe('a new panel grows when first used', () => {
  test('typing: its own undo step; undo stays undone; redo, remount and a new event', async ({ page }) => {
    const ids = await setUp(page)
    await makeRedoBranch(page, ids.images)
    const start = await read(page, ids.music)
    expect(start.rect[3]).toBe(280)
    const field = (await shapeLocator(page, ids.music)).getByLabel('Search playlists')
    await field.fill('rain'); await settle(page)
    const grown = await read(page, ids.music)
    expect(grown.rect).toEqual([start.rect[0], start.rect[1], 460, 720])
    expect(grown.canRedo).toBe(false) // a new action
    const u = await replay(page, ids.music, 'undo')
    expect(u.rect).toEqual(start.rect)
    await settle(page, 800)
    expect((await read(page, ids.music)).rect).toEqual(start.rect)
    await expect(field).toHaveValue('rain')
    // Redo gives the growth back exactly; undo it again.
    expect((await replay(page, ids.music, 'redo')).rect).toEqual(grown.rect)
    await undo(page); await settle(page)
    // Hide and show the panel (a remount): still not grown.
    await command(page, 'hidePanel', ids.music); await command(page, 'restorePanel', ids.music); await settle(page, 800)
    expect((await read(page, ids.music)).rect[3]).toBe(280)
    // A new event after the undo: clear the field and type again.
    await field.fill(''); await field.fill('snow'); await settle(page, 900)
    expect((await read(page, ids.music)).rect[3]).toBe(720)
    expect((await readStorage(page, ids.boardId)).panels.find((p) => p.panelId === ids.music)!.h).toBe(720)
  })

  test('choosing music grows the panel in the choice itself: one undo takes back both', async ({ page }) => {
    const ids = await setUp(page)
    const start = await read(page, ids.music)
    await dispatch(page, { kind: 'panel.update', panelId: ids.music, config: { track } })
    const chosen = await read(page, ids.music)
    expect(chosen.rect[3]).toBe(720)
    await settle(page, 800)
    const u = await replay(page, ids.music, 'undo')
    expect(u.rect).toEqual(start.rect)
    await settle(page, 800)
    expect((await read(page, ids.music)).rect).toEqual(start.rect)
    expect((await replay(page, ids.music, 'redo')).rect[3]).toBe(720)
  })
})

test.describe('lifecycle and gestures', () => {
  test('a fitted Music panel is not refitted during a drag; after the drag ends (or is cancelled) it follows the zoom', async ({ page }) => {
    const ids = await setUp(page)
    await dispatch(page, { kind: 'panel.update', panelId: ids.music, config: { track } }); await settle(page, 1200)
    await command(page, 'hideSearch', ids.music); await settle(page)
    for (const finish of ['Escape', 'release'] as const) {
      const before = await read(page, ids.music)
      const header = (await shapeLocator(page, ids.music)).locator('.card-header').first()
      const box = (await header.boundingBox())!
      await page.mouse.move(box.x + 30, box.y + box.height / 2)
      await page.mouse.down()
      await page.mouse.move(box.x + 90, box.y + 30, { steps: 5 })
      await page.evaluate((z) => { const e = (window as any).__spike.editor; e.setCamera({ ...e.getCamera(), z }) }, finish === 'Escape' ? 0.7 : 1)
      await settle(page, 600)
      expect((await read(page, ids.music)).rect[3]).toBe(before.rect[3])
      if (finish === 'Escape') await page.keyboard.press('Escape')
      await page.mouse.up(); await settle(page, 800)
      const after = await read(page, ids.music)
      expect(after.rect[3]).not.toBe(before.rect[3])
      expect(after.collapsed).toBe(true)
    }
  })

  test('Editor mode: putting the search away there changes the canvas fact, never a canvas height measured from a window', async ({ page }) => {
    const ids = await setUp(page)
    await dispatch(page, { kind: 'panel.update', panelId: ids.music, config: { track } }); await settle(page, 1200)
    const r = await read(page, ids.music)
    await page.getByRole('group', { name: 'View' }).getByRole('button', { name: 'Editor' }).click(); await settle(page, 800)
    const outcome = await command(page, 'hideSearch', ids.music)
    expect(outcome).toMatchObject({ ok: true, reason: 'published', amendment: 'unavailable' })
    expect(await read(page, ids.music)).toMatchObject({ rect: r.rect, collapsed: true })
    await page.getByRole('group', { name: 'View' }).getByRole('button', { name: 'Canvas' }).click(); await settle(page, 800)
    expect(await read(page, ids.music)).toMatchObject({ rect: r.rect, collapsed: true })
    await undo(page); await settle(page)
    expect(await read(page, ids.music)).toMatchObject({ rect: r.rect, collapsed: false })
  })

  test('full screen on one board, another board opened and the window changed, then back: filling the window as it is now', async ({ page }) => {
    const ids = await setUp(page)
    const boardA = (await describeCanvas(page)).board!.name
    await command(page, 'togglePanelFullScreen', ids.notes); await settle(page)
    await createBoardFromToolbar(page, 'Board B'); await settle(page)
    await page.setViewportSize({ width: 1180, height: 760 }); await settle(page, 600)
    await switchBoard(page, boardA); await settle(page, 1200)
    expect((await read(page, ids.notes)).active).toBe(ids.notes)
    await expectFills(page, ids.notes)
    expect((await read(page, ids.notes)).canUndo).toBe(false)
  })
})

test.describe('fitted or set by hand', () => {
  async function collapsedMusic(page: Page) {
    const ids = await setUp(page)
    await dispatch(page, { kind: 'panel.update', panelId: ids.music, config: { track } }); await settle(page, 1200)
    await command(page, 'hideSearch', ids.music); await settle(page)
    return ids
  }
  const zoomTo = (page: Page, z: number) => page.evaluate((zoom) => { const e = (window as any).__spike.editor; e.setCamera({ ...e.getCamera(), z: zoom }) }, z)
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

  test('a height set by hand -- even one equal to an earlier fitted height -- is never refitted', async ({ page }) => {
    const ids = await collapsedMusic(page)
    const C1 = (await read(page, ids.music)).rect[3]
    // Native resize to M: kept through a zoom change.
    await nativeResize(page, ids.music, 60)
    const M = (await read(page, ids.music)).rect[3]
    expect(M).toBeGreaterThan(C1)
    await zoomTo(page, 0.7); await settle(page, 800)
    expect((await read(page, ids.music)).rect[3]).toBe(M)
    await zoomTo(page, 1); await settle(page, 800)
    // Set by hand to exactly the fitted height (explicit API resize: a native
    // drag cannot land on a fractional height exactly): still the person's.
    await dispatch(page, { kind: 'panel.resize', panelId: ids.music, w: 460, h: C1 }); await settle(page)
    await zoomTo(page, 0.7); await settle(page, 800)
    expect((await read(page, ids.music)).rect[3]).toBe(C1)
    await zoomTo(page, 1); await settle(page, 800)
    expect((await read(page, ids.music)).rect[3]).toBe(C1)
  })

  test('undo and redo: a fitted rectangle put back is kept fitted; one set by hand put back stays as set', async ({ page }) => {
    const ids = await collapsedMusic(page)
    await nativeResize(page, ids.music, 60)
    const M = (await read(page, ids.music)).rect[3]
    await zoomTo(page, 0.7); await settle(page, 800)
    // Undo the resize: the fitted record comes back, at a zoom it was not fitted for: refitted.
    await undo(page); await settle(page, 800)
    const refitted = (await read(page, ids.music)).rect[3]
    expect(refitted).not.toBe(M)
    // Redo: the hand-set height comes back and stays.
    await redo(page); await settle(page, 800)
    expect((await read(page, ids.music)).rect[3]).toBe(M)
    await zoomTo(page, 1); await settle(page, 800)
    expect((await read(page, ids.music)).rect[3]).toBe(M)
  })

  test('a height set by hand survives focus view and full screen round trips; hide and show and remounts keep a fitted panel fitted', async ({ page }) => {
    const ids = await collapsedMusic(page)
    await nativeResize(page, ids.music, 60)
    const M = (await read(page, ids.music)).rect[3]
    await command(page, 'togglePanelFocusView', ids.music); await settle(page)
    await command(page, 'togglePanelFocusView', ids.music); await settle(page)
    expect((await read(page, ids.music)).rect[3]).toBe(M)
    await command(page, 'togglePanelFullScreen', ids.music); await settle(page)
    await command(page, 'togglePanelFullScreen', ids.music); await settle(page)
    expect((await read(page, ids.music)).rect[3]).toBe(M)
    await zoomTo(page, 0.7); await settle(page, 800)
    expect((await read(page, ids.music)).rect[3]).toBe(M)
    // Back to the fitted panel, then hidden and shown (a remount), then zoom: still follows its player.
    await command(page, 'restorePanelDefaultSize', ids.music); await settle(page)
    await zoomTo(page, 1); await settle(page, 600)
    await command(page, 'hideSearch', ids.music); await settle(page)
    const fitted = (await read(page, ids.music)).rect[3]
    await command(page, 'hidePanel', ids.music); await command(page, 'restorePanel', ids.music); await settle(page, 800)
    expect((await read(page, ids.music)).rect[3]).toBe(fitted)
    await zoomTo(page, 0.7); await settle(page, 800)
    expect((await read(page, ids.music)).rect[3]).not.toBe(fitted)
  })
})

test.describe('the measured-height window', () => {
  test('a stopping point alone is caught; watchers and shadowed methods are always removed; the frame keeps no measuring style', async ({ page }) => {
    const ids = await setUp(page)
    await dispatch(page, { kind: 'panel.update', panelId: ids.music, config: { track } }); await settle(page, 1200)
    const result = await page.evaluate(({ music, images }) => {
      const e = (window as any).__spike.editor
      const p = window.__presentation!
      const fx = e.store.sideEffects
      let live = 0
      for (const name of ['registerAfterChangeHandler', 'registerAfterCreateHandler', 'registerAfterDeleteHandler']) {
        const original = fx[name].bind(fx)
        fx[name] = (...args: unknown[]) => { live++; const dispose = original(...args); return () => { live--; dispose() } }
      }
      const h = () => e.getCurrentPageShapes().find((x: any) => x.props.panelId === music).props.h
      const outcomes: Record<string, unknown> = {}
      const own = () => Object.prototype.hasOwnProperty.call(e, 'markHistoryStoppingPoint') || Object.prototype.hasOwnProperty.call(e, 'mark')
      outcomes.mark = p.amendHere(music, () => { e.markHistoryStoppingPoint('mark only') }, () => 500)
      outcomes.write = p.amendHere(music, () => { const s = e.getCurrentPageShapes().find((x: any) => x.props.panelId === images); e.updateShapes([{ id: s.id, type: s.type, x: s.x + 1 }]) }, () => 500)
      outcomes.noop = p.amendHere(music, () => {}, () => h())
      outcomes.unavailable = p.amendHere(music, () => {}, () => undefined)
      outcomes.throws = p.amendHere(music, () => {}, () => { throw new Error('gone') })
      outcomes.rejected = p.amendHere(music, () => {}, () => -5)
      outcomes.applied = p.amendHere(music, () => {}, () => h() + 4)
      const remove = e.sideEffects.registerAfterChangeHandler('shape', (_a: any, next: any) => { if (next.props?.panelId === music) { remove(); throw new Error('injected') } })
      // (the injected handler removes itself when it fires, so it nets to zero)
      outcomes.failed = p.amendHere(music, () => {}, () => h() + 8)
      return { outcomes: JSON.parse(JSON.stringify(outcomes)), live, shadowed: own() }
    }, ids)
    expect(result.outcomes).toMatchObject({
      mark: { status: 'skipped', detail: 'intervening-mark' },
      write: { status: 'skipped', detail: 'intervening-change' },
      noop: { status: 'not-needed' },
      unavailable: { status: 'unavailable' },
      throws: { status: 'unavailable' },
      rejected: { status: 'rejected' },
      applied: { status: 'applied' },
      failed: { status: 'failed' },
    })
    expect(result.live).toBe(0)
    expect(result.shadowed).toBe(false)
    // The measuring passes leave the panel frame as React drew it.
    await command(page, 'hideSearch', ids.music); await settle(page)
    await command(page, 'togglePanelFocusView', ids.music); await settle(page)
    const frame = await page.evaluate((id) => {
      const e = (window as any).__spike.editor
      const s = e.getCurrentPageShapes().find((x: any) => x.props.panelId === id)
      const el = document.querySelector(`.tl-shape[data-shape-id="${s.id}"] .canvas-panel-shell`) as HTMLElement
      return { style: el.style.height, h: s.props.h }
    }, ids.music)
    expect(frame.style).toBe(`${frame.h}px`)
  })
})

test.describe('maintenance writes: saving and failures', () => {
  const stored = async (page: Page, boardId: string, panelId: string) => {
    const p = (await readStorage(page, boardId)).panels.find((x) => x.panelId === panelId)!
    return [p.x, p.y, p.w, p.h]
  }

  test('a full-screen refit and a Music zoom fit reach the saved board with no other edit', async ({ page }) => {
    const ids = await setUp(page)
    await command(page, 'togglePanelFullScreen', ids.notes); await settle(page, 900)
    await page.setViewportSize({ width: 1180, height: 760 }); await settle(page, 1200)
    expect(await stored(page, ids.boardId, ids.notes)).toEqual((await read(page, ids.notes)).rect)
    await command(page, 'togglePanelFullScreen', ids.notes)
    await dispatch(page, { kind: 'panel.update', panelId: ids.music, config: { track } }); await settle(page, 1200)
    await command(page, 'hideSearch', ids.music); await settle(page, 900)
    await page.evaluate(() => { const e = (window as any).__spike.editor; e.setCamera({ ...e.getCamera(), z: 0.7 }) }); await settle(page, 1200)
    const music = await read(page, ids.music)
    expect((await stored(page, ids.boardId, ids.music))[3]).toBe(music.rect[3])
  })

  for (const where of ['before', 'after'] as const) {
    test(`a maintenance write failing in a ${where}-change handler is rolled back; undo history, facts and saved board untouched; later maintenance works`, async ({ page }) => {
      const ids = await setUp(page)
      await command(page, 'togglePanelFullScreen', ids.notes); await settle(page)
      await makeRedoBranch(page, ids.images)
      await page.waitForTimeout(900)
      const before = await read(page, ids.notes)
      await page.evaluate(({ id, where }) => {
        const e = (window as any).__spike.editor
        const register = where === 'before' ? 'registerBeforeChangeHandler' : 'registerAfterChangeHandler'
        ;(window as any).__removeFault = e.sideEffects[register]('shape', (_prev: any, next: any, source: string) => {
          if (source === 'remote' && next.props?.panelId === id) throw new Error('injected maintenance failure')
          return next
        })
      }, { id: ids.notes, where })
      await page.setViewportSize({ width: 1180, height: 760 }); await settle(page, 900)
      const after = await read(page, ids.notes)
      expect(after).toEqual(before)
      expect(await page.evaluate(() => window.__presentation!.safety().status)).toBe('ok')
      expect(await stored(page, ids.boardId, ids.notes)).toEqual(before.rect)
      await page.evaluate(() => (window as any).__removeFault())
      await page.setViewportSize({ width: 1240, height: 780 }); await settle(page, 900)
      await expectFills(page, ids.notes)
      expect((await read(page, ids.notes)).canRedo).toBe(true)
    })
  }

  test('a maintenance failure that cannot be shown to be rolled back stops the canvas; the last valid board is saved; writing goes on', async ({ page }) => {
    const ids = await setUp(page)
    // A Music size set by hand earlier (Step 5: its provenance is saved with the board).
    await dispatch(page, { kind: 'panel.resize', panelId: ids.music, w: 460, h: 760 }); await settle(page)
    await command(page, 'togglePanelFullScreen', ids.notes); await settle(page, 900)
    // A valid maintenance write, not yet saved, then a failing one straight after.
    await page.setViewportSize({ width: 1300, height: 820 })
    await page.waitForTimeout(150)
    const valid = await read(page, ids.notes)
    await page.evaluate((id) => {
      const e = (window as any).__spike.editor
      e.sideEffects.registerAfterChangeHandler('shape', (_prev: any, next: any, source: string) => {
        if (source === 'remote' && next.props?.panelId === id) {
          // The check that the write was rolled back cannot be trusted from here on.
          const real = e.getShape.bind(e)
          e.getShape = (shapeId: any) => (shapeId === next.id ? { ...real(shapeId), x: Number.NaN } : real(shapeId))
          throw new Error('injected')
        }
      })
    }, ids.notes)
    await page.setViewportSize({ width: 1180, height: 760 }); await settle(page, 1200)
    expect(await page.evaluate(() => window.__presentation!.safety())).toMatchObject({ status: 'unsafe', reason: 'maintenance-not-restored', persistenceSuspended: true })
    expect(await stored(page, ids.boardId, ids.notes)).toEqual(valid.rect)
    // With the facts and provenance of that same valid moment (Step 5).
    const recovery = await storedRecovery(page, ids.boardId)
    expect(recovery.facts).toEqual(valid.facts)
    expect(recovery.provenance[ids.music].current.h).toBe(760)
    // No more maintenance; writing still works.
    await page.setViewportSize({ width: 1100, height: 700 }); await settle(page, 800)
    expect(await stored(page, ids.boardId, ids.notes)).toEqual(valid.rect)
    const body = (await shapeLocator(page, ids.notes)).locator('.notes-editor-content').first()
    await body.click()
    await page.keyboard.type('still writing')
    await expect(body).toContainText('still writing')
  })
})

test('a Music zoom fit that fails is rolled back, not retried in a loop, and works again once the cause is gone', async ({ page }) => {
  const ids = await setUp(page)
  await dispatch(page, { kind: 'panel.update', panelId: ids.music, config: { track } }); await settle(page, 1200)
  await command(page, 'hideSearch', ids.music); await settle(page, 900)
  const before = await read(page, ids.music)
  await page.evaluate((id) => {
    const e = (window as any).__spike.editor
    const w = window as any
    w.__attempts = 0
    w.__removeFault = e.sideEffects.registerAfterChangeHandler('shape', (_prev: any, next: any, source: string) => {
      if (source === 'remote' && next.props?.panelId === id) { w.__attempts++; throw new Error('injected') }
    })
  }, ids.music)
  await page.evaluate(() => { const e = (window as any).__spike.editor; e.setCamera({ ...e.getCamera(), z: 0.7 }) }); await settle(page, 1000)
  expect(await read(page, ids.music)).toEqual(before)
  expect(await page.evaluate(() => (window as any).__attempts)).toBe(1)
  expect(await page.evaluate(() => window.__presentation!.safety().status)).toBe('ok')
  await page.evaluate(() => (window as any).__removeFault())
  await page.evaluate(() => { const e = (window as any).__spike.editor; e.setCamera({ ...e.getCamera(), z: 0.8 }) }); await settle(page, 1000)
  expect((await read(page, ids.music)).rect[3]).not.toBe(before.rect[3])
})

test('a fitted Music height below the hand minimum is valid only where the app gives back or fits it', async ({ page }) => {
  const ids = await setUp(page)
  await dispatch(page, { kind: 'panel.update', panelId: ids.music, config: { track } }); await settle(page, 1200)
  // An arrangement (layout presets' mode) keeps the minimum.
  const arranged = await page.evaluate((id) => JSON.parse(JSON.stringify(window.__presentation!.publish([{ panelId: id, h: 150 }]))), ids.music)
  expect(arranged).toEqual({ status: 'rejected', reason: 'invalid-geometry' })
  // Resizing through the API keeps its minimum.
  await dispatch(page, { kind: 'panel.resize', panelId: ids.music, w: 460, h: 100 }); await settle(page)
  expect((await read(page, ids.music)).rect[3]).toBe(260)
  await undo(page); await settle(page)
  // A focus view fitted below 210, under full screen and back: given back exactly.
  await command(page, 'togglePanelFocusView', ids.music); await settle(page)
  const F = await read(page, ids.music)
  expect(F.rect[3]).toBeLessThan(210)
  await command(page, 'togglePanelFullScreen', ids.music); await settle(page)
  expect(await command(page, 'togglePanelFullScreen', ids.music)).toMatchObject({ ok: true })
  expect((await read(page, ids.music)).rect).toEqual(F.rect)
})
