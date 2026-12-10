import { expect, test, type Page } from '@playwright/test'
import { boardPicker, boardPickerNames, describeCanvas, dragLocator, noteBodyOf, openApp, readStorage, shapeOf, titleOf, waitForCanvas } from './helpers'

/**
 * Grouped presentation changes (src/presentationPublication.ts) and what
 * happens when one fails (src/canvasSafety.ts).
 *
 * The helper has no menu command yet, so it is driven through the
 * development-only `window.__presentation`. Failures are injected through
 * tldraw's own side-effect registration on the live editor, the one place a
 * real failure could come from.
 *
 * Every test starts the same way: Music hidden and Writing moved by earlier
 * undoable edits, and Images selected.
 */

interface Ids { img: string; notes: string; music: string; imgShape: string; boardId: string; notesX: number; notesY: number }
type TestEditor = {
  select(id: string): void
  selectNone(): void
  undo(): void
  redo(): void
  getCanUndo(): boolean
  getCanRedo(): boolean
  getIsReadonly(): boolean
  getSelectedShapeIds(): string[]
  getShape(id: string): { isLocked: boolean } | undefined
  getCurrentPageShapes(): Array<{ id: string; props: { panelId?: string } }>
  getCurrentPageState(): { meta: Record<string, unknown> }
  updateInstanceState(partial: { isReadonly: boolean }): void
  clearHistory(): void
  sideEffects: { registerAfterChangeHandler(type: string, handler: (previous: unknown, next: { meta?: Record<string, unknown> }) => void): () => void }
}
declare global { interface Window { __spike?: { editor: TestEditor } } }

async function setUp(page: Page, options: { hideMusic?: boolean } = {}): Promise<Ids> {
  await openApp(page)
  return page.evaluate(async ({ hideMusic }) => {
    const editor = window.__spike!.editor
    const panels = window.myStates!.describe().panels
    const of = (type: string) => panels.find((panel) => panel.type === type)!
    const img = of('slideshow'), notes = of('notes'), music = of('spotify')
    if (hideMusic) await window.myStates!.dispatch({ kind: 'panel.setVisible', panelId: music.panelId, visible: false })
    await window.myStates!.dispatch({ kind: 'panel.move', panelId: notes.panelId, x: notes.x + 40, y: notes.y })
    const imgShape = editor.getCurrentPageShapes().find((shape) => shape.props.panelId === img.panelId)!.id
    editor.select(imgShape)
    return { img: img.panelId, notes: notes.panelId, music: music.panelId, imgShape, boardId: window.myStates!.describe().board!.id, notesX: notes.x + 40, notesY: notes.y }
  }, { hideMusic: options.hideMusic ?? true })
}

/** The representative grouped change: move and widen Writing, reveal Music, hide the selected Images. */
const groupedChange = (ids: Ids): Array<{ panelId: string; x?: number; y?: number; w?: number; h?: number; visible?: boolean }> => [
  { panelId: ids.notes, x: ids.notesX + 60, w: 480 },
  { panelId: ids.music, visible: true, x: ids.notesX + 600, h: 400 },
  { panelId: ids.img, visible: false },
]

async function canvasState(page: Page) {
  return page.evaluate(() => {
    const editor = window.__spike!.editor
    const panels = window.myStates!.describe().panels.map(({ panelId, x, y, w, h, visible }) => ({ panelId, x, y, w, h, visible }))
    const shapeOfPanel = (panelId: string) => editor.getCurrentPageShapes().find((shape) => shape.props.panelId === panelId)!.id
    return {
      panels,
      locked: panels.map((panel) => editor.getShape(shapeOfPanel(panel.panelId))!.isLocked),
      selected: editor.getSelectedShapeIds(),
      meta: JSON.stringify(editor.getCurrentPageState().meta),
    }
  })
}

/** Board content only: a click still selects in read-only mode, and selection is not part of the board. */
const boardContent = (state: Awaited<ReturnType<typeof canvasState>>) => ({ panels: state.panels, locked: state.locked, meta: state.meta })

