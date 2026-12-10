import { expect, test, type Locator, type Page } from '@playwright/test'
import { centerOf, describeCanvas, noteBodyOf, openApp, panelOfType, selectPanel, shapeOf, titleOf } from './helpers'

/**
 * Persistence P2F: the Writing editor keeps the keyboard it owns, and nothing
 * in the background takes it away.
 *
 * - P2 recorded "Ctrl+A then Backspace in an empty note deletes the panel".
 *   The real cause: with the caret at the very end of the document (a
 *   double-click in the blank space below the writing puts it there), the
 *   Writing toolbar's link check read one position past the end and threw;
 *   the whole panel was replaced by tldraw's error box, focus fell to the
 *   page, and the next Backspace or Delete deleted the still-selected panel.
 * - P2 recorded "a save completing returns focus to the note". The real cause:
 *   two clicks on a panel title within tldraw's double-click time made an
 *   invisible text shape, already being edited, which took the keyboard. It
 *   had nothing to do with saving; P2's quicker save only changed the test's
 *   timing. A save is now made to complete between selecting a panel and
 *   pressing Delete, deliberately, below.
 *
 * Genuine mouse and keyboard input throughout.
 */

const panelList = async (page: Page) => (await describeCanvas(page)).panels.map((panel) => `${panel.type}:${panel.panelId}`).sort()
const notesPanel = async (page: Page) => { const panel = await panelOfType(page, 'notes'); return { panelId: panel.panelId, noteId: (panel.config as { activeNoteId?: string }).activeNoteId } }
const activeClass = (page: Page) => page.evaluate(() => document.activeElement?.className?.toString() ?? '')
const shapeErrors = (page: Page) => page.locator('.tl-shape-error-boundary, .tl-error-boundary').count()

/** A double-click in the blank space of the note, below its writing (and on screen: in Editor mode the editor runs past the bottom). */
async function doubleClickBelowWriting(page: Page, body: Locator) {
  const box = (await body.boundingBox())!
  const point = { x: box.x + box.width / 2, y: box.y + Math.min(box.height * 0.75, 240) }
  expect(await page.evaluate(({ x, y }) => Boolean(document.elementFromPoint(x, y)?.closest('.notes-editor-content')), point)).toBe(true)
  await page.mouse.dblclick(point.x, point.y)
}

for (const [contents, key] of [['an empty note', 'Backspace'], ['an empty note', 'Delete'], ['a note with writing', 'Backspace'], ['a note with writing', 'Delete']] as const) {
  test(`${contents}: double-click below the writing, then Ctrl+A and ${key}, clears only the writing`, async ({ page }) => {
    // No editor tool may fail on the way, even one its boundary would contain (editorToolBoundary.tsx).
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    await openApp(page)
    const before = await panelList(page)
    let notes = await notesPanel(page)
    const body = noteBodyOf(await shapeOf(page, notes.panelId))
    // The note is recorded once it exists: typing into a panel with no note yet creates one (R1: this
    // was read before the typing, and the first note is created on a timing of its own).
    if (contents === 'a note with writing') { await body.click(); await page.keyboard.type('Some words to remove'); await page.waitForTimeout(400); notes = await notesPanel(page) }
    await doubleClickBelowWriting(page, body)
    expect(await shapeErrors(page)).toBe(0)
    await expect(body).toBeFocused()
    await page.keyboard.press('ControlOrMeta+A')
    await page.keyboard.press(key)
    await page.waitForTimeout(200)
    expect(await panelList(page)).toEqual(before)
    expect(await notesPanel(page)).toEqual(notes)
    await expect(body).toHaveText('')
    await expect(body).toBeFocused()
    // Once more in the now-empty note: still nothing reaches the canvas.
    await page.keyboard.press('ControlOrMeta+A')
    await page.keyboard.press(key)
    expect(await panelList(page)).toEqual(before)
    expect(errors).toEqual([])
  })
}

test('ordinary text deletion, also while another panel is selected on the canvas', async ({ page }) => {
  await openApp(page)
  const before = await panelList(page)
  const images = await panelOfType(page, 'slideshow')
  const notes = await notesPanel(page)
  const body = noteBodyOf(await shapeOf(page, notes.panelId))
  await selectPanel(page, images.panelId)
  await body.click()
  await page.keyboard.type('abcd')
  await page.keyboard.press('Backspace')
  await page.keyboard.press('ArrowLeft'); await page.keyboard.press('Delete')
  await expect(body).toHaveText('ab')
  expect(await panelList(page)).toEqual(before)
})

