import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test'
import { createHash } from 'node:crypto'
import { centerOf, chooseBoardMenuItem, panelOfType, shapeOf, titleOf, waitForCanvas } from './helpers'
import { RawChromium } from './rawChromium'

/**
 * Persistence P3B: Canvas saves are bounded and prompt. A completed drag or
 * resize is saved at once; other changes 150 ms after the latest, and never
 * more than 1 s after the first unsaved one; a cancelled gesture saves its
 * reverted state; the label tells the truth; failed board writes retry by
 * themselves, a few times; a deleted board is never retried or recreated.
 *
 * Genuine mouse input for gestures; panel commands only where a change with no
 * gesture is the point, and said so. The committed board record is read from a
 * separate same-origin page that never runs the app, and after a tab is
 * closed no same-origin page is opened at once (P1 report, G.4). Board writes
 * can be failed, timed or held open from the test (BOARD_HOOK). Synthetic content.
 */

test.setTimeout(120_000)

/** Test-only: board-store writes can be failed (the next N), held open until released, and are timed. */
const BOARD_HOOK = () => {
  const w = window as unknown as { __boardFault?: { count: number }; __boardHold?: boolean; __boardHoldPuts?: number[]; __boardReleased?: number[]; __boardPuts?: number[] }
  // Every board-document save attempt starts by reading the board in a readwrite transaction,
  // whether or not it then writes (a save for a deleted board stops at that read).
  const get = IDBObjectStore.prototype.get
  IDBObjectStore.prototype.get = function (query: IDBValidKey | IDBKeyRange) {
    if (this.name === 'boards' && this.transaction.mode === 'readwrite') (window as unknown as { __boardAttempts?: number }).__boardAttempts = ((window as unknown as { __boardAttempts?: number }).__boardAttempts ?? 0) + 1
    return get.call(this, query)
  }
  const put = IDBObjectStore.prototype.put
  IDBObjectStore.prototype.put = function (value: unknown, key?: IDBValidKey) {
    if (this.name !== 'boards') return put.call(this, value, key)
    ;(w.__boardPuts ??= []).push(performance.now())
    const request = put.call(this, value, key)
    if (w.__boardFault && w.__boardFault.count > 0) { w.__boardFault.count--; this.transaction.abort(); return request }
    // Held open while __boardHold is set, or (by its number, from 1) until the test releases that write.
    const index = w.__boardPuts!.length
    const held = () => w.__boardHold || (w.__boardHoldPuts?.includes(index) && !w.__boardReleased?.includes(index))
    if (held()) {
      const store = this
      const giveUp = performance.now() + 20000
      const next = () => { if (held() && performance.now() < giveUp) store.get('hold').onsuccess = next }
      next()
    }
    return request
  }
}

interface Session { context: BrowserContext; page: Page; reader: Page }

async function open(context: BrowserContext): Promise<Page> {
  const page = await context.newPage()
  await page.goto('/')
  await waitForCanvas(page)
  await page.locator('.panel-notes-surface .ProseMirror').first().waitFor()
  await page.waitForTimeout(800)
  return page
}

async function session(browser: Browser): Promise<Session> {
  const context = await browser.newContext()
  await context.addInitScript(() => window.localStorage.setItem('mic:welcome-hidden', '1'))
  await context.addInitScript(BOARD_HOOK)
  await context.route(/https:\/\/[^/]*spotify\.com\//, (route) => route.abort())
  const page = await open(context)
  const reader = await context.newPage()
  await reader.goto('/favicon.svg')
  return { context, page, reader }
}

interface StoredPanel { type: string; panelId: string; x: number; y: number; w: number; h: number; visible: boolean }
/** Every stored board, read without running the app. */
const storedBoards = (reader: Page) => reader.evaluate(() => new Promise<Array<{ id: string; name: string; themeId: string | null; panels: StoredPanel[]; recovery: { provenance?: Record<string, { current?: unknown }> } | null; documentText: string }>>((resolve) => {
  const request = indexedDB.open('my-states')
  request.onsuccess = () => {
    const all = request.result.transaction('boards').objectStore('boards').getAll()
    all.onsuccess = () => {
      request.result.close()
      resolve((all.result as Array<{ id: string; name: string; themeId?: string; document?: { store?: Record<string, { typeName: string; x: number; y: number; props: { panelId: string; w: number; h: number; visible: boolean; panel: { type: string } } }> }; local?: { presentationRecovery?: unknown } }>).map((board) => ({
        id: board.id, name: board.name, themeId: board.themeId ?? null,
        panels: Object.values(board.document?.store ?? {}).filter((r) => r.typeName === 'shape').map((r) => ({ type: r.props.panel.type, panelId: r.props.panelId, x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.props.w), h: Math.round(r.props.h), visible: r.props.visible })),
        recovery: (board.local?.presentationRecovery ?? null) as never,
        documentText: JSON.stringify(board.document ?? {}),
      })))
    }
  }
}))
const storedPanel = async (reader: Page, panelId: string) => (await storedBoards(reader)).flatMap((board) => board.panels).find((panel) => panel.panelId === panelId)
const live = (page: Page, panelId: string) => page.evaluate((id) => { const p = window.myStates!.describe().panels.find((panel) => panel.panelId === id)!; return { x: Math.round(p.x), y: Math.round(p.y), w: Math.round(p.w), h: Math.round(p.h), visible: p.visible } }, panelId)
const label = (page: Page) => page.locator('.board-save-status').first().textContent()
const puts = (page: Page) => page.evaluate(() => (window as unknown as { __boardPuts?: number[] }).__boardPuts?.length ?? 0)
const attempts = (page: Page) => page.evaluate(() => (window as unknown as { __boardAttempts?: number }).__boardAttempts ?? 0)

/** A genuine drag of a panel by its title; the pointer is released at the end. */
async function dragTitle(page: Page, panelId: string, dx: number, dy: number, steps = 10) {
  const { x, y } = await centerOf(await titleOf(page, panelId))
  await page.mouse.move(x, y); await page.mouse.down()
  for (let i = 1; i <= steps; i++) await page.mouse.move(x + (dx * i) / steps, y + (dy * i) / steps)
  await page.mouse.up()
}

// ---------------------------------------------------------------- A: completed gestures

for (const ending of ['reload', 'navigate', 'close'] as const) {
  test(`A: a completed drag is saved at once: ${ending} straight after it keeps the new position`, async ({ browser }) => {
    const s = await session(browser)
    const images = await panelOfType(s.page, 'slideshow')
    await dragTitle(s.page, images.panelId, 140, 50)
    const expected = await live(s.page, images.panelId)
    if (ending === 'reload') { await s.page.reload(); await waitForCanvas(s.page) }
    else if (ending === 'navigate') await s.page.goto('/favicon.svg')
    else await s.page.close({ runBeforeUnload: true })
    await s.reader.waitForTimeout(1500)
    expect(await storedPanel(s.reader, images.panelId)).toMatchObject({ x: expected.x, y: expected.y })
    await s.context.close()
  })
}