/** What the toolbar believes is selected (the app's own mirror of tldraw's selection). */
async function toolbarSelection(page: Page) {
  const menu = page.getByRole('button', { name: 'Board and panel options' })
  await menu.click()
  const text = await page.locator('#toolbar-selected-panel-heading').innerText()
  await menu.click()
  return /none selected/i.test(text) ? 'none' : 'one'
}

/** A failure inside tldraw's transaction, after it has recorded the change for undo. */
async function failNextPresentationWrite(page: Page) {
  await page.evaluate(() => {
    const editor = window.__spike!.editor
    const remove = editor.sideEffects.registerAfterChangeHandler('instance_page_state', (_previous, next) => {
      if (next.meta?.myStatesPresentation !== undefined) {
        remove()
        throw new Error('injected failure after the change was recorded')
      }
    })
  })
}

test('a grouped change is written as one undo step', async ({ page }) => {
  const ids = await setUp(page)
  const before = await canvasState(page)
  const result = await page.evaluate((changes) => window.__presentation!.publish(changes, {}, 'arrange'), groupedChange(ids))
  expect(result.status).toBe('published')
  const after = await canvasState(page)
  const music = after.panels.find((panel) => panel.panelId === ids.music)!
  const img = after.panels.find((panel) => panel.panelId === ids.img)!
  expect(music).toMatchObject({ visible: true, h: 400 })
  expect(img.visible).toBe(false)
  expect(after.locked[after.panels.indexOf(img)]).toBe(true)
  expect(after.locked[after.panels.indexOf(music)]).toBe(false)
  expect(after.selected).toEqual([])
  expect(await toolbarSelection(page)).toBe('none')

  await page.evaluate(() => { window.__spike!.editor.undo() })
  expect(await canvasState(page)).toEqual(before)
  await page.evaluate(() => { window.__spike!.editor.redo() })
  expect(await canvasState(page)).toEqual(after)
  // The earlier move of Writing is the next step back.
  await page.evaluate(() => { const editor = window.__spike!.editor; editor.undo(); editor.undo() })
  expect((await describeCanvas(page)).panels.find((panel) => panel.panelId === ids.notes)!.x).toBe(ids.notesX - 40)
})

test('rejected and unchanged requests leave the board and its history alone', async ({ page }) => {
  const ids = await setUp(page)
  const before = await canvasState(page)
  const results = await page.evaluate(({ ids, changes }) => {
    const editor = window.__spike!.editor
    const presentation = window.__presentation!
    const out: Record<string, unknown> = {}
    const attempt = (name: string, list: typeof changes) => { out[name] = presentation.publish(list, {}, name) }
    attempt('belowMinimum', [{ panelId: ids.notes, w: 100 }])
    attempt('notFinite', [{ panelId: ids.notes, x: Number.NaN }])
    attempt('negative', [{ panelId: ids.notes, w: -5 }])
    attempt('missing', [{ panelId: 'no-such-panel', x: 0 }])
    attempt('duplicate', [{ panelId: ids.notes, x: 0 }, { panelId: ids.notes, y: 0 }])
    editor.updateInstanceState({ isReadonly: true })
    attempt('readOnly', changes)
    editor.updateInstanceState({ isReadonly: false })
    // Prepared, then the board changes, then published.
    const prepared = presentation.prepare(changes, {})
    editor.selectNone()
    out.stale = presentation.publishPrepared(prepared, 'stale')
    editor.select(ids.imgShape)
    return out
  }, { ids, changes: groupedChange(ids) })
  expect(results).toEqual({
    belowMinimum: { status: 'rejected', reason: 'invalid-geometry' },
    notFinite: { status: 'rejected', reason: 'invalid-geometry' },
    negative: { status: 'rejected', reason: 'invalid-geometry' },
    missing: { status: 'rejected', reason: 'missing-panel' },
    duplicate: { status: 'rejected', reason: 'duplicate-panel' },
    readOnly: { status: 'rejected', reason: 'read-only' },
    stale: { status: 'rejected', reason: 'stale' },
  })
  expect(await canvasState(page)).toEqual(before)

  // A drag in progress: publishing now would be rolled back with the drag if it were cancelled.
  const title = await titleOf(page, ids.notes)
  const box = (await title.boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width / 2 + 40, box.y + box.height / 2 + 30, { steps: 8 })
  const duringDrag = await page.evaluate((changes) => window.__presentation!.publish(changes, null, 'during drag'), groupedChange(ids))
  await page.keyboard.press('Escape')
  await page.mouse.up()
  expect(duringDrag).toEqual({ status: 'rejected', reason: 'busy' })

  // Unchanged: the same change twice writes once.
  const first = await page.evaluate((changes) => window.__presentation!.publish(changes, {}, 'arrange'), groupedChange(ids))
  const second = await page.evaluate((changes) => window.__presentation!.publish(changes.map(({ panelId }) => ({ panelId })), {}, 'again'), groupedChange(ids))
  expect(first.status).toBe('published')
  expect(second).toEqual({ status: 'unchanged' })
  // One undo takes back the change, so no empty or extra step was added by the second request.
  await page.evaluate(() => { window.__spike!.editor.undo() })
  const afterUndo = await canvasState(page)
  expect(afterUndo.panels).toEqual(before.panels)
})

