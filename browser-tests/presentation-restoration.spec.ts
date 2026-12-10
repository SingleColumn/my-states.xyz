import { expect, test, type Page } from '@playwright/test'
import { createBoardFromToolbar, describeCanvas, openApp, shapeOf, switchBoard, waitForCanvas } from './helpers'

/**
 * Restoration facts for full screen and focus view (src/presentationRestoration.ts),
 * published with the shape changes they belong to through the grouped
 * presentation helper (src/presentationPublication.ts), on the real editor
 * and its real undo history.
 *
 * No panel command uses these facts yet (that is the next step), so the
 * changes here are made the way that step will make them: resolve with the
 * pure functions, then publish geometry and facts together through the
 * development-only `window.__presentation`.
 */

type TestEditor = {
  undo(): void
  redo(): void
  getCanUndo(): boolean
  getCanRedo(): boolean
  clearHistory(): void
  markHistoryStoppingPoint(name?: string): string
  getCurrentPageShapes(): Array<{ id: string; props: { panelId?: string } }>
  getCurrentPageState(): { meta: Record<string, unknown> }
  updateShapes(partials: object[]): void
  deleteShapes(ids: string[]): void
  duplicateShapes(ids: string[]): void
  select(id: string): void
  run(fn: () => void, options: object): void
  store: { put(records: object[]): void }
  sideEffects: { registerAfterChangeHandler(type: string, handler: (previous: unknown, next: { meta?: Record<string, unknown> }) => void): () => void }
}
declare global { interface Window { __t: any } }

const FULL = { x: -737, y: -397, w: 1493, h: 897 }

/** Opens the app and installs a few page-side shorthands for the tests below. */
async function setUp(page: Page) {
  await openApp(page)
  return page.evaluate(() => {
    const P = window.__presentation!
    const R = P.restoration
    const E = (window as unknown as { __spike: { editor: TestEditor } }).__spike.editor
    const panel = (id: string) => R.panelsHere().find((candidate) => candidate.panelId === id)!
    const facts = () => { const read = R.readHere(); if (read.status !== 'valid') throw new Error('invalid facts: ' + JSON.stringify(read)); return read.state }
    const rect = (id: string) => { const p = panel(id); return { x: p.x, y: p.y, w: p.w, h: p.h } }
    const commandFacts = () => R.withoutStaleEntries(facts(), R.panelsHere())
    window.__t = {
      panel, facts, rect,
      snapshot: (id: string) => JSON.stringify({ rect: rect(id), focusView: panel(id).focusView, facts: facts() }),
      shapeId: (panelId: string) => E.getCurrentPageShapes().find((shape) => shape.props.panelId === panelId)!.id,
      enterFullScreen: (id: string, target: object) => {
        const result = R.enterFullScreen(commandFacts(), panel(id))
        if (result.status !== 'ok') return result
        return P.publish([{ panelId: id, ...target }], R.restorationMetaValue(result.state), 'expand panel')
      },
      enterFocus: (id: string, target: object) => {
        const result = R.enterFocusView(commandFacts(), panel(id))
        if (result.status !== 'ok') return result
        return P.publish([{ panelId: id, ...target, focusView: true }], R.restorationMetaValue(result.state), 'enter focus view')
      },
      exitFullScreen: (id: string) => {
        const result = R.resolveFullScreenExit(commandFacts(), panel(id))
        if (result.status !== 'resolved') return result
        const { x, y, w, h } = result.rect
        return P.publish([{ panelId: id, x, y, w, h, focusView: result.focusView }], R.restorationMetaValue(result.state), 'restore panel')
      },
      exitFocus: (id: string) => {
        const result = R.resolveFocusExit(commandFacts(), panel(id))
        if (result.status !== 'resolved') return result
        const { x, y, w, h } = result.rect
        return P.publish([{ panelId: id, x, y, w, h, focusView: false }], R.restorationMetaValue(result.state), 'leave focus view')
      },
    }
    const panels = window.myStates!.describe().panels
    const of = (type: string) => panels.find((p) => p.type === type)!.panelId
    return { notes: of('notes'), music: of('spotify'), images: of('slideshow'), boardId: window.myStates!.describe().board!.id }
  })
}