test('A: a completed resize is saved at once, with the size marked as set by hand', async ({ browser }) => {
  const s = await session(browser)
  const music = await panelOfType(s.page, 'spotify')
  await s.page.mouse.click(...Object.values(await centerOf(await titleOf(s.page, music.panelId))) as [number, number])
  // The left handle, moved left: the Music panel sits at the right of the window, and a handle dragged
  // towards the window's edge makes tldraw scroll and keep resizing on its own.
  const handle = s.page.getByTestId('selection.resize.left')
  const box = (await handle.boundingBox())!
  await s.page.mouse.move(box.x + box.width / 2, box.y + box.height / 2); await s.page.mouse.down()
  for (let i = 1; i <= 8; i++) await s.page.mouse.move(box.x + box.width / 2 - i * 10, box.y + box.height / 2)
  await s.page.mouse.up()
  const expected = await live(s.page, music.panelId)
  await s.page.reload(); await waitForCanvas(s.page)
  const stored = (await storedBoards(s.reader))[0]
  expect(stored.panels.find((panel) => panel.panelId === music.panelId)).toMatchObject({ w: expected.w, h: expected.h })
  // The hand-set size went in the same capture: the provenance of this very rectangle.
  expect(stored.recovery?.provenance?.[music.panelId]?.current).toBeTruthy()
  // And after reopening, the size stays the one set by hand.
  await s.page.waitForTimeout(800)
  expect(await live(s.page, music.panelId)).toMatchObject({ w: expected.w, h: expected.h })
  await s.context.close()
})

test('A: one completed drag is one write: no later deadline writes it again', async ({ browser }) => {
  const s = await session(browser)
  const images = await panelOfType(s.page, 'slideshow')
  await s.page.waitForTimeout(500)
  // Writes from the moment the gesture ends: its own save, and nothing after it. (A drag that lasts more
  // than a second -- automated drags in some browsers do -- may also have been saved once part-way.)
  await s.page.evaluate(() => window.addEventListener('pointerup', () => { (window as unknown as { __releasedAt: number }).__releasedAt = performance.now() }, { capture: true, once: true }))
  await dragTitle(s.page, images.panelId, 100, 20)
  await s.page.waitForTimeout(2000)
  const afterRelease = await s.page.evaluate(() => { const w = window as unknown as { __boardPuts: number[]; __releasedAt: number }; return w.__boardPuts.filter((t) => t >= w.__releasedAt).length })
  expect(afterRelease).toBe(1)
  await s.context.close()
})

test('A: clicks, selection and hover that change nothing write nothing', async ({ browser }) => {
  const s = await session(browser)
  const images = await panelOfType(s.page, 'slideshow')
  await s.page.waitForTimeout(500)
  const before = await puts(s.page)
  const { x, y } = await centerOf(await titleOf(s.page, images.panelId))
  for (let i = 0; i < 4; i++) { await s.page.mouse.click(x, y); await s.page.waitForTimeout(150) }
  await s.page.mouse.click(900, 860)            // empty canvas
  await s.page.mouse.move(x, y + 100)           // hover
  await s.page.locator('.panel-notes-surface .ProseMirror').first().click()
  await s.page.waitForTimeout(1500)
  expect(await puts(s.page)).toBe(before)
  await s.context.close()
})

// ---------------------------------------------------------------- B: changes with no gesture

test('B: a change with no gesture (a panel command) is saved 150 ms later, and says Saving at once', async ({ browser }) => {
  const s = await session(browser)
  const images = await panelOfType(s.page, 'slideshow')
  const result = await s.page.evaluate((id) => {
    const w = window as unknown as { __boardPuts: number[] }
    const before = w.__boardPuts?.length ?? 0
    const at = performance.now()
    void window.myStates!.dispatch({ kind: 'panel.setVisible', panelId: id, visible: false })
    // The label 20 ms after the change (once React has drawn it), long before any save.
    let labelAtOnce = ''
    setTimeout(() => { labelAtOnce = document.querySelector('.board-save-status')?.textContent ?? '' }, 20)
    return new Promise<{ labelAtOnce: string; issuedAfterMs: number }>((resolve) => {
      const check = () => { if ((w.__boardPuts?.length ?? 0) > before) resolve({ labelAtOnce, issuedAfterMs: w.__boardPuts[before] - at }); else setTimeout(check, 5) }
      check()
    })
  }, images.panelId)
  expect(result.labelAtOnce).toContain('Saving')
  // Due at 150 ms, not at once and not at the old 300 ms.
  expect(result.issuedAfterMs).toBeGreaterThanOrEqual(140)
  expect(result.issuedAfterMs).toBeLessThan(290)
  await expect.poll(async () => (await storedPanel(s.reader, images.panelId))?.visible).toBe(false)
  await expect.poll(async () => label(s.page)).toContain('Saved')
  await s.context.close()
})

// ---------------------------------------------------------------- C: sustained activity