test('a locked shown panel, a hidden unlocked panel and a rotated panel are refused', async ({ page }) => {
  const ids = await setUp(page)
  const results = await page.evaluate((ids) => {
    const editor = window.__spike!.editor as unknown as { run(fn: () => void, opts: object): void; store: { put(records: unknown[]): void }; getShape(id: string): Record<string, unknown> }
    const shapeIdOf = (panelId: string) => window.__spike!.editor.getCurrentPageShapes().find((shape) => shape.props.panelId === panelId)!.id
    const withShape = (panelId: string, patch: Record<string, unknown>, fn: () => unknown) => {
      const id = shapeIdOf(panelId)
      const original = editor.getShape(id)
      editor.run(() => editor.store.put([{ ...original, ...patch }]), { history: 'ignore' })
      try { return fn() } finally { editor.run(() => editor.store.put([original]), { history: 'ignore' }) }
    }
    const publish = (panelId: string) => window.__presentation!.publish([{ panelId, y: 10 }], null, 'refused')
    return {
      lockedShown: withShape(ids.notes, { isLocked: true }, () => publish(ids.notes)),
      hiddenUnlocked: withShape(ids.music, { isLocked: false }, () => publish(ids.music)),
      rotated: withShape(ids.notes, { rotation: 0.2 }, () => publish(ids.notes)),
    }
  }, ids)
  expect(results).toEqual({
    lockedShown: { status: 'rejected', reason: 'locked' },
    hiddenUnlocked: { status: 'rejected', reason: 'hidden-unlocked' },
    rotated: { status: 'rejected', reason: 'rotated' },
  })
})