const run = <T,>(page: Page, fn: string, ...args: unknown[]) => page.evaluate(({ fn, args }) => (window.__t[fn] as (...a: unknown[]) => T)(...args), { fn, args })
const snap = (page: Page, id: string) => run<string>(page, 'snapshot', id)
const undo = (page: Page) => page.evaluate(() => { (window as unknown as { __spike: { editor: TestEditor } }).__spike.editor.undo() })
const redo = (page: Page) => page.evaluate(() => { (window as unknown as { __spike: { editor: TestEditor } }).__spike.editor.redo() })
const history = (page: Page) => page.evaluate(() => [(window as unknown as { __spike: { editor: TestEditor } }).__spike.editor.getCanUndo(), (window as unknown as { __spike: { editor: TestEditor } }).__spike.editor.getCanRedo()])

test('full screen, replaced, undone, then restored to where it started', async ({ page }) => {
  const ids = await setUp(page)
  const ordinary = await run<object>(page, 'rect', ids.notes)
  const atStart = await snap(page, ids.notes)

  // 1-2. Full screen: geometry and the remembered rectangle in one step.
  expect(await run(page, 'enterFullScreen', ids.notes, FULL)).toEqual({ status: 'published' })
  // Since Step 3 the app fits a full-screen panel to the real window once it
  // sees it (the refit effect), so the settled rectangle is the window's, not
  // FULL. What matters here is that the facts went with it.
  await page.waitForTimeout(300)
  const inFullScreen = await snap(page, ids.notes)
  const settled = JSON.parse(inFullScreen)
  expect(settled.rect.w).toBeGreaterThan(1000)
  expect(settled).toMatchObject({ focusView: false, facts: { fullScreen: { panelId: ids.notes, restore: { ...ordinary, rotation: 0 } } } })

  // 3. A later grouped change puts it somewhere else and ends full screen.
  const T = { x: 40, y: 50, w: 500, h: 600 }
  const replaced = await page.evaluate(({ id, T }) => {
    const R = window.__presentation!.restoration
    return window.__presentation!.publish([{ panelId: id, ...T }], R.restorationMetaValue(R.withoutPanels(window.__t.facts(), [id])), 'arrange')
  }, { id: ids.notes, T })
  expect(replaced).toEqual({ status: 'published' })
  const afterReplace = await snap(page, ids.notes)
  expect(JSON.parse(afterReplace)).toEqual({ rect: T, focusView: false, facts: {} })

  // 4-5. Undo: full screen again, and it still knows where it came from.
  await undo(page)
  expect(await snap(page, ids.notes)).toBe(inFullScreen)
  // Redo and undo again: both directions carry geometry and facts.
  await redo(page)
  expect(await snap(page, ids.notes)).toBe(afterReplace)
  await undo(page)
  expect(await snap(page, ids.notes)).toBe(inFullScreen)

  // 6-7. Leaving full screen from there goes back to the starting rectangle.
  expect(await run(page, 'exitFullScreen', ids.notes)).toEqual({ status: 'published' })
  expect(await snap(page, ids.notes)).toBe(atStart)
  // The new step replaced the redo branch, as any new edit does.
  expect((await history(page))[1]).toBe(false)
  // And one undo takes back just that step.
  await undo(page)
  expect(await snap(page, ids.notes)).toBe(inFullScreen)
})

test('Music focus view: entered, undone, redone, and left to the remembered rectangle', async ({ page }) => {
  const ids = await setUp(page)
  const atStart = await snap(page, ids.music)
  const ordinary = await run<{ x: number; y: number; w: number; h: number }>(page, 'rect', ids.music)
  expect(await run(page, 'enterFocus', ids.music, { w: 520, h: 210 })).toEqual({ status: 'published' })
  const focused = await snap(page, ids.music)
  expect(JSON.parse(focused)).toEqual({ rect: { ...ordinary, w: 520, h: 210 }, focusView: true, facts: { focus: { [ids.music]: { restore: { ...ordinary, rotation: 0 } } } } })
  await undo(page)
  expect(await snap(page, ids.music)).toBe(atStart)
  await redo(page)
  expect(await snap(page, ids.music)).toBe(focused)
  expect(await run(page, 'exitFocus', ids.music)).toEqual({ status: 'published' })
  expect(await snap(page, ids.music)).toBe(atStart)
  await undo(page)
  expect(await snap(page, ids.music)).toBe(focused)
  await redo(page)
  expect(await snap(page, ids.music)).toBe(atStart)
})