test('C: a drag held in motion is saved about once a second while it lasts, and its end at once; the label never says Saved while the stored position lags', async ({ browser }) => {
  const s = await session(browser)
  const images = await panelOfType(s.page, 'slideshow')
  const { x, y } = await centerOf(await titleOf(s.page, images.panelId))
  const start = await s.page.evaluate(() => performance.now())
  const committed: number[] = []
  const samples: Array<{ live: number; label: string; stored: number }> = []
  // Every pointer move the page actually receives (R2A): WebKit receives far fewer automated moves than
  // the test sends, and each maximum-wait interval starts at the first change after the last capture.
  await s.page.evaluate(() => { const w = window as unknown as { __moves: number[] }; w.__moves = []; document.addEventListener('pointermove', () => w.__moves.push(performance.now()), true); document.addEventListener('pointerdown', () => { (w as unknown as { __down: number }).__down = performance.now() }, true) })
  await s.page.mouse.move(x, y); await s.page.mouse.down()
  const t0 = Date.now()
  let i = 0
  let sampled = t0
  while (Date.now() - t0 < 4500) {
    i++
    await s.page.mouse.move(x + 60 * Math.sin(i / 6) + i * 3, y + 30 * Math.cos(i / 8))
    // Sampled by the clock, about every 0.6 s: automated pointer moves are much slower in some browsers.
    if (Date.now() - sampled >= 600) {
      sampled = Date.now()
      // The test makes every move itself, so nothing changes while it samples except saves committing:
      // read the live position, then the label, then storage.
      const liveX = (await live(s.page, images.panelId)).x
      const text = (await label(s.page)) ?? ''
      const storedX = (await storedPanel(s.reader, images.panelId))!.x
      samples.push({ live: liveX, label: text, stored: storedX })
      committed.push(storedX)
    }
    await s.page.waitForTimeout(40)
  }
  const timing = await s.page.evaluate((from) => {
    const w = window as unknown as { __boardPuts?: number[]; __moves: number[]; __down: number }
    return { puts: (w.__boardPuts ?? []).filter((t) => t > from), moves: w.__moves.filter((t) => t > from), down: w.__down }
  }, start)
  await s.page.mouse.up()
  const final = await live(s.page, images.panelId)
  // The approved contract, not a count of writes: each capture during the drag comes no later than
  // the 1 s maximum wait after the first move it covers (plus timer, queue and transaction time), so
  // continuous movement never puts saving off. How many saves that is depends on how many moves the
  // browser delivers (R2A report, F).
  expect(timing.puts.length).toBeGreaterThanOrEqual(2)
  expect(timing.puts.length).toBeLessThanOrEqual(6)
  // The first interval starts once the drag is under way (pointer-down, then tldraw's drag threshold);
  // the later ones at the first move after the previous capture. The allowance over 1 s covers the
  // page's handling of a delivered move (about 0.1 s in WebKit), timers, the queue and the transaction.
  for (const [index, put] of timing.puts.entries()) {
    const from = index === 0 ? timing.down : timing.moves.find((move) => move > timing.puts[index - 1])!
    expect(put - from, `capture ${index + 1}`).toBeLessThanOrEqual(1000 + (index === 0 ? 600 : 250))
  }
  // The stored position moved with the drag.
  expect(new Set(committed).size).toBeGreaterThanOrEqual(2)
  // Saved only when storage holds what is on screen; otherwise Saving. (Where automated moves are far
  // apart, a sample can fall between a capture committing and the next move: then it is saved.)
  for (const sample of samples) expect(sample.label.includes('Saved') ? sample.stored === sample.live : sample.label.includes('Saving')).toBe(true)
  expect(samples.some((sample) => sample.label.includes('Saving'))).toBe(true)
  // The end of the drag, at once.
  await expect.poll(async () => (await storedPanel(s.reader, images.panelId))?.x, { timeout: 1000 }).toBe(final.x)
  await expect.poll(async () => label(s.page)).toContain('Saved')
  await s.context.close()
})

// ---------------------------------------------------------------- D: cancelled gestures

test('D: a long drag saved part-way and then cancelled with Escape saves the original position again at once', async ({ browser }) => {
  const s = await session(browser)
  const images = await panelOfType(s.page, 'slideshow')
  const original = await live(s.page, images.panelId)
  const { x, y } = await centerOf(await titleOf(s.page, images.panelId))
  await s.page.mouse.move(x, y); await s.page.mouse.down()
  for (let i = 1; i <= 40; i++) { await s.page.mouse.move(x + i * 6, y + i * 2); await s.page.waitForTimeout(40) }
  // An intermediate position has been saved by the maximum wait.
  await expect.poll(async () => (await storedPanel(s.reader, images.panelId))!.x, { timeout: 3000 }).not.toBe(original.x)
  // Timed from the key press as the page receives it (automation can take a while to deliver it).
  await s.page.evaluate(() => window.addEventListener('keydown', (event) => { if (event.key === 'Escape') (window as unknown as { __escapeAt: number }).__escapeAt = performance.now() }, { capture: true, once: true }))
  await s.page.keyboard.press('Escape')
  await s.page.mouse.up()
  expect(await live(s.page, images.panelId)).toMatchObject({ x: original.x, y: original.y })
  // The reverted position is written at once -- not after the 150 ms delay -- and is what storage holds.
  await expect.poll(async () => (await storedPanel(s.reader, images.panelId))!.x, { timeout: 1000 }).toBe(original.x)
  const issuedAfterMs = await s.page.evaluate(() => { const w = window as unknown as { __boardPuts: number[]; __escapeAt: number }; return (w.__boardPuts.find((t) => t > w.__escapeAt) ?? Infinity) - w.__escapeAt })
  expect(issuedAfterMs).toBeLessThan(100)
  await s.page.reload(); await waitForCanvas(s.page)
  expect(await live(s.page, images.panelId)).toMatchObject({ x: original.x, y: original.y })
  await s.context.close()
})

test('D: a cancel while the intermediate save is still in flight: the reverted state is the one left in storage', async ({ browser }) => {
  const s = await session(browser)
  const images = await panelOfType(s.page, 'slideshow')
  const original = await live(s.page, images.panelId)
  // Board writes are held open: the intermediate capture stays in flight.
  await s.page.evaluate(() => { (window as unknown as { __boardHold: boolean }).__boardHold = true })
  const { x, y } = await centerOf(await titleOf(s.page, images.panelId))
  await s.page.mouse.move(x, y); await s.page.mouse.down()
  for (let i = 1; i <= 35; i++) { await s.page.mouse.move(x + i * 6, y + i * 2); await s.page.waitForTimeout(40) }
  await expect.poll(async () => puts(s.page), { timeout: 3000 }).toBeGreaterThan(0)
  await s.page.keyboard.press('Escape')
  await s.page.mouse.up()
  await s.page.evaluate(() => { (window as unknown as { __boardHold: boolean }).__boardHold = false })
  await expect.poll(async () => (await storedPanel(s.reader, images.panelId))!.x, { timeout: 3000 }).toBe(original.x)
  await s.page.waitForTimeout(800)
  expect((await storedPanel(s.reader, images.panelId))!.x).toBe(original.x)
  await s.context.close()
})

// ---------------------------------------------------------------- F: the label

test('F: an older write committing does not make a newer change look saved', async ({ browser }) => {
  const s = await session(browser)
  const images = await panelOfType(s.page, 'slideshow')
  const notes = await panelOfType(s.page, 'notes')
  const already = await puts(s.page)
  // The next two board writes are held until released one by one.
  await s.page.evaluate((n) => { const w = window as unknown as { __boardHoldPuts: number[]; __boardReleased: number[] }; w.__boardHoldPuts = [n + 1, n + 2]; w.__boardReleased = [] }, already)
  await dragTitle(s.page, images.panelId, 100, 0)                                  // change A: write n+1, held
  await expect.poll(async () => puts(s.page)).toBe(already + 1)
  await s.page.evaluate((id) => { void window.myStates!.dispatch({ kind: 'panel.move', panelId: id, x: 321, y: 40 }) }, notes.panelId)   // change B
  await s.page.waitForTimeout(400)                                                  // B captured and queued behind A
  // A commits; B's write (n+2) then starts and is held: B is in flight, A is saved.
  await s.page.evaluate((n) => { (window as unknown as { __boardReleased: number[] }).__boardReleased.push(n + 1) }, already)
  await expect.poll(async () => puts(s.page)).toBe(already + 2)
  await s.page.waitForTimeout(300)
  expect(await label(s.page)).toContain('Saving')
  await s.page.evaluate((n) => { (window as unknown as { __boardReleased: number[] }).__boardReleased.push(n + 2) }, already)
  await expect.poll(async () => (await storedPanel(s.reader, notes.panelId))!.x).toBe(321)
  await expect.poll(async () => label(s.page)).toContain('Saved')
  await s.context.close()
})