test('a failed change is taken back, canvas undo is cleared, and work carries on', async ({ page }) => {
  const ids = await setUp(page)
  // A valid change whose save is still pending, and writing typed just before the failure.
  const valid = await page.evaluate((ids) => window.__presentation!.publish([{ panelId: ids.notes, y: ids.notesY + 21 }], null, 'valid'), ids)
  expect(valid.status).toBe('published')
  await page.evaluate(() => { window.__spike!.editor.selectNone() })
  const body = noteBodyOf(await shapeOf(page, ids.notes))
  await body.click()
  await page.keyboard.type('Pending words.')
  await page.evaluate((imgShape) => { window.__spike!.editor.select(imgShape) }, ids.imgShape)
  const before = await canvasState(page)

  await failNextPresentationWrite(page)
  const result = await page.evaluate((changes) => window.__presentation!.publish(changes, {}, 'arrange'), groupedChange(ids))
  expect(result.status).toBe('contained')
  await expect(page.getByText(/Canvas undo history has been cleared/)).toBeVisible()
  expect(await canvasState(page)).toEqual(before)
  expect(await page.evaluate(() => [window.__spike!.editor.getCanUndo(), window.__spike!.editor.getCanRedo()])).toEqual([false, false])
  // The toolbar's idea of the selection was put back with the selection itself.
  expect(await toolbarSelection(page)).toBe('one')
  // Neither undo nor redo can bring the rejected change back.
  await page.evaluate(() => { const editor = window.__spike!.editor; editor.undo(); editor.redo() })
  expect(await canvasState(page)).toEqual(before)
  expect(await page.evaluate(() => window.__presentation!.safety().status)).toBe('ok')

  // Normal work afterwards: a new grouped change with undo and redo, a drag, more writing.
  const next = await page.evaluate((ids) => window.__presentation!.publish([{ panelId: ids.notes, x: ids.notesX + 13 }], null, 'next'), ids)
  expect(next.status).toBe('published')
  await page.evaluate(() => { window.__spike!.editor.undo() })
  expect((await describeCanvas(page)).panels.find((panel) => panel.panelId === ids.notes)!.x).toBe(ids.notesX)
  await page.evaluate(() => { window.__spike!.editor.redo() })
  expect((await describeCanvas(page)).panels.find((panel) => panel.panelId === ids.notes)!.x).toBe(ids.notesX + 13)
  const xBeforeDrag = (await describeCanvas(page)).panels.find((panel) => panel.panelId === ids.notes)!.x
  await dragLocator(page, await titleOf(page, ids.notes), { dx: 60, dy: 0 })
  await expect.poll(async () => (await describeCanvas(page)).panels.find((panel) => panel.panelId === ids.notes)!.x).toBeGreaterThan(xBeforeDrag)
  await page.evaluate(() => { window.__spike!.editor.selectNone() })
  await body.click()
  await page.keyboard.press('End')
  await page.keyboard.type(' More.')
  await expect(body).toContainText('Pending words. More.')

  // What reaches storage: the valid change and the writing, never the rejected change.
  await expect.poll(async () => {
    const stored = await readStorage(page, ids.boardId)
    const notes = stored.panels.find((panel) => panel.panelId === ids.notes)!
    const music = stored.panels.find((panel) => panel.panelId === ids.music)!
    return { y: notes.y, musicVisible: music.visible, musicH: music.h, wrote: stored.notes.some((note) => note.content.includes('Pending words. More.')) }
  }).toEqual({ y: ids.notesY + 21, musicVisible: false, musicH: 280, wrote: true })
  await expect(page.getByText('Not saved', { exact: true })).toHaveCount(0)
  await page.reload()
  await waitForCanvas(page)
  const reloaded = (await describeCanvas(page)).panels
  expect(reloaded.find((panel) => panel.panelId === ids.notes)!.y).toBe(ids.notesY + 21)
  expect(reloaded.find((panel) => panel.panelId === ids.music)!.visible).toBe(false)
})

test('a successful grouped change adds no board write of its own', async ({ page }) => {
  // Board writes counted at IndexedDB itself.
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
  // An ordinary change whose save is still waiting, then a grouped change straight after.
  await page.evaluate((ids) => window.myStates!.dispatch({ kind: 'panel.move', panelId: ids.notes, x: ids.notesX, y: ids.notesY + 17 }), ids)
  const result = await page.evaluate((changes) => window.__presentation!.publish(changes, {}, 'arrange'), groupedChange(ids))
  expect(result.status).toBe('published')
  await page.waitForTimeout(1200)
  // One debounced save carries both changes.
  expect(await page.evaluate(() => (window as unknown as { __boardWrites: number }).__boardWrites)).toBe(1)
  const stored = (await readStorage(page, ids.boardId)).panels.find((panel) => panel.panelId === ids.notes)!
  expect([stored.x, stored.y]).toEqual([ids.notesX + 60, ids.notesY + 17])
})

test('a failure after the write keeps the change and its undo step', async ({ page }) => {
  const ids = await setUp(page)
  const before = await canvasState(page)
  const result = await page.evaluate((changes) => {
    const outcome = window.__presentation!.publish(changes, {}, 'arrange', { afterPublish: () => { throw new Error('injected follow-up failure') } })
    return { status: outcome.status, hasFollowUpError: 'followUpError' in outcome && Boolean(outcome.followUpError) }
  }, groupedChange(ids))
  expect(result).toEqual({ status: 'published', hasFollowUpError: true })
  expect((await canvasState(page)).panels).not.toEqual(before.panels)
  expect(await page.evaluate(() => window.__presentation!.safety().status)).toBe('ok')
  await page.evaluate(() => { window.__spike!.editor.undo() })
  expect(await canvasState(page)).toEqual(before)
})