test('editor undo and redo stay the editor\'s; canvas Delete and canvas undo stay the canvas\'s', async ({ page }) => {
  await openApp(page)
  const before = await panelList(page)
  const notes = await notesPanel(page)
  const body = noteBodyOf(await shapeOf(page, notes.panelId))
  await body.click()
  await page.keyboard.type('one')
  await page.waitForTimeout(700)
  await page.keyboard.type(' two')
  await page.keyboard.press('ControlOrMeta+Z')
  await expect(body).toHaveText('one')
  await page.keyboard.press('ControlOrMeta+Shift+Z')
  await expect(body).toHaveText('one two')
  expect(await panelList(page)).toEqual(before)
  // The canvas, with the keyboard: Delete removes the selected panel, and undo brings it back.
  const images = await panelOfType(page, 'slideshow')
  await selectPanel(page, images.panelId)
  await page.locator('.tl-container').focus()
  await page.keyboard.press('Delete')
  await expect.poll(async () => (await panelList(page)).length).toBe(before.length - 1)
  await page.keyboard.press('ControlOrMeta+Z')
  await expect.poll(async () => panelList(page)).toEqual(before)
  await expect(body).toHaveText('one two')
})

test('double-clicking a panel title makes no hidden text shape; Delete still removes the selected panel', async ({ page }) => {
  await openApp(page)
  const before = await panelList(page)
  const shapes = await page.locator('.tl-shape').count()
  const images = await panelOfType(page, 'slideshow')
  const { x, y } = await centerOf(await titleOf(page, images.panelId))
  await page.mouse.dblclick(x, y)
  await page.waitForTimeout(200)
  // And two separate clicks a moment apart, as when selecting a panel twice.
  await page.mouse.click(x, y); await page.waitForTimeout(300); await page.mouse.click(x, y)
  await page.waitForTimeout(200)
  expect(await page.locator('.tl-shape').count()).toBe(shapes)
  expect(await activeClass(page)).toContain('tl-container')
  await page.keyboard.press('Delete')
  await expect.poll(async () => (await panelList(page)).length).toBe(before.length - 1)
})

test('in Editor mode, the same keys in an empty note clear only the writing', async ({ page }) => {
  await openApp(page)
  await page.getByRole('group', { name: 'View' }).getByRole('button', { name: 'Editor' }).click()
  await page.waitForTimeout(800)
  const before = await panelList(page)
  const notes = await notesPanel(page)
  // Editor mode keeps the canvas copy of the note mounted but hidden: the visible one is the editor.
  const body = page.locator('.notes-editor-content[contenteditable="true"]').filter({ visible: true }).first()
  await body.click()
  await doubleClickBelowWriting(page, body)
  for (const key of ['Backspace', 'Delete']) {
    await page.keyboard.press('ControlOrMeta+A')
    await page.keyboard.press(key)
  }
  await page.waitForTimeout(200)
  expect(await panelList(page)).toEqual(before)
  expect(await notesPanel(page)).toEqual(notes)
  await expect(body).toBeFocused()
})

/** The note save after the next one fails once, so it completes by its retry about half a second later. */
async function delayNextNoteSave(page: Page) {
  await page.evaluate(() => {
    const original = IDBObjectStore.prototype.put
    let left = 1
    IDBObjectStore.prototype.put = function (value: unknown, key?: IDBValidKey) {
      if (this.name === 'notes' && left > 0) { left--; const request = original.call(this, value, key); this.transaction.abort(); return request }
      return original.call(this, value, key)
    }
  })
}
/**
 * R2A: note saves fail until released, so "not saved yet" cannot race the first retry (about half a
 * second) on a slower engine. After release the next scheduled retry commits.
 */
async function holdNoteSaves(page: Page) {
  await page.evaluate(() => {
    const original = IDBObjectStore.prototype.put
    const held = window as unknown as { __holdNotes: boolean }
    held.__holdNotes = true
    IDBObjectStore.prototype.put = function (value: unknown, key?: IDBValidKey) {
      if (this.name === 'notes' && held.__holdNotes) { const request = original.call(this, value, key); this.transaction.abort(); return request }
      return original.call(this, value, key)
    }
  })
  return () => page.evaluate(() => { (window as unknown as { __holdNotes: boolean }).__holdNotes = false })
}
const committed = (page: Page, text: string) => page.evaluate((text) => new Promise<boolean>((resolve) => {
  const request = indexedDB.open('my-states')
  request.onsuccess = () => { const all = request.result.transaction(['notes']).objectStore('notes').getAll(); all.onsuccess = () => { request.result.close(); resolve(all.result.some((note: { content: string }) => note.content.includes(text))) } }
}), text)