// ---------------------------------------------------------------- G: retry

test('G: a failed board write is retried by itself; after the retries are used up the change is kept and Retry save works', async ({ browser }) => {
  const s = await session(browser)
  const images = await panelOfType(s.page, 'slideshow')
  // One aborted transaction: retried with no further action. (A panel command: exactly one write, in
  // every browser -- a slow automated drag may also be saved part-way.)
  await s.page.evaluate(() => { (window as unknown as { __boardFault: unknown }).__boardFault = { count: 1 } })
  await s.page.evaluate((id) => { void window.myStates!.dispatch({ kind: 'panel.move', panelId: id, x: 401, y: 41 }) }, images.panelId)
  const first = await live(s.page, images.panelId)
  await expect(s.page.locator('.board-save-status.is-failed')).toBeVisible({ timeout: 3000 })
  await expect.poll(async () => (await storedPanel(s.reader, images.panelId))!.x, { timeout: 4000 }).toBe(first.x)
  await expect.poll(async () => label(s.page)).toContain('Saved')
  // More failures than the retries: the change stays, the label says Not saved, then Retry save.
  await s.page.evaluate(() => { (window as unknown as { __boardFault: unknown }).__boardFault = { count: 6 } })
  await s.page.evaluate((id) => { void window.myStates!.dispatch({ kind: 'panel.move', panelId: id, x: 502, y: 52 }) }, images.panelId)
  const second = await live(s.page, images.panelId)
  await s.page.waitForTimeout(9000)
  const attempts = await puts(s.page)
  expect((await storedPanel(s.reader, images.panelId))!.x).toBe(first.x)
  await expect(s.page.locator('.board-save-status.is-failed')).toBeVisible()
  // Bounded: no further attempts on their own.
  await s.page.waitForTimeout(2000)
  expect(await puts(s.page)).toBe(attempts)
  await s.page.evaluate(() => { (window as unknown as { __boardFault: unknown }).__boardFault = { count: 0 } })
  await s.page.getByRole('button', { name: 'Retry save' }).click()
  await expect.poll(async () => (await storedPanel(s.reader, images.panelId))!.x).toBe(second.x)
  await expect.poll(async () => label(s.page)).toContain('Saved')
  await s.context.close()
})

// ---------------------------------------------------------------- H: other tabs

test('H: a retried geometry write keeps a rename made meanwhile in another tab', async ({ browser }) => {
  const s = await session(browser)
  const other = await open(s.context)
  const images = await panelOfType(s.page, 'slideshow')
  await s.page.evaluate(() => { (window as unknown as { __boardFault: unknown }).__boardFault = { count: 1 } })
  await dragTitle(s.page, images.panelId, 80, 0)
  const moved = await live(s.page, images.panelId)
  // While this tab waits to retry, the other tab renames the board.
  other.once('dialog', (dialog) => void dialog.accept('Renamed elsewhere'))
  await other.getByRole('button', { name: 'Board and panel options' }).click()
  await other.getByRole('menuitem', { name: /Rename/ }).click()
  await expect.poll(async () => (await storedBoards(s.reader))[0]).toMatchObject({ name: 'Renamed elsewhere' })
  await expect.poll(async () => (await storedPanel(s.reader, images.panelId))?.x, { timeout: 5000 }).toBe(moved.x)
  expect((await storedBoards(s.reader))[0].name).toBe('Renamed elsewhere')
  await s.context.close()
})

test('H: a board deleted in another tab is not recreated by a stale tab\'s retry, and is not retried again', async ({ browser }) => {
  const s = await session(browser)
  const deletedId = (await storedBoards(s.reader))[0].id
  // A second board to go to.
  s.page.once('dialog', (dialog) => void dialog.accept('Second board'))
  await s.page.getByRole('combobox', { name: 'Open board' }).click(); await s.page.getByRole('button', { name: 'New board' }).click()
  await expect.poll(async () => (await storedBoards(s.reader)).length).toBe(2)
  await s.page.getByRole('combobox', { name: 'Open board' }).click(); await s.page.getByRole('listbox', { name: 'Boards' }).getByRole('option', { name: 'A new board', exact: true }).click()
  await waitForCanvas(s.page)
  const stale = await open(s.context)
  const images = await panelOfType(stale, 'slideshow')
  // The stale tab's writes fail for now; its automatic retries run out (about 7.5 s).
  await stale.evaluate(() => { (window as unknown as { __boardFault: unknown }).__boardFault = { count: 1000 } })
  await dragTitle(stale, images.panelId, 70, 0)
  await expect(stale.locator('.board-save-status.is-failed')).toBeVisible({ timeout: 3000 })
  await stale.waitForTimeout(8500)
  // Meanwhile the board is deleted in the other tab.
  s.page.once('dialog', (dialog) => void dialog.accept())
  await s.page.getByRole('button', { name: 'Board and panel options' }).click()
  await s.page.getByRole('menuitem', { name: /Delete board/ }).click()
  await expect.poll(async () => (await storedBoards(s.reader)).some((board) => board.id === deletedId)).toBe(false)
  // Storage works again, and the person asks for the save again: it meets a board that is gone.
  await stale.evaluate(() => { (window as unknown as { __boardFault: unknown }).__boardFault = { count: 0 } })
  await stale.getByRole('button', { name: 'Retry save' }).click()
  await expect(stale.getByText('This board no longer exists. Your changes have not been saved.')).toBeVisible({ timeout: 10000 })
  expect((await storedBoards(s.reader)).some((board) => board.id === deletedId)).toBe(false)
  // Not tried again: no further attempts, the board still absent, the label still Not saved.
  const tried = await attempts(stale)
  await stale.waitForTimeout(8000)
  expect(await attempts(stale)).toBe(tried)
  expect((await storedBoards(s.reader)).some((board) => board.id === deletedId)).toBe(false)
  await expect(stale.locator('.board-save-status.is-failed')).toBeVisible()
  await s.context.close()
})

// ---------------------------------------------------------------- K: application-controlled transitions