test('when canvas undo cannot be cleared, the canvas stops and writing carries on', async ({ page }) => {
  // Music stays shown at its starting height here, so its first-use growth can be tried.
  const ids = await setUp(page, { hideMusic: false })
  // Before anything goes wrong, the toolbar offers undo and redo.
  await expect(page.getByRole('button', { name: /^Undo/ })).toHaveCount(1)
  await expect(page.getByRole('button', { name: /^Redo/ })).toHaveCount(1)
  await page.evaluate(() => { window.__spike!.editor.clearHistory = () => { throw new Error('injected: history could not be cleared') } })
  await failNextPresentationWrite(page)
  const before = await canvasState(page)
  const result = await page.evaluate((ids) => window.__presentation!.publish([{ panelId: ids.notes, x: ids.notesX + 60 }, { panelId: ids.music, h: 400 }], {}, 'arrange'), ids)
  expect(result).toMatchObject({ status: 'unsafe', reason: 'history-not-cleared' })
  expect(await page.evaluate(() => window.__presentation!.safety())).toMatchObject({ status: 'unsafe', persistenceSuspended: false })
  const notice = page.getByRole('alert').filter({ hasText: 'the canvas is paused' })
  await expect(notice).toBeVisible()
  await expect(notice.getByRole('button', { name: 'Reload page' })).toBeVisible()
  expect(boardContent(await canvasState(page))).toEqual(boardContent(before))

  // Canvas undo and redo, from every way in, change nothing (the history still holds the rejected change).
  expect(await page.evaluate(() => window.__spike!.editor.getCanUndo())).toBe(true)
  // tldraw leaves its undo and redo buttons out in read-only mode (they were shown before the failure).
  await expect(page.getByRole('button', { name: /^Undo/ })).toHaveCount(0)
  await expect(page.getByRole('button', { name: /^Redo/ })).toHaveCount(0)
  await page.keyboard.press('Control+z')
  await page.keyboard.press('Control+Shift+z')
  expect(boardContent(await canvasState(page))).toEqual(boardContent(before))
  // Read-only is held even when something tries to lift it.
  expect(await page.evaluate(() => { const editor = window.__spike!.editor; editor.updateInstanceState({ isReadonly: false }); return editor.getIsReadonly() })).toBe(true)
  // Moving a panel by hand does nothing.
  await dragLocator(page, await titleOf(page, ids.notes), { dx: 80, dy: 0 })
  expect(boardContent(await canvasState(page))).toEqual(boardContent(before))
  // Grouped changes are refused.
  expect(await page.evaluate((ids) => window.__presentation!.publish([{ panelId: ids.notes, x: 0 }], null, 'after'), ids)).toEqual({ status: 'rejected', reason: 'canvas-unsafe' })
  // Music's automatic growth on first use does not happen.
  await (await shapeOf(page, ids.music)).getByPlaceholder(/Search (songs|playlists)/).fill('a')
  await page.waitForTimeout(500)
  expect((await describeCanvas(page)).panels.find((panel) => panel.panelId === ids.music)!.h).toBe(280)
  // Editor mode's own undo shortcut is refused too.
  await page.getByRole('group', { name: 'View' }).getByRole('button', { name: 'Editor' }).click()
  await page.keyboard.press('Control+z')
  await page.keyboard.press('Control+y')
  await page.getByRole('group', { name: 'View' }).getByRole('button', { name: 'Canvas' }).click()
  expect((await canvasState(page)).panels).toEqual(before.panels)

  // Writing is unaffected and still saved.
  const body = noteBodyOf(await shapeOf(page, ids.notes))
  await body.click()
  await page.keyboard.type('Written while paused.')
  await expect.poll(async () => (await readStorage(page, ids.boardId)).notes.some((note) => note.content.includes('Written while paused.'))).toBe(true)
  // Writing undo belongs to the writing editor and still works.
  await page.waitForTimeout(700)
  await page.keyboard.type(' Then more.')
  await page.keyboard.press('Control+z')
  await expect(body).toContainText('Written while paused.')
  await expect(body).not.toContainText('Then more.')

  // The app's own panel commands are refused before they change anything,
  // including what the browser remembers about full screen.
  await page.evaluate(() => { window.__spike!.editor.selectNone() })
  // By keyboard: the pause notice is a toast over the top of the canvas, and in a wide-lettered theme (Terminal) it is tall
  // enough to cover this button, so a pointer click lands on the notice. What is under test is the refusal, not the pointer.
  const panelActions = (await shapeOf(page, ids.notes)).getByRole('button', { name: 'Writing panel actions' })
  await panelActions.focus()
  await page.keyboard.press('Enter')
  await page.getByRole('menuitem', { name: 'Expand panel to full screen' }).click()
  await expect(page.getByText(/so this cannot be changed now/).first()).toBeVisible()
  await expect(page.locator('.is-full-screen')).toHaveCount(0)
  expect(await page.evaluate(() => Object.keys(localStorage).filter((key) => key.startsWith('mic:full-screen')).length)).toBe(0)
  const refusedCommand = await page.evaluate((ids) => window.myStates!.dispatch({ kind: 'panel.move', panelId: ids.notes, x: 0, y: 0 }).then(() => 'done', (error: Error) => error.message), ids)
  expect(refusedCommand).toMatch(/canvas is paused/)
  // A new note is refused rather than made and never shown.
  const notesBefore = (await readStorage(page, ids.boardId)).notes.length
  const refusedNote = await page.evaluate((ids) => window.myStates!.dispatch({ kind: 'note.create', panelId: ids.notes }).then(() => 'done', (error: Error) => error.message), ids)
  expect(refusedNote).toMatch(/canvas is paused/)
  expect((await readStorage(page, ids.boardId)).notes.length).toBe(notesBefore)
  expect(boardContent(await canvasState(page))).toEqual(boardContent(before))

  // After the reload the board is as it was: nothing refused while paused is applied later.
  await notice.getByRole('button', { name: 'Reload page' }).click()
  await waitForCanvas(page)
  await page.waitForTimeout(600)
  expect(await page.evaluate(() => window.__presentation!.safety().status)).toBe('ok')
  expect((await describeCanvas(page)).panels.map(({ panelId, x, y, w, h, visible }) => ({ panelId, x, y, w, h, visible }))).toEqual(before.panels)
  await expect(page.locator('.is-full-screen')).toHaveCount(0)
})