test('focus view then full screen, and full screen then focus view, unwind in the right order', async ({ page }) => {
  const ids = await setUp(page)
  const atStart = await snap(page, ids.music)
  // Focus view, then full screen on top of it.
  await run(page, 'enterFocus', ids.music, { w: 520, h: 210 })
  const focused = await snap(page, ids.music)
  expect(await run(page, 'enterFullScreen', ids.music, FULL)).toEqual({ status: 'published' })
  const both = await snap(page, ids.music)
  expect(Object.keys(JSON.parse(both).facts).sort()).toEqual(['focus', 'fullScreen'])
  // Leaving focus view while full screen is on top is not a single step.
  expect(await run(page, 'exitFocus', ids.music)).toEqual({ status: 'full-screen-on-top' })
  // Leaving full screen returns to the focus view, still remembering where it started.
  await run(page, 'exitFullScreen', ids.music)
  expect(await snap(page, ids.music)).toBe(focused)
  // Undo and redo across the middle step.
  await undo(page)
  expect(await snap(page, ids.music)).toBe(both)
  await redo(page)
  expect(await snap(page, ids.music)).toBe(focused)
  await run(page, 'exitFocus', ids.music)
  expect(await snap(page, ids.music)).toBe(atStart)
  // The ordinary rectangle under both, resolved in one go from the middle state.
  await undo(page)
  await undo(page)
  expect(await snap(page, ids.music)).toBe(both)
  const ordinary = await page.evaluate((id) => window.__presentation!.restoration.resolveOrdinaryGeometry(window.__t.facts(), window.__t.panel(id)), ids.music)
  expect(ordinary).toEqual({ status: 'resolved', rect: { ...JSON.parse(atStart).rect, rotation: 0 }, focusView: false, state: {} })

  // Full screen, then focus view: focus view ends full screen and gives back the rectangle from before it.
  await page.evaluate(() => { const E = (window as unknown as { __spike: { editor: TestEditor } }).__spike.editor; while (E.getCanUndo()) E.undo() })
  const imagesFree = await snap(page, ids.music)
  expect(imagesFree).toBe(atStart)
  await run(page, 'enterFullScreen', ids.music, FULL)
  expect(await run(page, 'enterFocus', ids.music, { w: 520, h: 210, x: JSON.parse(atStart).rect.x, y: JSON.parse(atStart).rect.y })).toEqual({ status: 'published' })
  expect(JSON.parse(await snap(page, ids.music)).facts).toEqual({ focus: { [ids.music]: { restore: { ...JSON.parse(atStart).rect, rotation: 0 } } } })
  await run(page, 'exitFocus', ids.music)
  expect(await snap(page, ids.music)).toBe(atStart)
})

test('one panel full screen at a time; facts that do not fit are refused before any undo step', async ({ page }) => {
  const ids = await setUp(page)
  await run(page, 'enterFullScreen', ids.notes, FULL)
  expect(await run(page, 'enterFullScreen', ids.images, FULL)).toEqual({ status: 'other-panel-full-screen', panelId: ids.notes })
  const before = await page.evaluate(() => JSON.stringify((window as unknown as { __spike: { editor: TestEditor } }).__spike.editor.getCurrentPageState().meta))
  const results = await page.evaluate((ids) => {
    const P = window.__presentation!
    const ordinary = window.__t.rect(ids.images)
    return {
      malformed: P.publish([], { bogus: true }, 'bad'),
      focusOnImages: P.publish([], { focus: { [ids.images]: { restore: { ...ordinary, rotation: 0 } } } }, 'bad'),
      stalePanel: P.publish([], { fullScreen: { panelId: 'no-such-panel', restore: { ...ordinary, rotation: 0 } } }, 'bad'),
      tooSmall: P.publish([], { fullScreen: { panelId: ids.notes, restore: { ...ordinary, w: 10, rotation: 0 } } }, 'bad'),
    }
  }, ids)
  expect(results).toEqual({
    malformed: { status: 'rejected', reason: 'invalid-restoration' },
    focusOnImages: { status: 'rejected', reason: 'invalid-restoration' },
    stalePanel: { status: 'rejected', reason: 'invalid-restoration' },
    tooSmall: { status: 'rejected', reason: 'invalid-restoration' },
  })
  expect(await page.evaluate(() => JSON.stringify((window as unknown as { __spike: { editor: TestEditor } }).__spike.editor.getCurrentPageState().meta))).toBe(before)
  // Nothing was added to the history: one undo takes back the full screen step.
  await undo(page)
  expect(JSON.parse(await snap(page, ids.notes)).facts).toEqual({})
})