test('a note save that completes after the person moved to the canvas leaves the keyboard there: Delete removes the selected panel', async ({ page }) => {
  await openApp(page)
  const before = await panelList(page)
  const notes = await notesPanel(page)
  const body = noteBodyOf(await shapeOf(page, notes.panelId))
  const release = await holdNoteSaves(page)
  await body.click()
  await page.keyboard.type('KEEP-FOCUS-1')
  const images = await panelOfType(page, 'slideshow')
  await selectPanel(page, images.panelId)
  await page.locator('.tl-container').focus()
  expect(await committed(page, 'KEEP-FOCUS-1')).toBe(false)
  // The save completes now, by its next retry.
  await release()
  await expect.poll(async () => committed(page, 'KEEP-FOCUS-1'), { timeout: 5000 }).toBe(true)
  await page.waitForTimeout(200)
  expect(await activeClass(page)).toContain('tl-container')
  await page.keyboard.press('Delete')
  await expect.poll(async () => (await panelList(page)).length).toBe(before.length - 1)
  expect((await panelList(page)).some((entry) => entry.startsWith('slideshow:'))).toBe(false)
  await expect(body).toHaveText('KEEP-FOCUS-1')
})

for (const target of ['a toolbar control', 'the Music panel search', 'an open dialog'] as const) {
  test(`a note save that completes while focus is in ${target} leaves it there`, async ({ page }) => {
    await openApp(page)
    const notes = await notesPanel(page)
    const body = noteBodyOf(await shapeOf(page, notes.panelId))
    await delayNextNoteSave(page)
    await body.click()
    await page.keyboard.type('KEEP-FOCUS-2')
    let focused: Locator
    if (target === 'a toolbar control') {
      focused = page.getByRole('button', { name: 'Share' }).first()
      await focused.focus()
    } else if (target === 'the Music panel search') {
      focused = page.getByPlaceholder('Search playlists').first()
      await focused.click()
    } else {
      await page.getByRole('button', { name: 'Settings', exact: true }).click()
      const dialog = page.getByRole('dialog', { name: 'Settings', exact: true })
      await expect(dialog).toBeVisible()
      focused = dialog.getByRole('button').first()
      await focused.focus()
    }
    await expect(focused).toBeFocused()
    await expect.poll(async () => committed(page, 'KEEP-FOCUS-2'), { timeout: 5000 }).toBe(true)
    await page.waitForTimeout(200)
    await expect(focused).toBeFocused()
  })
}

// ---------------------------------------------------------------- R1: the keyboard follows the surface the person activated

const geometry = (page: Page, panelId: string) => page.evaluate((id) => { const p = window.myStates!.describe().panels.find((panel) => panel.panelId === id)!; return { x: Math.round(p.x), y: Math.round(p.y), w: Math.round(p.w), h: Math.round(p.h) } }, panelId)

/** Writes in the note and waits for it to be kept, so the writing is its own undo step. */
async function writeInNote(page: Page, text: string) {
  const notes = await notesPanel(page)
  const body = noteBodyOf(await shapeOf(page, notes.panelId))
  await body.click()
  await page.keyboard.type(text)
  await page.waitForTimeout(700)
  return body
}