test('P3B: with board saving stopped, no deadline, hiding or flush writes the unverified canvas, the label says Not saved, and an earlier valid capture that failed is retried alone', async ({ page }) => {
  const ids = await setUp(page)
  // A valid change made just before, not yet saved -- and its board write will fail once.
  await page.evaluate((ids) => window.__presentation!.publish([{ panelId: ids.notes, y: ids.notesY + 23 }], null, 'valid'), ids)
  await page.evaluate(() => {
    const w = window as unknown as { __boardPutContents: string[] }
    w.__boardPutContents = []
    let fail = 1
    const put = IDBObjectStore.prototype.put
    IDBObjectStore.prototype.put = function (value: unknown, key?: IDBValidKey) {
      if (this.name === 'boards') {
        w.__boardPutContents.push(JSON.stringify(value))
        const request = put.call(this, value, key)
        if (fail-- > 0) this.transaction.abort()
        return request
      }
      return put.call(this, value, key)
    }
  })
  await failNextPresentationWrite(page)
  const result = await page.evaluate((changes) => {
    const boardId = window.myStates!.describe().board!.id
    let calls = 0
    return window.__presentation!.publish(changes, {}, 'arrange', { currentBoardId: () => (calls++ === 0 ? boardId : null) })
  }, groupedChange(ids))
  expect(result).toMatchObject({ status: 'unsafe', reason: 'records-not-restored' })
  // The earlier valid capture: its first write failed, its automatic retry commits it.
  await expect.poll(async () => (await readStorage(page, ids.boardId)).panels.find((panel) => panel.panelId === ids.notes)!.y, { timeout: 5000 }).toBe(ids.notesY + 23)
  const savedAt = (await readStorage(page, ids.boardId)).updatedAt
  // Every write attempted after the failure carried one and the same capture -- the one taken before
  // the change (its failed write, then its retry) -- and no capture of the canvas as it stands.
  const written = await page.evaluate(() => (window as unknown as { __boardPutContents: string[] }).__boardPutContents)
  expect(written.length).toBe(2)
  const documents = written.map((record) => JSON.stringify((JSON.parse(record) as { document: unknown; local?: unknown }).document) + JSON.stringify((JSON.parse(record) as { local?: unknown }).local))
  expect(new Set(documents).size).toBe(1)
  // Deadlines come due, the page is hidden (the flush), more time passes: nothing more is written.
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' })
    document.dispatchEvent(new Event('visibilitychange'))
    delete (document as unknown as { visibilityState?: unknown }).visibilityState
  })
  await page.waitForTimeout(2500)
  expect((await readStorage(page, ids.boardId)).updatedAt).toBe(savedAt)
  expect(await page.evaluate(() => (window as unknown as { __boardPutContents: string[] }).__boardPutContents.length)).toBe(written.length)
  // The label does not contradict the notice: the canvas as it stands is not saved.
  await expect(page.locator('.board-save-status.is-failed')).toBeVisible()
  await expect(page.getByRole('alert').filter({ hasText: 'changes to it are not being saved' })).toBeVisible()
})

