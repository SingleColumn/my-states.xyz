import { expect, test, type BrowserContext, type Page } from '@playwright/test'
import { chooseBoardMenuItem, createBoardFromToolbar, describeCanvas, dispatch, openApp, waitForCanvas } from './helpers'

/**
 * Stage 1, Step 6C: two tabs of the same browser profile -- one IndexedDB
 * database -- editing the same board. The policy is last writer wins (no
 * conflict detection, by decision). What is required, and tested here, is
 * narrower: each save stores one tab's complete capture, so the stored
 * document and its presentation recovery always belong together; metadata
 * written by another tab (name, theme) is kept; and a board deleted in one
 * tab is not brought back by the other tab's save.
 */

test.setTimeout(120_000)

const saved = (page: Page) => page.waitForTimeout(1000)
const stored = (page: Page, boardId: string) => page.evaluate((b) => new Promise<any>((resolve) => {
  const open = indexedDB.open('my-states')
  open.onsuccess = () => {
    const tx = open.result.transaction(['boards', 'notes'])
    const board = tx.objectStore('boards').get(b)
    const notes = tx.objectStore('notes').getAll()
    tx.oncomplete = () => { open.result.close(); resolve({ board: board.result ?? null, notes: notes.result.filter((n: any) => n.boardId === b) }) }
  }
}), boardId)
const shape = (record: any, panelId: string) => Object.values(record.document.store).find((r: any) => r.typeName === 'shape' && r.props?.panelId === panelId) as any
const command = (page: Page, name: string, ...args: unknown[]) => page.evaluate(({ name, args }) => JSON.parse(JSON.stringify((window.__presentation!.commands()! as any)[name](...args) ?? null)), { name, args })

async function twoTabs(context: BrowserContext) {
  await context.route('**/api/spotify/**', (route) => route.fulfill({ json: { items: [] } }))
  const a = await context.newPage()
  await openApp(a)
  const { panels, board } = await describeCanvas(a)
  await saved(a)
  const b = await context.newPage()
  await b.goto('/'); await waitForCanvas(b)
  expect((await describeCanvas(b)).board!.id).toBe(board!.id)
  const id = (type: string) => panels.find((p) => p.type === type)!.panelId
  return { a, b, boardId: board!.id, notes: id('notes'), images: id('slideshow'), music: id('spotify') }
}

test('each tab\'s save stores its own complete capture: the stored document and presentation facts always belong together', async ({ context }) => {
  const { a, b, boardId, notes, images } = await twoTabs(context)
  const original = shape((await stored(a, boardId)).board, notes)
  // Tab A: Writing full screen (a document change and a fact).
  expect(await command(a, 'togglePanelFullScreen', notes)).toMatchObject({ ok: true })
  await saved(a)
  let record = (await stored(a, boardId)).board
  expect(record.local.presentationRecovery.facts.fullScreen).toMatchObject({ panelId: notes, restore: { x: original.x, y: original.y } })
  expect(shape(record, notes).props.w).not.toBe(original.props.w)
  // Tab B, which never saw A's change: Images full screen.
  expect(await command(b, 'togglePanelFullScreen', images)).toMatchObject({ ok: true })
  await saved(b)
  record = (await stored(b, boardId)).board
  // B's capture, whole: Images full screen in both document and facts; Writing ordinary in both.
  expect(record.local.presentationRecovery.facts.fullScreen.panelId).toBe(images)
  expect(shape(record, notes)).toMatchObject({ x: original.x, y: original.y, props: { w: original.props.w, h: original.props.h } })
  // A last-writer-wins lost update, by policy: A's full screen is not in the stored board.
  // A third tab opens it whole and coherent, with no degraded-presentation notice.
  const c = await context.newPage()
  await c.goto('/'); await waitForCanvas(c); await c.waitForTimeout(800)
  await expect(c.getByText(/could not be restored/)).toHaveCount(0)
  expect(await c.evaluate(() => window.__presentation!.restoration.activeFullScreenHere())).toBe(images)
  // Tab A saves again after its own next edit: again A's whole capture, Writing full screen in both.
  await dispatch(a, { kind: 'panel.move', panelId: images, x: -900, y: -300 })
  await saved(a)
  record = (await stored(a, boardId)).board
  expect(record.local.presentationRecovery.facts.fullScreen.panelId).toBe(notes)
  expect(shape(record, notes).props.w).not.toBe(original.props.w)
  expect(shape(record, images)).toMatchObject({ x: -900, y: -300 })
})

test('a name and theme set in one tab are kept by the other tab\'s document saves', async ({ context }) => {
  const { a, b, boardId, notes } = await twoTabs(context)
  a.once('dialog', (dialog) => void dialog.accept('Named in tab A'))
  await chooseBoardMenuItem(a, 'Rename board')
  await dispatch(a, { kind: 'appearance.setBoardTheme', themeId: 'terminal' })
  await saved(a)
  await dispatch(b, { kind: 'panel.move', panelId: notes, x: -333, y: -111 })
  await saved(b)
  const record = (await stored(b, boardId)).board
  expect(record).toMatchObject({ name: 'Named in tab A', themeId: 'terminal' })
  expect(shape(record, notes)).toMatchObject({ x: -333, y: -111 })
  expect(record.local.presentationRecovery).toMatchObject({ version: 1 })
})

test('a board deleted in one tab is not brought back by the other tab\'s save', async ({ context }) => {
  const { a, b, boardId, notes } = await twoTabs(context)
  // A second board, so deleting this one leaves A somewhere to go.
  await createBoardFromToolbar(a, 'Somewhere else')
  const { switchBoard } = await import('./helpers')
  await switchBoard(a, (await describeCanvas(b)).board!.name)
  a.once('dialog', (dialog) => void dialog.accept())
  await chooseBoardMenuItem(a, 'Delete board')
  await expect.poll(async () => (await stored(a, boardId)).board).toBeNull()
  // Tab B still shows it, and edits it.
  await dispatch(b, { kind: 'panel.move', panelId: notes, x: -50, y: -50 })
  await saved(b); await b.waitForTimeout(800)
  expect((await stored(b, boardId)).board).toBeNull()
})