test('facts alone are a change; the same facts again are not; other meta and stale preparations are respected', async ({ page }) => {
  const ids = await setUp(page)
  // Another (unrelated) meta key on the same record, written outside the history.
  await page.evaluate(() => {
    const E = (window as unknown as { __spike: { editor: TestEditor } }).__spike.editor
    E.run(() => E.store.put([{ ...E.getCurrentPageState(), meta: { ...E.getCurrentPageState().meta, unrelated: 'keep me' } }]), { history: 'ignore' })
    E.clearHistory()
  })
  const state = await page.evaluate((id) => ({ fullScreen: { panelId: id, restore: { ...window.__t.rect(id), rotation: 0 } } }), ids.notes)
  // Facts with no shape change: one undo step.
  expect(await page.evaluate((state) => window.__presentation!.publish([], state, 'facts only'), state)).toEqual({ status: 'published' })
  expect(await history(page)).toEqual([true, false])
  // The same facts again: nothing to do, no step.
  expect(await page.evaluate((state) => window.__presentation!.publish([], state, 'again'), state)).toEqual({ status: 'unchanged' })
  expect(await page.evaluate(() => (window as unknown as { __spike: { editor: TestEditor } }).__spike.editor.getCurrentPageState().meta.unrelated)).toBe('keep me')
  // A preparation that has gone stale is refused.
  const stale = await page.evaluate((id) => {
    const P = window.__presentation!
    const prepared = P.prepare([], null);
    (window as unknown as { __spike: { editor: TestEditor } }).__spike.editor.select(window.__t.shapeId(id))
    return P.publishPrepared(prepared, 'stale')
  }, ids.notes)
  expect(stale).toEqual({ status: 'rejected', reason: 'stale' })
  // Removing the facts (null) is a change; undo brings them back, with the unrelated key untouched throughout.
  expect(await page.evaluate(() => window.__presentation!.publish([], null, 'clear'))).toEqual({ status: 'published' })
  expect(await page.evaluate(() => window.__presentation!.restoration.readHere())).toEqual({ status: 'valid', state: {} })
  await undo(page)
  expect(await page.evaluate(() => window.__presentation!.restoration.readHere())).toEqual({ status: 'valid', state })
  expect(await page.evaluate(() => (window as unknown as { __spike: { editor: TestEditor } }).__spike.editor.getCurrentPageState().meta.unrelated)).toBe('keep me')
})

test('changes to other panels leave a panel\'s facts alone, in both directions of history', async ({ page }) => {
  const ids = await setUp(page)
  await run(page, 'enterFullScreen', ids.notes, FULL)
  await run(page, 'enterFocus', ids.music, { w: 520, h: 210 })
  const facts = await page.evaluate(() => JSON.stringify(window.__t.facts()))
  // Ordinary edits to Images: a move, a resize, hiding it, and a selection.
  await page.evaluate((ids) => window.myStates!.dispatch({ kind: 'panel.move', panelId: ids.images, x: -900, y: -200 }), ids)
  await page.evaluate((ids) => window.myStates!.dispatch({ kind: 'panel.resize', panelId: ids.images, w: 500, h: 700 }), ids)
  await page.evaluate((ids) => window.myStates!.dispatch({ kind: 'panel.setVisible', panelId: ids.images, visible: false }), ids)
  await page.evaluate((ids) => { (window as unknown as { __spike: { editor: TestEditor } }).__spike.editor.select(window.__t.shapeId(ids.music)) }, ids)
  expect(await page.evaluate(() => JSON.stringify(window.__t.facts()))).toBe(facts)
  for (let i = 0; i < 3; i++) {
    await undo(page)
    expect(await page.evaluate(() => JSON.stringify(window.__t.facts()))).toBe(facts)
  }
  for (let i = 0; i < 3; i++) {
    await redo(page)
    expect(await page.evaluate(() => JSON.stringify(window.__t.facts()))).toBe(facts)
  }
  // Leaving full screen on Writing keeps Music's focus entry.
  await run(page, 'exitFullScreen', ids.notes)
  expect(await page.evaluate(() => Object.keys(window.__t.facts()))).toEqual(['focus'])
})