test('K: a drag and an immediate board switch: the outgoing board keeps the drag, and nothing reaches the other board', async ({ browser }) => {
  const s = await session(browser)
  s.page.once('dialog', (dialog) => void dialog.accept('Other board'))
  await s.page.getByRole('combobox', { name: 'Open board' }).click(); await s.page.getByRole('button', { name: 'New board' }).click()
  await waitForCanvas(s.page)
  await s.page.getByRole('combobox', { name: 'Open board' }).click(); await s.page.getByRole('listbox', { name: 'Boards' }).getByRole('option', { name: 'A new board', exact: true }).click()
  await waitForCanvas(s.page)
  const images = await panelOfType(s.page, 'slideshow')
  await dragTitle(s.page, images.panelId, 120, 30)
  const moved = await live(s.page, images.panelId)
  await s.page.getByRole('combobox', { name: 'Open board' }).click(); await s.page.getByRole('listbox', { name: 'Boards' }).getByRole('option', { name: 'Other board', exact: true }).click()
  await waitForCanvas(s.page)
  await s.page.waitForTimeout(1500)
  const boards = await storedBoards(s.reader)
  expect(boards.find((board) => board.name === 'A new board')!.panels.find((panel) => panel.panelId === images.panelId)).toMatchObject({ x: moved.x, y: moved.y })
  expect(boards.find((board) => board.name === 'Other board')!.panels.some((panel) => panel.panelId === images.panelId)).toBe(false)
  await s.context.close()
})

test('K: A, then B, then straight back to A: each board keeps its own panels; nothing scheduled on one is written to the other', async ({ browser }) => {
  const s = await session(browser)
  s.page.once('dialog', (dialog) => void dialog.accept('Board B'))
  await s.page.getByRole('combobox', { name: 'Open board' }).click(); await s.page.getByRole('button', { name: 'New board' }).click()
  await waitForCanvas(s.page)
  const imagesB = await panelOfType(s.page, 'slideshow')
  await s.page.getByRole('combobox', { name: 'Open board' }).click(); await s.page.getByRole('listbox', { name: 'Boards' }).getByRole('option', { name: 'A new board', exact: true }).click()
  await waitForCanvas(s.page)
  const imagesA = await panelOfType(s.page, 'slideshow')
  // A change with no gesture on A (its 150 ms deadline pending), then B, then back to A at once.
  await s.page.evaluate((id) => { void window.myStates!.dispatch({ kind: 'panel.move', panelId: id, x: 611, y: 61 }) }, imagesA.panelId)
  await s.page.getByRole('combobox', { name: 'Open board' }).click(); await s.page.getByRole('listbox', { name: 'Boards' }).getByRole('option', { name: 'Board B', exact: true }).click()
  await waitForCanvas(s.page)
  await s.page.getByRole('combobox', { name: 'Open board' }).click(); await s.page.getByRole('listbox', { name: 'Boards' }).getByRole('option', { name: 'A new board', exact: true }).click()
  await waitForCanvas(s.page)
  await s.page.waitForTimeout(1500)
  const boards = await storedBoards(s.reader)
  const a = boards.find((board) => board.name === 'A new board')!
  const b = boards.find((board) => board.name === 'Board B')!
  expect(a.panels.find((panel) => panel.panelId === imagesA.panelId)).toMatchObject({ x: 611, y: 61 })
  expect(b.panels.some((panel) => panel.panelId === imagesA.panelId)).toBe(false)
  expect(b.panels.find((panel) => panel.panelId === imagesB.panelId)!.x).not.toBe(611)
  expect(await live(s.page, imagesA.panelId)).toMatchObject({ x: 611, y: 61 })
  await s.context.close()
})

test('H: a retried geometry write keeps a theme chosen meanwhile in another tab', async ({ browser }) => {
  const s = await session(browser)
  const other = await open(s.context)
  const images = await panelOfType(s.page, 'slideshow')
  // Two failures: the geometry write is retried at 0.5 s and again 1 s later. (A panel command: exactly
  // one write in every browser -- a slow automated drag may use the failures up part-way.)
  await s.page.evaluate(() => { (window as unknown as { __boardFault: unknown }).__boardFault = { count: 2 } })
  await s.page.evaluate((id) => { void window.myStates!.dispatch({ kind: 'panel.move', panelId: id, x: 377, y: 37 }) }, images.panelId)
  const moved = await live(s.page, images.panelId)
  await expect(s.page.locator('.board-save-status.is-failed')).toBeVisible({ timeout: 3000 })
  // While this tab waits to retry, the other tab gives the board a theme.
  await other.evaluate(() => { void window.myStates!.dispatch({ kind: 'appearance.setBoardTheme', themeId: 'terminal' } as never) })
  await expect.poll(async () => (await storedBoards(s.reader))[0].themeId).toBe('terminal')
  await expect.poll(async () => (await storedPanel(s.reader, images.panelId))?.x, { timeout: 6000 }).toBe(moved.x)
  expect((await storedBoards(s.reader))[0].themeId).toBe('terminal')
  await expect.poll(async () => label(s.page)).toContain('Saved')
  await s.context.close()
})

// ---------------------------------------------------------------- E: hand-set size, undo and redo

test('E: a hand resize of Music, undone and redone with the keyboard: storage follows each step, size and provenance together', async ({ browser }) => {
  const s = await session(browser)
  const music = await panelOfType(s.page, 'spotify')
  const provenance = async () => JSON.stringify((await storedBoards(s.reader))[0].recovery?.provenance?.[music.panelId] ?? null)
  const original = await live(s.page, music.panelId)
  const originalProvenance = await provenance()
  await s.page.mouse.click(...Object.values(await centerOf(await titleOf(s.page, music.panelId))) as [number, number])
  const handle = s.page.getByTestId('selection.resize.left')
  const box = (await handle.boundingBox())!
  await s.page.mouse.move(box.x + box.width / 2, box.y + box.height / 2); await s.page.mouse.down()
  for (let i = 1; i <= 8; i++) await s.page.mouse.move(box.x + box.width / 2 - i * 10, box.y + box.height / 2)
  await s.page.mouse.up()
  const resized = await live(s.page, music.panelId)
  expect(resized.w).not.toBe(original.w)
  await expect.poll(async () => (await storedPanel(s.reader, music.panelId))?.w).toBe(resized.w)
  const resizedProvenance = await provenance()
  expect(resizedProvenance).not.toBe(originalProvenance)
  // Undo: the stored size and its provenance go back together. (No explicit focus step: since R1 a resize
  // leaves the keyboard on the canvas in WebKit too.)
  await s.page.keyboard.press('Control+z')
  await expect.poll(async () => (await storedPanel(s.reader, music.panelId))?.w).toBe(original.w)
  expect(await provenance()).toBe(originalProvenance)
  // Redo: both come back.
  await s.page.keyboard.press('Control+Shift+z')
  await expect.poll(async () => (await storedPanel(s.reader, music.panelId))?.w).toBe(resized.w)
  expect(await provenance()).toBe(resizedProvenance)
  await expect.poll(async () => label(s.page)).toContain('Saved')
  await s.page.reload(); await waitForCanvas(s.page); await s.page.waitForTimeout(800)
  expect(await live(s.page, music.panelId)).toMatchObject({ w: resized.w, h: resized.h })
  await s.context.close()
})