test('R1: a panel resized by its handle: Undo and Redo are the canvas\'s, Delete removes the panel, the writing is untouched', async ({ page }) => {
  await openApp(page)
  // The writing is put in through the command surface, so nothing in the note is focused or selected
  // beforehand: the drag below is the only thing that could take the keyboard there.
  const notes = await notesPanel(page)
  await page.evaluate((id) => { void window.myStates!.dispatch({ kind: 'note.setContent', panelId: id, content: 'Kept words' }) }, notes.panelId)
  const body = noteBodyOf(await shapeOf(page, notes.panelId))
  await expect(body).toHaveText('Kept words')
  const music = await panelOfType(page, 'spotify')
  const original = await geometry(page, music.panelId)
  await page.mouse.click(...Object.values(await centerOf(await titleOf(page, music.panelId))) as [number, number])
  // The left handle, dragged left across the space towards the Writing panel (where WebKit's own text
  // selection used to reach the note and take the keyboard with it).
  const handle = page.getByTestId('selection.resize.left')
  const box = (await handle.boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2); await page.mouse.down()
  for (let i = 1; i <= 8; i++) await page.mouse.move(box.x + box.width / 2 - i * 10, box.y + box.height / 2)
  await page.mouse.up()
  const resized = await geometry(page, music.panelId)
  expect(resized.w).not.toBe(original.w)
  expect(await activeClass(page)).toContain('tl-container')
  await page.keyboard.press('ControlOrMeta+Z')
  await expect.poll(async () => (await geometry(page, music.panelId)).w).toBe(original.w)
  await expect(body).toHaveText('Kept words')
  await page.keyboard.press('ControlOrMeta+Shift+Z')
  await expect.poll(async () => (await geometry(page, music.panelId)).w).toBe(resized.w)
  await expect(body).toHaveText('Kept words')
  // Still selected: Delete removes the panel, not a character of the writing.
  const before = await panelList(page)
  await page.keyboard.press('Delete')
  await expect.poll(async () => (await panelList(page)).length).toBe(before.length - 1)
  await expect(body).toHaveText('Kept words')
})

test('R1: writing, then a panel dragged by its title: Undo puts the panel back and leaves the writing', async ({ page }) => {
  await openApp(page)
  const body = await writeInNote(page, 'Still here')
  const images = await panelOfType(page, 'slideshow')
  const original = await geometry(page, images.panelId)
  const { x, y } = await centerOf(await titleOf(page, images.panelId))
  await page.mouse.move(x, y); await page.mouse.down()
  for (let i = 1; i <= 10; i++) await page.mouse.move(x + i * 12, y + i * 6)
  await page.mouse.up()
  expect((await geometry(page, images.panelId)).x).not.toBe(original.x)
  await page.keyboard.press('ControlOrMeta+Z')
  await expect.poll(async () => geometry(page, images.panelId)).toEqual(original)
  await expect(body).toHaveText('Still here')
})

test('R1: writing, then a click on the empty canvas: Backspace and Undo do not reach the writing', async ({ page }) => {
  await openApp(page)
  const body = await writeInNote(page, 'Untouched')
  const before = await panelList(page)
  // Below the panels: empty canvas.
  const viewport = page.viewportSize()!
  await page.mouse.click(viewport.width / 2, viewport.height - 30)
  await page.keyboard.press('Backspace')
  await page.keyboard.press('ControlOrMeta+Z')
  await page.waitForTimeout(300)
  await expect(body).toHaveText('Untouched')
  expect(await panelList(page)).toEqual(before)
})

test('R1: the canvas, then the note: Undo is the writing\'s and the panels stay where they are', async ({ page }) => {
  await openApp(page)
  const images = await panelOfType(page, 'slideshow')
  const { x, y } = await centerOf(await titleOf(page, images.panelId))
  await page.mouse.move(x, y); await page.mouse.down()
  for (let i = 1; i <= 6; i++) await page.mouse.move(x + i * 10, y)
  await page.mouse.up()
  const moved = await geometry(page, images.panelId)
  const body = await writeInNote(page, 'first')
  await page.keyboard.type(' second')
  await page.keyboard.press('ControlOrMeta+Z')
  await expect(body).toHaveText('first')
  expect(await geometry(page, images.panelId)).toEqual(moved)
})

test('R1: writing, then the Music search field: typing goes to the search and the writing is untouched', async ({ page }) => {
  await openApp(page)
  const body = await writeInNote(page, 'Notes text')
  const search = page.getByPlaceholder('Search playlists')
  await search.click()
  await page.keyboard.type('calm')
  await expect(search).toHaveValue('calm')
  await page.keyboard.press('Backspace')
  await expect(search).toHaveValue('cal')
  await expect(body).toHaveText('Notes text')
})

test('R1: selecting writing by dragging across it still selects text, and typing replaces it', async ({ page }) => {
  await openApp(page)
  const body = await writeInNote(page, 'select these words')
  const box = (await body.locator('p').first().boundingBox())!
  await page.mouse.move(box.x + 2, box.y + box.height / 2); await page.mouse.down()
  for (let i = 1; i <= 10; i++) await page.mouse.move(box.x + 2 + (box.width * i) / 10, box.y + box.height / 2)
  await page.mouse.up()
  expect((await page.evaluate(() => document.getSelection()?.toString() ?? '')).length).toBeGreaterThan(5)
  await page.keyboard.type('replaced')
  await expect(body).toHaveText('replaced')
})