test('a failed change keeps the earlier facts, and what is derived from them follows', async ({ page }) => {
  const ids = await setUp(page)
  await run(page, 'enterFullScreen', ids.notes, FULL)
  const inFullScreen = await snap(page, ids.notes)
  // Observe the derived full-screen panel the whole time.
  await page.evaluate(() => {
    const seen: Array<string | null> = []
    ;(window as any).__seen = seen
    const R = window.__presentation!.restoration
    R.observeHere(() => seen.push(R.activeFullScreenHere()))
  })
  await page.evaluate(() => {
    const E = (window as unknown as { __spike: { editor: TestEditor } }).__spike.editor
    const remove = E.sideEffects.registerAfterChangeHandler('instance_page_state', (_p, next) => {
      if (next.meta?.myStatesPresentation !== undefined && !('fullScreen' in (next.meta.myStatesPresentation as object))) { remove(); throw new Error('injected failure') }
    })
  })
  const result = await run<{ status: string }>(page, 'exitFullScreen', ids.notes)
  expect(result.status).toBe('contained')
  // Geometry and facts both rolled back; history cleared; the derived panel is still Writing.
  expect(await snap(page, ids.notes)).toBe(inFullScreen)
  expect(await history(page)).toEqual([false, false])
  expect(await page.evaluate(() => window.__presentation!.restoration.activeFullScreenHere())).toBe(ids.notes)
  await undo(page)
  await redo(page)
  expect(await snap(page, ids.notes)).toBe(inFullScreen)
  // Work carries on: leaving full screen now succeeds and goes back to the start.
  expect(await run(page, 'exitFullScreen', ids.notes)).toEqual({ status: 'published' })
  expect(await page.evaluate(() => (window as any).__seen)).toEqual([ids.notes, null])
})

test('the derived full-screen panel follows undo and redo of the records', async ({ page }) => {
  const ids = await setUp(page)
  await page.evaluate(() => {
    const seen: Array<string | null> = []
    ;(window as any).__seen = seen
    const R = window.__presentation!.restoration
    R.observeHere(() => seen.push(R.activeFullScreenHere()))
  })
  await run(page, 'enterFullScreen', ids.notes, FULL)
  await undo(page)
  await redo(page)
  await undo(page)
  expect(await page.evaluate(() => (window as any).__seen)).toEqual([null, ids.notes, null, ids.notes, null])
  // Observing wrote nothing: the redo is still there.
  expect((await history(page))[1]).toBe(true)
})

test('browser memory follows the facts, survives a refused write, and reloads the way it always has', async ({ page }) => {
  const ids = await setUp(page)
  const key = `mic:full-screen:${ids.boardId}`
  const memory = () => page.evaluate((key) => localStorage.getItem(key), key)
  await page.evaluate((boardId) => { (window as any).__stopProjection = window.__presentation!.restoration.startProjectionHere(boardId) }, ids.boardId)
  await run(page, 'enterFullScreen', ids.notes, FULL)
  const written = JSON.parse((await memory())!)
  expect(written.panelId).toBe(ids.notes)
  expect(written.restore).toMatchObject({ panelId: ids.notes, rotation: 0 })
  await undo(page)
  expect(await memory()).toBeNull()
  await redo(page)
  expect(JSON.parse((await memory())!)).toEqual(written)

  // The browser refusing to store it does not undo the change.
  const refused = await page.evaluate((id) => {
    const failures: string[] = []
    const stop = (window as any).__stopProjection as () => void
    stop()
    ;(window as any).__stopProjection = window.__presentation!.restoration.startProjectionHere(window.myStates!.describe().board!.id, (error) => failures.push(String(error)))
    const setItem = Storage.prototype.setItem
    const removeItem = Storage.prototype.removeItem
    Storage.prototype.setItem = () => { throw new DOMException('full', 'QuotaExceededError') }
    Storage.prototype.removeItem = () => { throw new DOMException('denied', 'SecurityError') }
    const result = window.__t.exitFullScreen(id)
    Storage.prototype.setItem = setItem
    Storage.prototype.removeItem = removeItem
    return { result, failures: failures.length, canUndo: (window as unknown as { __spike: { editor: TestEditor } }).__spike.editor.getCanUndo(), active: window.__presentation!.restoration.activeFullScreenHere() }
  }, ids.notes)
  expect(refused).toEqual({ result: { status: 'published' }, failures: 1, canUndo: true, active: null })
  // The stale memory is still there (the write was refused), so put full screen back to match it before reloading.
  await undo(page)
  expect(JSON.parse((await memory())!)).toEqual(written)

  // Reload: since Step 5 the board keeps its own presentation facts, saved with its document
  // (the browser memory above is no longer what opens it); full screen comes back.
  await page.waitForTimeout(900)
  await page.reload()
  await waitForCanvas(page)
  await expect(page.locator('.is-full-screen')).toHaveCount(1)
  // And the same memory turns into the same facts for the next step's board-open.
  const hydrated = await page.evaluate((boardId) => {
    const R = window.__presentation!.restoration
    return R.readHydratedRestorationState(boardId, R.panelsHere())
  }, ids.boardId)
  expect(hydrated).toEqual({ status: "hydrated", state: { fullScreen: { panelId: ids.notes, restore: { x: written.restore.x, y: written.restore.y, w: written.restore.w, h: written.restore.h, rotation: 0 } } } })
})