// ---------------------------------------------------------------- K: sharing, export, duplication, layout

test('K: a drag and Export at once: the archive holds the drag', async ({ browser }, testInfo) => {
  const s = await session(browser)
  const sourceId = (await storedBoards(s.reader))[0].id
  const images = await panelOfType(s.page, 'slideshow')
  await dragTitle(s.page, images.panelId, 110, 40)
  const moved = await live(s.page, images.panelId)
  const downloading = s.page.waitForEvent('download')
  await chooseBoardMenuItem(s.page, 'Export board')
  const archivePath = testInfo.outputPath('exported.board.zip')
  await (await downloading).saveAs(archivePath)
  // Imported again as a new board: its panels are the archive's.
  s.page.once('dialog', (dialog) => void dialog.accept('Imported export'))
  await s.page.locator('.board-toolbar input[type="file"]').setInputFiles(archivePath)
  await expect.poll(async () => (await storedBoards(s.reader)).length).toBe(2)
  const imported = (await storedBoards(s.reader)).find((board) => board.id !== sourceId)!
  expect(imported.panels.find((panel) => panel.type === 'slideshow')).toMatchObject({ x: moved.x, y: moved.y })
  await s.context.close()
})

test('K: a drag and Share at once: the shared archive holds the drag', async ({ browser }, testInfo) => {
  // The uploaded archive is read from the intercepted request, whose body WebKit does not expose to the test.
  test.skip(testInfo.project.name === 'webkit', 'WebKit does not expose the upload body to request interception')
  const s = await session(browser)
  const sourceId = (await storedBoards(s.reader))[0].id
  const id = createHash('sha256').update(new TextEncoder().encode(`${Math.random()}:${Date.now()}`)).digest('hex').slice(0, 48)
  let uploaded: Uint8Array | null = null
  await s.page.route('**/api/boardShares?action=create*', (route) => route.fulfill({ status: 201, contentType: 'application/json', body: JSON.stringify({ id, uploadToken: 't', url: 'https://trial-r2.example.test/staging/a.zip', headers: { 'Content-Type': 'application/zip', 'If-None-Match': '*' } }) }))
  await s.page.route('https://trial-r2.example.test/staging/a.zip', (route) => {
    if (route.request().method() === 'PUT') uploaded = new Uint8Array(route.request().postDataBuffer() ?? [])
    return route.fulfill({ status: route.request().method() === 'OPTIONS' ? 204 : 200, headers: { 'Access-Control-Allow-Origin': new URL(s.page.url()).origin, 'Access-Control-Allow-Methods': 'PUT', 'Access-Control-Allow-Headers': 'Content-Type, If-None-Match' } })
  })
  await s.page.route('**/api/boardShares?action=complete*', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ id, link: `https://x.test/share/${id}`, expiresAt: Date.now() + 86_400_000 }) }))
  const images = await panelOfType(s.page, 'slideshow')
  await dragTitle(s.page, images.panelId, 90, 30)
  const moved = await live(s.page, images.panelId)
  await s.page.getByRole('button', { name: 'Share', exact: true }).click()
  await s.page.getByRole('dialog', { name: 'Share a board' }).getByRole('button', { name: 'Share', exact: true }).click()
  await expect(s.page.getByLabel('Share link')).toBeVisible()
  await s.page.getByRole('dialog', { name: 'Share a board' }).getByRole('button', { name: 'Close sharing' }).click()
  s.page.once('dialog', (dialog) => void dialog.accept('Imported share'))
  await s.page.locator('.board-toolbar input[type="file"]').setInputFiles({ name: 'shared.board.zip', mimeType: 'application/zip', buffer: Buffer.from(uploaded!) })
  await expect.poll(async () => (await storedBoards(s.reader)).length).toBe(2)
  const imported = (await storedBoards(s.reader)).find((board) => board.id !== sourceId)!
  expect(imported.panels.find((panel) => panel.type === 'slideshow')).toMatchObject({ x: moved.x, y: moved.y })
  await s.context.close()
})

test('K: a change with no gesture and Duplicate at once: both the board and its copy hold the change', async ({ browser }) => {
  const s = await session(browser)
  const images = await panelOfType(s.page, 'slideshow')
  // Inside its 150 ms: not yet saved when Duplicate is chosen.
  await s.page.evaluate((id) => { void window.myStates!.dispatch({ kind: 'panel.move', panelId: id, x: 633, y: 63 }) }, images.panelId)
  await chooseBoardMenuItem(s.page, 'Duplicate board')
  await expect.poll(async () => (await storedBoards(s.reader)).length).toBe(2)
  await s.page.waitForTimeout(800)
  for (const board of await storedBoards(s.reader)) expect(board.panels.find((panel) => panel.type === 'slideshow')).toMatchObject({ x: 633, y: 63 })
  await s.context.close()
})

test('K: a layout applied and an immediate board switch: the outgoing board keeps the layout', async ({ browser }) => {
  const s = await session(browser)
  s.page.once('dialog', (dialog) => void dialog.accept('Other board'))
  await s.page.getByRole('combobox', { name: 'Open board' }).click(); await s.page.getByRole('button', { name: 'New board' }).click()
  await waitForCanvas(s.page)
  await s.page.getByRole('combobox', { name: 'Open board' }).click(); await s.page.getByRole('listbox', { name: 'Boards' }).getByRole('option', { name: 'A new board', exact: true }).click()
  await waitForCanvas(s.page)
  // A production build offers only approved layouts; while none is approved there is no Layouts control.
  test.skip(await s.page.getByRole('button', { name: 'Layouts', exact: true }).count() === 0, 'No layout is approved for this build')
  await s.page.getByRole('button', { name: 'Layouts', exact: true }).click()
  await s.page.getByRole('dialog', { name: 'Layouts' }).getByRole('button', { name: /^Classic layout, Images, Writing and Music, 16:9/ }).click()
  await expect(s.page.getByRole('dialog', { name: 'Layouts' })).toBeHidden()
  const arranged = (await s.page.evaluate(() => window.myStates!.describe().panels.map((p) => ({ panelId: p.panelId, x: Math.round(p.x), y: Math.round(p.y), w: Math.round(p.w), h: Math.round(p.h) }))))
  await s.page.getByRole('combobox', { name: 'Open board' }).click(); await s.page.getByRole('listbox', { name: 'Boards' }).getByRole('option', { name: 'Other board', exact: true }).click()
  await waitForCanvas(s.page)
  await s.page.waitForTimeout(1500)
  const source = (await storedBoards(s.reader)).find((board) => board.name === 'A new board')!
  for (const panel of arranged) expect(source.panels.find((stored) => stored.panelId === panel.panelId)).toMatchObject({ x: panel.x, y: panel.y, w: panel.w, h: panel.h })
  await s.context.close()
})