test('when the rollback cannot be confirmed, board saving stops but earlier work is kept', async ({ page }) => {
  const ids = await setUp(page)
  // A valid change made just before, not yet saved.
  await page.evaluate((ids) => window.__presentation!.publish([{ panelId: ids.notes, y: ids.notesY + 21 }], null, 'valid'), ids)
  await failNextPresentationWrite(page)
  const result = await page.evaluate((changes) => {
    // The board looks different by the time the failure is checked, so the
    // rollback cannot be confirmed.
    const boardId = window.myStates!.describe().board!.id
    let calls = 0
    return window.__presentation!.publish(changes, {}, 'arrange', { currentBoardId: () => (calls++ === 0 ? boardId : null) })
  }, groupedChange(ids))
  expect(result).toMatchObject({ status: 'unsafe', reason: 'records-not-restored' })
  expect(await page.evaluate(() => window.__presentation!.safety())).toMatchObject({ status: 'unsafe', persistenceSuspended: true })
  await expect(page.getByRole('alert').filter({ hasText: 'changes to it are not being saved' })).toBeVisible()

  // The earlier valid change reached storage; nothing after it is written over it.
  await expect.poll(async () => (await readStorage(page, ids.boardId)).panels.find((panel) => panel.panelId === ids.notes)!.y).toBe(ids.notesY + 21)
  const savedAt = (await readStorage(page, ids.boardId)).updatedAt
  await page.waitForTimeout(800)
  expect((await readStorage(page, ids.boardId)).updatedAt).toBe(savedAt)

  // Writing is still saved.
  await page.evaluate(() => { window.__spike!.editor.selectNone() })
  const body = noteBodyOf(await shapeOf(page, ids.notes))
  await body.click()
  await page.keyboard.type('Kept through the pause.')
  await expect.poll(async () => (await readStorage(page, ids.boardId)).notes.some((note) => note.content.includes('Kept through the pause.'))).toBe(true)

  // Opening another board waits for the reload: creating one is refused and this board stays open.
  const boardsBefore = await boardPickerNames(page)
  page.once('dialog', (dialog) => void dialog.accept('Should not be created'))
  await boardPicker(page).click()
  await page.getByRole('button', { name: 'New board' }).click()
  await expect(page.locator('.board-toolbar-error')).toContainText('Reload the page before opening, adding or removing boards')
  expect((await describeCanvas(page)).board!.id).toBe(ids.boardId)
  await page.keyboard.press('Escape')
  expect(await boardPickerNames(page)).toEqual(boardsBefore)

  // The reload the notice offers brings back a working canvas with the last good board.
  await page.getByRole('button', { name: 'Reload page' }).click()
  await waitForCanvas(page)
  expect(await page.evaluate(() => window.__presentation!.safety().status)).toBe('ok')
  const reloaded = (await describeCanvas(page)).panels
  expect(reloaded.find((panel) => panel.panelId === ids.notes)!.y).toBe(ids.notesY + 21)
  expect(reloaded.find((panel) => panel.panelId === ids.music)!.visible).toBe(false)
  expect(reloaded.find((panel) => panel.panelId === ids.notes)!.note?.content).toContain('Kept through the pause.')
})