test('memory written by today\'s full-screen command hydrates; damaged or foreign memory does not', async ({ page }) => {
  const ids = await setUp(page)
  // The memory as the old full-screen projection wrote it (Step 5 retired that writer from the
  // app; the reader stays, for boards saved before Step 5).
  await page.evaluate((boardId) => { (window as any).__stopProjection = window.__presentation!.restoration.startProjectionHere(boardId) }, ids.boardId)
  await (await shapeOf(page, ids.notes)).getByRole('button', { name: 'Writing panel actions' }).click()
  await page.getByRole('menuitem', { name: 'Expand panel to full screen' }).click()
  await expect(page.locator('.is-full-screen')).toHaveCount(1)
  const read = (boardId: string) => page.evaluate((boardId) => {
    const R = window.__presentation!.restoration
    return R.readHydratedRestorationState(boardId, R.panelsHere()).status
  }, boardId)
  expect(await read(ids.boardId)).toBe('hydrated')
  // Lifecycle initialisation writes the facts without an undo step.
  const initialised = await page.evaluate((boardId) => {
    const R = window.__presentation!.restoration
    const E = (window as unknown as { __spike: { editor: TestEditor } }).__spike.editor
    E.clearHistory()
    R.initialiseHere(R.readHydratedRestorationState(boardId, R.panelsHere()).state)
    return { facts: window.__t.facts(), canUndo: E.getCanUndo() }
  }, ids.boardId)
  expect(initialised).toMatchObject({ facts: { fullScreen: { panelId: ids.notes } }, canUndo: false })
  // Damaged memory, memory for a panel the board does not have, and no memory.
  await page.evaluate((boardId) => localStorage.setItem(`mic:full-screen:${boardId}`, '{not json'), ids.boardId)
  expect(await read(ids.boardId)).toBe('none')
  await page.evaluate((boardId) => localStorage.setItem(`mic:full-screen:${boardId}`, JSON.stringify({ panelId: 'gone', restore: { panelId: 'gone', x: 0, y: 0, w: 460, h: 720, rotation: 0 } })), ids.boardId)
  expect(await read(ids.boardId)).toBe('discarded')
  expect(await read('some-other-board')).toBe('none')
})