// ---------------------------------------------------------------- R1: a permanently rejected write

/** The stored board as a newer version of the app would leave it (a higher schema version), written from the test. */
const markBoardNewer = (page: Page) => page.evaluate(() => new Promise<void>((resolve) => {
  const id = window.myStates!.describe().board!.id
  const request = indexedDB.open('my-states')
  request.onsuccess = () => {
    const tx = request.result.transaction('boards', 'readwrite')
    const store = tx.objectStore('boards')
    const get = store.get(id)
    get.onsuccess = () => { store.put({ ...get.result, schemaVersion: (get.result.schemaVersion ?? 0) + 1 }) }
    tx.oncomplete = () => { request.result.close(); resolve() }
  }
}))
const storedSchema = (reader: Page) => reader.evaluate(() => new Promise<number>((resolve) => {
  const request = indexedDB.open('my-states')
  request.onsuccess = () => { const all = request.result.transaction('boards').objectStore('boards').getAll(); all.onsuccess = () => { request.result.close(); resolve(all.result[0].schemaVersion) } }
}))
const failedLabel = (page: Page) => page.locator('.board-save-status.is-failed')

test('R1 A: a Canvas change refused because the board was saved by a newer version stays Not saved after an unrelated rename succeeds', async ({ browser }) => {
  const s = await session(browser)
  const images = await panelOfType(s.page, 'slideshow')
  const before = await storedPanel(s.reader, images.panelId)
  await markBoardNewer(s.page)
  await s.page.evaluate((id) => { void window.myStates!.dispatch({ kind: 'panel.move', panelId: id, x: 515, y: 55 }) }, images.panelId)
  await expect(s.page.getByText('This board needs a newer version of my-states.')).toBeVisible({ timeout: 5000 })
  await expect(failedLabel(s.page)).toBeVisible()
  // A rename in this tab: its own write succeeds (it keeps the newer record as it is).
  s.page.once('dialog', (dialog) => void dialog.accept('Renamed after refusal'))
  await s.page.getByRole('button', { name: 'Board and panel options' }).click()
  await s.page.getByRole('menuitem', { name: /Rename/ }).click()
  await expect.poll(async () => (await storedBoards(s.reader))[0].name).toBe('Renamed after refusal')
  await s.page.waitForTimeout(800)
  // The refused change was never written, and the label must not say otherwise.
  expect(await storedPanel(s.reader, images.panelId)).toMatchObject({ x: before!.x, y: before!.y })
  await expect(failedLabel(s.page)).toBeVisible()
  expect(await label(s.page)).not.toContain('Saved')
  await s.context.close()
})

test('R1 B: after a refused write leaves nothing queued, Retry save does not report success', async ({ browser }) => {
  const s = await session(browser)
  const images = await panelOfType(s.page, 'slideshow')
  await markBoardNewer(s.page)
  await s.page.evaluate((id) => { void window.myStates!.dispatch({ kind: 'panel.move', panelId: id, x: 525, y: 56 }) }, images.panelId)
  await expect(failedLabel(s.page)).toBeVisible({ timeout: 5000 })
  // An explicit flush with an empty queue: still Not saved, the message still there.
  await s.page.getByRole('button', { name: 'Retry save' }).click()
  await s.page.waitForTimeout(800)
  await expect(failedLabel(s.page)).toBeVisible()
  await expect(s.page.getByText('This board needs a newer version of my-states.')).toBeVisible()
  expect(await storedSchema(s.reader)).toBeGreaterThan(2)
  await s.context.close()
})

test('R1 C: a board write failing for now holds back a rename behind it; nothing reads Saved until both commit', async ({ browser }) => {
  const s = await session(browser)
  const images = await panelOfType(s.page, 'slideshow')
  await s.page.evaluate(() => { (window as unknown as { __boardFault: unknown }).__boardFault = { count: 1000 } })
  await s.page.evaluate((id) => { void window.myStates!.dispatch({ kind: 'panel.move', panelId: id, x: 535, y: 57 }) }, images.panelId)
  await expect(failedLabel(s.page)).toBeVisible({ timeout: 3000 })
  s.page.once('dialog', (dialog) => void dialog.accept('Renamed while failing'))
  await s.page.getByRole('button', { name: 'Board and panel options' }).click()
  await s.page.getByRole('menuitem', { name: /Rename/ }).click()
  await s.page.waitForTimeout(1500)
  expect(await label(s.page)).not.toContain('Saved')
  // Storage recovers: Retry save writes both, and only then Saved.
  await s.page.evaluate(() => { (window as unknown as { __boardFault: unknown }).__boardFault = { count: 0 } })
  await s.page.getByRole('button', { name: 'Retry save' }).click()
  await expect.poll(async () => (await storedPanel(s.reader, images.panelId))?.x).toBe(535)
  await expect.poll(async () => (await storedBoards(s.reader))[0].name).toBe('Renamed while failing')
  await expect.poll(async () => label(s.page)).toContain('Saved')
  await s.context.close()
})

test('R1 E: after a refused write, Export, Duplicate and Share refuse rather than package the older stored board as the latest', async ({ browser }) => {
  const s = await session(browser)
  const images = await panelOfType(s.page, 'slideshow')
  await markBoardNewer(s.page)
  await s.page.evaluate((id) => { void window.myStates!.dispatch({ kind: 'panel.move', panelId: id, x: 545, y: 58 }) }, images.panelId)
  await expect(failedLabel(s.page)).toBeVisible({ timeout: 5000 })
  let downloaded = false
  s.page.on('download', () => { downloaded = true })
  await chooseBoardMenuItem(s.page, 'Export board')
  await s.page.waitForTimeout(1000)
  expect(downloaded).toBe(false)
  await chooseBoardMenuItem(s.page, 'Duplicate board')
  await s.page.waitForTimeout(1000)
  expect((await storedBoards(s.reader)).length).toBe(1)
  // Share: nothing is uploaded (the share service is stood in for; any upload would be recorded).
  let uploads = 0
  await s.page.route('**/api/boardShares?action=create*', (route) => route.fulfill({ status: 201, contentType: 'application/json', body: JSON.stringify({ id: 'a'.repeat(48), uploadToken: 't', url: 'https://trial-r2.example.test/staging/a.zip', headers: { 'Content-Type': 'application/zip', 'If-None-Match': '*' } }) }))
  await s.page.route('https://trial-r2.example.test/staging/a.zip', (route) => { if (route.request().method() === 'PUT') uploads++; return route.fulfill({ status: 200, headers: { 'Access-Control-Allow-Origin': '*' } }) })
  await s.page.getByRole('button', { name: 'Share', exact: true }).click()
  await s.page.getByRole('dialog', { name: 'Share a board' }).getByRole('button', { name: 'Share', exact: true }).click()
  await s.page.waitForTimeout(1500)
  expect(uploads).toBe(0)
  await expect(s.page.getByLabel('Share link')).toHaveCount(0)
  await expect(failedLabel(s.page)).toBeVisible()
  await s.context.close()
})

test('R1 E: a board deleted in another tab: the stale tab says Not saved, and moving to another board starts clean there', async ({ browser }) => {
  const s = await session(browser)
  s.page.once('dialog', (dialog) => void dialog.accept('Survivor'))
  await s.page.getByRole('combobox', { name: 'Open board' }).click(); await s.page.getByRole('button', { name: 'New board' }).click()
  await waitForCanvas(s.page)
  await s.page.getByRole('combobox', { name: 'Open board' }).click(); await s.page.getByRole('listbox', { name: 'Boards' }).getByRole('option', { name: 'A new board', exact: true }).click()
  await waitForCanvas(s.page)
  const stale = await open(s.context)
  const images = await panelOfType(stale, 'slideshow')
  s.page.once('dialog', (dialog) => void dialog.accept())
  await s.page.getByRole('button', { name: 'Board and panel options' }).click()
  await s.page.getByRole('menuitem', { name: /Delete board/ }).click()
  await expect.poll(async () => (await storedBoards(s.reader)).length).toBe(1)
  await stale.evaluate((id) => { void window.myStates!.dispatch({ kind: 'panel.move', panelId: id, x: 555, y: 59 }) }, images.panelId)
  await expect(stale.getByText('This board no longer exists. Your changes have not been saved.')).toBeVisible({ timeout: 5000 })
  await expect(failedLabel(stale)).toBeVisible()
  expect((await storedBoards(s.reader)).length).toBe(1)
  // Moving to the remaining board: that board's state is what the label now describes.
  await stale.getByRole('combobox', { name: 'Open board' }).click(); await stale.getByRole('listbox', { name: 'Boards' }).getByRole('option', { name: 'Survivor', exact: true }).click()
  await waitForCanvas(stale)
  await expect.poll(async () => label(stale)).toContain('Saved')
  expect((await storedBoards(s.reader)).map((board) => board.name)).toEqual(['Survivor'])
  await s.context.close()
})

// ---------------------------------------------------------------- L: local imported pictures

test('L: a board with pictures imported from this computer: a drag is saved promptly, the document holds no picture data, and it reopens with its pictures', async ({ browser }, testInfo) => {
  // Choosing a folder (webkitdirectory) is only automatable in Chromium.
  test.skip(testInfo.project.name !== 'chromium', 'Folder upload is automatable only in Chromium')
  const s = await session(browser)
  const images = await panelOfType(s.page, 'slideshow')
  await (await shapeOf(s.page, images.panelId)).locator('input.visually-hidden-file-input').setInputFiles('browser-tests/fixtures/picture-folder')
  await expect((await shapeOf(s.page, images.panelId)).locator('img.slideshow-image-layer')).toBeVisible()
  await dragTitle(s.page, images.panelId, 60, 20)
  const moved = await live(s.page, images.panelId)
  await s.page.reload(); await waitForCanvas(s.page)
  const [board] = await storedBoards(s.reader)
  expect(board.panels.find((panel) => panel.panelId === images.panelId)).toMatchObject({ x: moved.x, y: moved.y })
  expect(board.documentText).not.toMatch(/data:image|base64/)
  expect(board.documentText).toContain('session-assets')
  await expect((await shapeOf(s.page, images.panelId)).locator('img.slideshow-image-layer')).toBeVisible()
  await s.context.close()
})

// ---------------------------------------------------------------- J: a genuinely hidden page

test('J: a Canvas change and the tab hidden at once (no pagehide): committed while hidden', async ({}, testInfo) => {
  test.skip(testInfo.project.name !== 'chromium', 'Drives a Chromium of its own over the DevTools protocol')
  const base = String(testInfo.project.use.baseURL)
  const browser = await RawChromium.launch(9500 + testInfo.workerIndex)
  try {
    while ((await browser.targets()).length === 0) await new Promise((resolve) => setTimeout(resolve, 200))
    const a = await browser.firstTab()
    await a.send('Page.enable')
    await a.send('Page.addScriptToEvaluateOnNewDocument', { source: `localStorage.setItem('mic:welcome-hidden', '1'); window.__lifecycle = []; document.addEventListener('visibilitychange', () => window.__lifecycle.push('visibilitychange:' + document.visibilityState)); window.addEventListener('pagehide', () => window.__lifecycle.push('pagehide'))` })
    await a.send('Page.navigate', { url: base })
    await a.waitFor(`document.querySelector('.panel-notes-surface .ProseMirror') && window.myStates`)
    await new Promise((resolve) => setTimeout(resolve, 1500))
    const storedX = `new Promise((resolve) => { const o = indexedDB.open('my-states'); o.onsuccess = () => { const all = o.result.transaction('boards').objectStore('boards').getAll(); all.onsuccess = () => { o.result.close(); const s = Object.values(all.result[0].document.store).find((r) => r.typeName === 'shape' && r.props.panel.type === 'slideshow'); resolve(Math.round(s.x)) } } })`
    // A change with no gesture, then hidden well inside its 150 ms.
    await a.evaluate(`(() => { const id = window.myStates.describe().panels.find((p) => p.type === 'slideshow').panelId; void window.myStates.dispatch({ kind: 'panel.move', panelId: id, x: 432, y: 40 }); return true })()`)
    await browser.openTab('about:blank')
    await a.waitFor(`document.visibilityState === 'hidden'`, 5000)
    await new Promise((resolve) => setTimeout(resolve, 1000))
    const lifecycle = await a.evaluate<string[]>('window.__lifecycle')
    expect(lifecycle).toContain('visibilitychange:hidden')
    expect(lifecycle).not.toContain('pagehide')
    expect(await a.evaluate<number>(storedX)).toBe(432)
  } finally {
    browser.close()
  }
})