test('facts stay with their board: opening another board starts clean and nothing is written across', async ({ page }) => {
  const ids = await setUp(page)
  const boardA = (await describeCanvas(page)).board!.name
  await page.evaluate((boardId) => { (window as any).__stopProjection = window.__presentation!.restoration.startProjectionHere(boardId) }, ids.boardId)
  await run(page, 'enterFullScreen', ids.notes, FULL)
  const memoryA = await page.evaluate((boardId) => localStorage.getItem(`mic:full-screen:${boardId}`), ids.boardId)
  expect(memoryA).not.toBeNull()

  await createBoardFromToolbar(page, 'Board B')
  const onB = await page.evaluate(() => ({
    boardId: window.myStates!.describe().board!.id,
    facts: window.__presentation!.restoration.readHere(),
    active: window.__presentation!.restoration.activeFullScreenHere(),
    // Undo everything Board B has: none of it is Board A's, and A's facts never come back.
    afterUndoingAll: (() => {
      const E = (window as unknown as { __spike: { editor: TestEditor } }).__spike.editor
      while (E.getCanUndo()) E.undo()
      return { facts: window.__presentation!.restoration.readHere(), board: window.myStates!.describe().board!.name }
    })(),
  }))
  expect(onB.facts).toEqual({ status: 'valid', state: {} })
  expect(onB.active).toBeNull()
  expect(onB.afterUndoingAll).toEqual({ facts: { status: 'valid', state: {} }, board: 'Board B' })
  // A change on Board B does not reach Board A's memory. Since Step 5 the app writes no browser
  // memory at all: each board keeps its facts with its own saved document.
  // (The page-side shorthands read whatever board is open, so they work on Board B too.)
  const bIds = await page.evaluate(() => window.myStates!.describe().panels.find((p) => p.type === 'notes')!.panelId)
  await run(page, 'enterFullScreen', bIds, FULL)
  expect(await page.evaluate((boardId) => localStorage.getItem(`mic:full-screen:${boardId}`), ids.boardId)).toBe(memoryA)
  expect(await page.evaluate((boardId) => localStorage.getItem(`mic:full-screen:${boardId}`), onB.boardId)).toBeNull()

  // Back to Board A, following the lifecycle contract the next step wires in: the
  // projection stops before another board opens, and the board's facts are
  // initialised from its memory when it opens. (Kept running until here, it has
  // shown it does not write while another board loads or is open.)
  await page.evaluate(() => { ((window as any).__stopProjection as () => void)() })
  await switchBoard(page, boardA)
  const backOnA = await page.evaluate((boardId) => {
    const R = window.__presentation!.restoration
    return { facts: R.readHere(), hydrated: R.readHydratedRestorationState(boardId, R.panelsHere()), history: (window as unknown as { __spike: { editor: TestEditor } }).__spike.editor.getCanUndo() }
  }, ids.boardId)
  // Since Step 3 the board-open step hydrates Board A's facts from its own memory.
  expect(backOnA.facts).toMatchObject({ status: 'valid', state: { fullScreen: { panelId: ids.notes } } })
  expect(backOnA.hydrated).toMatchObject({ status: 'hydrated', state: { fullScreen: { panelId: ids.notes } } })
  expect(backOnA.history).toBe(false)
})

test('after deletion another panel can enter full screen and undo restores the dormant entry', async ({ page }) => {
  const ids = await setUp(page)
  await run(page, 'enterFullScreen', ids.notes, FULL)
  const shapeId = await run<string>(page, 'shapeId', ids.notes)
  const active = () => page.evaluate(() => window.__presentation!.restoration.activeFullScreenHere())
  const before = await snap(page, ids.images)
  // Deleting with tldraw's own delete: the entry stays but no longer counts.
  await page.evaluate((shapeId) => { const E = (window as unknown as { __spike: { editor: TestEditor } }).__spike.editor; E.markHistoryStoppingPoint('delete'); E.deleteShapes([shapeId]) }, shapeId)
  expect(await active()).toBeNull()
  await undo(page)
  expect(await active()).toBe(ids.notes)
  await redo(page)
  expect(await active()).toBeNull()
  // A focus change must also pass publication while the deleted panel is absent.
  expect(await run(page, 'enterFocus', ids.music, { w: 520, h: 210 })).toEqual({ status: 'published' })
  expect(await page.evaluate(() => Object.keys(window.__t.facts()))).toEqual(['focus'])
  await undo(page)
  expect(await snap(page, ids.images)).toBe(before)
  expect(await run(page, 'enterFullScreen', ids.images, FULL)).toEqual({ status: 'published' })
  expect(await active()).toBe(ids.images)
  await undo(page)
  expect(await snap(page, ids.images)).toBe(before)
  expect(await active()).toBeNull()
  await undo(page) // the deletion
  expect(await active()).toBe(ids.notes)
})

test('a copy of a full-screen panel does not share its facts', async ({ page }) => {
  const ids = await setUp(page)
  await run(page, 'enterFullScreen', ids.notes, FULL)
  const before = await page.evaluate(() => JSON.stringify(window.__t.facts()))
  await page.evaluate((id) => { const E = (window as unknown as { __spike: { editor: TestEditor } }).__spike.editor; E.markHistoryStoppingPoint('dup'); E.duplicateShapes([window.__t.shapeId(id)]) }, ids.notes)
  const panels = await page.evaluate(() => window.myStates!.describe().panels.filter((p) => p.type === 'notes').map((p) => p.panelId))
  expect(panels.length).toBe(2)
  expect(await page.evaluate(() => JSON.stringify(window.__t.facts()))).toBe(before)
  expect(await page.evaluate(() => window.__presentation!.restoration.activeFullScreenHere())).toBe(ids.notes)
})

test('while the canvas is stopped, facts cannot be published and the browser memory is not touched', async ({ page }) => {
  const ids = await setUp(page)
  const key = `mic:full-screen:${ids.boardId}`
  await page.evaluate((boardId) => { (window as any).__stopProjection = window.__presentation!.restoration.startProjectionHere(boardId) }, ids.boardId)
  await run(page, 'enterFullScreen', ids.notes, FULL)
  const memory = await page.evaluate((key) => localStorage.getItem(key), key)
  expect(memory).not.toBeNull()
  // A failure whose rollback cannot be confirmed: the canvas stops and board saving is suspended.
  const stopped = await page.evaluate((id) => {
    const E = (window as unknown as { __spike: { editor: TestEditor } }).__spike.editor
    const remove = E.sideEffects.registerAfterChangeHandler('instance_page_state', (_p, next) => {
      if (next.meta?.myStatesPresentation !== undefined && !('fullScreen' in (next.meta.myStatesPresentation as object))) { remove(); throw new Error('injected failure') }
    })
    const R = window.__presentation!.restoration
    const result = R.resolveFullScreenExit(window.__t.facts(), window.__t.panel(id))
    if (result.status !== 'resolved') return result
    const boardId = window.myStates!.describe().board!.id
    let calls = 0
    const { x, y, w, h } = result.rect
    return window.__presentation!.publish([{ panelId: id, x, y, w, h }], R.restorationMetaValue(result.state), 'restore', { currentBoardId: () => (calls++ === 0 ? boardId : null) })
  }, ids.notes)
  expect(stopped).toMatchObject({ status: 'unsafe', reason: 'records-not-restored' })
  // Publishing facts is refused before anything happens.
  expect(await page.evaluate(() => window.__presentation!.publish([], null, 'clear'))).toEqual({ status: 'rejected', reason: 'canvas-unsafe' })
  // Even if the facts were to change now (only board-open code may write them this way), nothing reaches the browser memory.
  await page.evaluate(() => window.__presentation!.restoration.initialiseHere({}))
  expect(await page.evaluate(() => window.__presentation!.restoration.readHere())).toEqual({ status: 'valid', state: {} })
  expect(await page.evaluate((key) => localStorage.getItem(key), key)).toBe(memory)
})

test('a change to a panel is judged against its facts even when the facts themselves do not change', async ({ page }) => {
  const ids = await setUp(page)
  await run(page, 'enterFocus', ids.music, { w: 520, h: 210 })
  const before = await snap(page, ids.music)
  // Focus view off, but its entry left in place (facts passed unchanged): refused before any undo step.
  const leftBehind = await page.evaluate((id) => window.__presentation!.publish([{ panelId: id, w: 460, h: 280, focusView: false }], undefined, 'focus off'), ids.music)
  expect(leftBehind).toEqual({ status: 'rejected', reason: 'invalid-restoration' })
  expect(await snap(page, ids.music)).toBe(before)
  await undo(page)
  expect(JSON.parse(await snap(page, ids.music)).facts).toEqual({})

  // Facts that do not concern the changed panel do not block it, even when they
  // include a deleted panel's dormant entry.
  await run(page, 'enterFullScreen', ids.notes, FULL)
  await page.evaluate((id) => {
    const E = (window as unknown as { __spike: { editor: TestEditor } }).__spike.editor
    E.markHistoryStoppingPoint('delete')
    E.deleteShapes([window.__t.shapeId(id)])
  }, ids.notes)
  const unrelated = await page.evaluate((id) => window.__presentation!.publish([{ panelId: id, x: -900 }], undefined, 'move images'), ids.images)
  expect(unrelated).toEqual({ status: 'published' })
})
