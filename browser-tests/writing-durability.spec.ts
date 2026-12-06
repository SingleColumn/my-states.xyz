import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test'
import { choosePanelMenuItem, panelOfType, shapeOf, waitForCanvas } from './helpers'

/**
 * Persistence P2: recent Writing survives reload, navigation and tab closure
 * (a synchronous recovery copy, applied conditionally on the next visit),
 * saves are bounded (250 ms after the last edit, at most 2 s while typing),
 * the save label tells the truth, failed saves retry, and deleted notes and
 * boards stay deleted.
 *
 * Genuine typing into the Writing panel; the IndexedDB notes store and the
 * recovery copies are read from a separate same-origin page that never runs
 * the app. After a tab is closed, no same-origin page is opened for at least
 * 400 ms: opening one at once lets the closing page's write commit (the
 * Step 6C artifact, P1 report G.4), which would hide the loss being tested.
 * Content is synthetic.
 */

test.setTimeout(120_000)

const RECOVERY_PREFIX = 'mic:note-recovery:v2:'
const sleep = (page: Page, ms: number) => page.waitForTimeout(ms)

/** Test-only fault injection: the next N note writes fail (an aborted transaction, or a quota error). */
const FAULT_HOOK = () => {
  const original = IDBObjectStore.prototype.put
  IDBObjectStore.prototype.put = function (value: unknown, key?: IDBValidKey) {
    const fault = (window as unknown as { __noteFault?: { mode: string; count: number } }).__noteFault
    // Every note write this page attempts, in order (P2F: proves an older write never happened).
    if (this.name === 'notes') {
      const w = window as unknown as { __notePuts?: string[]; __notePutTimes?: number[] }
      ;(w.__notePuts ??= []).push(String((value as { content?: string }).content))
      ;(w.__notePutTimes ??= []).push(performance.now())
    }
    if (fault && fault.count > 0 && this.name === 'notes') {
      fault.count--
      if (fault.mode === 'quota') throw new DOMException('injected', 'QuotaExceededError')
      const request = original.call(this, value, key)
      this.transaction.abort()
      ;(window as unknown as { __noteFaultAt?: number }).__noteFaultAt = performance.now()
      return request
    }
    return original.call(this, value, key)
  }
}

interface Session { context: BrowserContext; page: Page; reader: Page }

async function open(context: BrowserContext): Promise<Page> {
  const page = await context.newPage()
  await page.goto('/')
  await waitForCanvas(page)
  await page.locator('.panel-notes-surface .ProseMirror').first().waitFor()
  await sleep(page, 600)
  return page
}

async function session(browser: Browser): Promise<Session> {
  const context = await browser.newContext()
  await context.addInitScript(() => window.localStorage.setItem('mic:welcome-hidden', '1'))
  await context.addInitScript(FAULT_HOOK)
  await context.route('**/api/spotify/**', (route) => route.fulfill({ json: { items: [] } }))
  await context.route(/https:\/\/[^/]*spotify\.com\//, (route) => route.abort())
  const page = await open(context)
  const reader = await context.newPage()
  await reader.goto('/favicon.svg')
  return { context, page, reader }
}

const editor = (page: Page) => page.locator('.panel-notes-surface .ProseMirror').first()
const editorText = (page: Page) => editor(page).evaluate((element) => element.textContent ?? '')
const label = (page: Page) => page.locator('.board-save-status').first().textContent()

/** The notes store as committed, read without running the app. */
const storedNotes = (reader: Page) => reader.evaluate(() => new Promise<Array<{ id: string; boardId: string; content: string; revision?: string }>>((resolve, reject) => {
  const request = indexedDB.open('my-states')
  request.onerror = () => reject(request.error)
  request.onsuccess = () => {
    const tx = request.result.transaction(['notes'])
    const all = tx.objectStore('notes').getAll()
    tx.oncomplete = () => { request.result.close(); resolve(all.result) }
  }
}))
const storedBoards = (reader: Page) => reader.evaluate(() => new Promise<string[]>((resolve) => {
  const request = indexedDB.open('my-states')
  request.onsuccess = () => {
    const tx = request.result.transaction(['boards'])
    const keys = tx.objectStore('boards').getAllKeys()
    tx.oncomplete = () => { request.result.close(); resolve(keys.result as string[]) }
  }
}))
const recoveryCopies = (reader: Page) => reader.evaluate((prefix) => Object.keys(localStorage).filter((key) => key.startsWith(prefix)).map((key) => ({ key, record: JSON.parse(localStorage.getItem(key)!) })), RECOVERY_PREFIX)
const has = (notes: Array<{ content: string }>, text: string) => notes.some((note) => note.content.includes(text))

async function typeAndSettle(page: Page, text: string) {
  await editor(page).click()
  await page.keyboard.press('Control+End')
  await page.keyboard.type(text)
  await expect.poll(async () => label(page), { timeout: 5000 }).toContain('Saved')
}

async function end(s: Session, how: 'reload' | 'navigate' | 'close'): Promise<Page> {
  if (how === 'reload') { await s.page.reload(); await waitForCanvas(s.page); await editor(s.page).waitFor(); return s.page }
  if (how === 'navigate') { await s.page.goto('/favicon.svg'); await sleep(s.reader, 400); await s.page.goto('/'); await waitForCanvas(s.page); await editor(s.page).waitFor(); return s.page }
  await s.page.close({ runBeforeUnload: true })
  // Not at once: see the file comment.
  await sleep(s.reader, 400)
  return open(s.context)
}

// ---------------------------------------------------------------- A, B

test('A: a single edit says "Saving…" at once, commits about 250 ms later, then says Saved; no recovery copy is left', async ({ browser }) => {
  const s = await session(browser)
  await typeAndSettle(s.page, 'P2-A-INITIAL')
  await editor(s.page).click(); await s.page.keyboard.press('Control+End')
  // Timed inside the page: in a browser whose automation is slow (WebKit here: about 165 ms a key, and
  // a round trip to the page can outlast 250 ms) the test's own steps would otherwise decide the result.
  await s.page.evaluate(() => {
    const w = window as unknown as { __edit?: { at: number; label?: string } }
    document.addEventListener('input', () => {
      w.__edit = { at: performance.now() }
      setTimeout(() => { w.__edit!.label = document.querySelector('.board-save-status')?.textContent ?? '' }, 50)
    }, { capture: true, once: true })
  })
  // One input event, so the edit has one moment.
  await s.page.keyboard.insertText(' P2-A-FINAL')
  await expect.poll(async () => has(await storedNotes(s.reader), 'P2-A-FINAL'), { timeout: 3000, intervals: [50] }).toBe(true)
  const timing = await s.page.evaluate(() => {
    const w = window as unknown as { __edit: { at: number; label: string }; __notePuts: string[]; __notePutTimes: number[] }
    const index = w.__notePuts.findIndex((content) => content.includes('P2-A-FINAL'))
    return { label: w.__edit.label, saveAfterMs: w.__notePutTimes[index] - w.__edit.at }
  })
  // 50 ms after the edit: "Saving…", not "Saved"; the save itself is issued after the 250 ms wait, not at once.
  expect(timing.label).toContain('Saving')
  expect(timing.saveAfterMs).toBeGreaterThanOrEqual(230)
  expect(timing.saveAfterMs).toBeLessThan(1500)
  await expect.poll(async () => label(s.page)).toContain('Saved')
  expect(await recoveryCopies(s.reader)).toEqual([])
  await s.context.close()
})

test('B: continuous typing is saved at least every 2 s; the label never says Saved while writing waits; the end is saved after the pause', async ({ browser }) => {
  const s = await session(browser)
  await typeAndSettle(s.page, 'P2-B-START')
  await editor(s.page).click(); await s.page.keyboard.press('Control+End')
  const lengths: number[] = []
  // The label 50 ms after each keystroke, with what the editor and the latest save held then, read
  // inside the page: a round trip from the test can itself outlast the 250 ms wait in a slow browser.
  await s.page.evaluate(() => {
    const w = window as unknown as { __labels: Array<{ label: string; editor: string; saved: string }>; __notePuts?: string[] }
    w.__labels = []
    document.addEventListener('input', () => setTimeout(() => w.__labels.push({
      label: document.querySelector('.board-save-status')?.textContent ?? '',
      editor: document.querySelector('.panel-notes-surface .ProseMirror')?.textContent ?? '',
      saved: w.__notePuts?.at(-1) ?? '',
    }), 50), true)
  })
  const started = Date.now()
  let i = 0
  let sampled = started
  while (Date.now() - started < 10_000) {
    // One input event per character: automated key-by-key typing is slow enough in some browsers
    // (WebKit here) that the gaps would exceed the 250 ms wait, which is not continuous typing.
    await s.page.keyboard.insertText('abcdefghij'[i++ % 10])
    // Sampled once a second by the clock, not every n keys: automated typing speed differs a lot between browsers.
    if (Date.now() - sampled >= 1000) {
      sampled = Date.now()
      lengths.push((await storedNotes(s.reader))[0]?.content.length ?? 0)
    }
    await sleep(s.page, 110)
  }
  // The stored note grew during typing (the 2 s cap), more than a few times.
  const increases = lengths.filter((length, index) => index > 0 && length > lengths[index - 1]).length
  expect(increases).toBeGreaterThanOrEqual(3)
  const labels = await s.page.evaluate(() => (window as unknown as { __labels: Array<{ label: string; editor: string; saved: string }> }).__labels)
  expect(labels.length).toBeGreaterThan(5)
  // "Saved" only when nothing waits: the latest save holds exactly what the editor holds. (Just
  // after a 2 s save commits, before the next keystroke, that is true and "Saved" is right.)
  const squash = (text: string) => text.replace(/\s+/g, '')
  expect(labels.filter((entry) => entry.label.includes('Saved') && squash(entry.saved) !== squash(entry.editor))).toEqual([])
  expect(labels.some((entry) => entry.label.includes('Saving'))).toBe(true)
  const typed = await editorText(s.page)
  await expect.poll(async () => (await storedNotes(s.reader))[0]?.content.replace(/\s+/g, '') ?? '', { timeout: 3000 }).toBe(typed.replace(/\s+/g, ''))
  await expect.poll(async () => label(s.page)).toContain('Saved')
  await s.context.close()
})

// ---------------------------------------------------------------- C

for (const how of ['reload', 'navigate', 'close'] as const) {
  for (const delay of [0, 100, 250, 400]) {
    test(`C: the latest writing survives ${how} ${delay} ms after the last keystroke, recovered and committed, with a notice`, async ({ browser }) => {
      const s = await session(browser)
      await typeAndSettle(s.page, `P2-C-INITIAL-${how}-${delay}`)
      await editor(s.page).click(); await s.page.keyboard.press('Control+End')
      const marker = `P2-C-FINAL-${how}-${delay}`
      await s.page.keyboard.type(` ${marker}`)
      if (delay) await sleep(s.page, delay)
      const reopened = await end(s, how)
      await expect.poll(async () => editorText(reopened), { timeout: 5000 }).toContain(marker)
      // Committed in IndexedDB, and the copy removed once it was.
      await expect.poll(async () => has(await storedNotes(s.reader), marker), { timeout: 3000 }).toBe(true)
      await expect.poll(async () => (await recoveryCopies(s.reader)).length, { timeout: 3000 }).toBe(0)
      expect((await storedNotes(s.reader))).toHaveLength(1)
      await s.context.close()
    })
  }
}

test('C2: when the recovery copy was what kept the writing, the person is told it was recovered', async ({ browser }) => {
  const s = await session(browser)
  await typeAndSettle(s.page, 'P2-C2-INITIAL')
  // No save of the final writing may commit, in any browser (WebKit commits a write started at
  // pagehide, which Chromium does not): only the copy can keep it.
  await s.page.evaluate(() => { (window as unknown as { __noteFault: unknown }).__noteFault = { mode: 'abort', count: 1000 } })
  await editor(s.page).click(); await s.page.keyboard.press('Control+End')
  await s.page.keyboard.type(' P2-C2-FINAL')
  await s.page.close({ runBeforeUnload: true })
  await sleep(s.reader, 400)
  // Before reopening: not in IndexedDB, but in a recovery copy holding the full Markdown.
  expect(has(await storedNotes(s.reader), 'P2-C2-FINAL')).toBe(false)
  const copies = await recoveryCopies(s.reader)
  expect(copies).toHaveLength(1)
  expect(copies[0].record.markdown).toContain('P2-C2-FINAL')
  // Taken at whichever of pagehide and visibilitychange the browser fires first (recovery does not depend on which).
  expect(['pagehide', 'hidden']).toContain(copies[0].record.capturedOn)
  const page = await open(s.context)
  await expect(page.getByText('Your recent writing has been recovered.')).toBeVisible()
  expect(await editorText(page)).toContain('P2-C2-FINAL')
  await s.context.close()
})

// ---------------------------------------------------------------- D, E

test('D: deletions, a cleared note, undo and redo are restored as the latest intent, never the longer earlier text', async ({ browser }) => {
  const s = await session(browser)
  const cases: Array<[string, (page: Page) => Promise<void>, (text: string) => boolean]> = [
    ['clear', async (page) => { await page.keyboard.press('Control+A'); await page.keyboard.press('Backspace') }, (text) => text.trim() === ''],
    ['replace', async (page) => { await page.keyboard.press('Control+A'); await page.keyboard.type('SHORT') }, (text) => text.trim() === 'SHORT'],
    ['undo', async (page) => { await page.keyboard.type(' EXTRA'); await sleep(page, 600); await page.keyboard.press('Control+Z') }, (text) => !text.includes('EXTRA') && text.includes('LONGER')],
    ['redo', async (page) => { await page.keyboard.type(' EXTRA'); await sleep(page, 600); await page.keyboard.press('Control+Z'); await sleep(page, 600); await page.keyboard.press('Control+Shift+Z') }, (text) => text.includes('EXTRA')],
  ]
  for (const [name, edit, expected] of cases) {
    // The starting text is set through the command surface: Ctrl+A then Backspace in an
    // already empty note reaches the canvas and removes the panel (a separate, pre-existing
    // behaviour, P2 report R), which is not what this test is about.
    const panelId = await s.page.evaluate(() => window.myStates!.describe().panels.find((p) => p.type === 'notes')!.panelId)
    await s.page.evaluate(([id, content]) => window.myStates!.dispatch({ kind: 'note.setContent', panelId: id, content }), [panelId, `LONGER EARLIER TEXT ${'word '.repeat(20)}`])
    await expect.poll(async () => (await storedNotes(s.reader))[0]?.content ?? '', { timeout: 3000 }).toContain('LONGER')
    // Past the editor's undo grouping (500 ms), so undo never also takes back the starting text.
    await sleep(s.page, 600)
    await editor(s.page).click(); await s.page.keyboard.press('Control+End')
    await edit(s.page)
    s.page = await end(s, 'reload')
    await expect.poll(async () => { const text = await editorText(s.page); return expected(text) ? true : `${name}: editor ${JSON.stringify(text.slice(0, 80))} stored ${JSON.stringify((await storedNotes(s.reader)).map((n) => n.content.slice(0, 40)))} copies ${JSON.stringify((await recoveryCopies(s.reader)).map((c) => [c.record.markdown.slice(0, 30), c.record.conflict?.reason ?? null]))}` }, { timeout: 5000 }).toBe(true)
    await expect.poll(async () => expected((await storedNotes(s.reader))[0]?.content ?? 'x'), { timeout: 3000, message: `${name} stored` }).toBe(true)
  }
  await s.context.close()
})

test('E: rich writing is recovered exactly: the committed Markdown equals what the editor held', async ({ browser }) => {
  const s = await session(browser)
  const picture = 'data:image/png;base64,' + btoa(String.fromCharCode(...Array.from({ length: 2000 }, (_, i) => i & 255)))
  const rich = ['# Heading', '', 'Text with **bold**, *italic*, <u>underline</u>, ==highlight==, <span data-font="serif" data-color="blue">styled</span> and a [link](https://example.com).', '',
    '- one', '- [x] done', '', '| a | b |', '| --- | --- |', '| 1 | 2 |', '', 'A note[^1].', '', '[^1]: Footnote.', '', `![picture](${picture} "Picture by someone")`].join('\n')
  const panelId = await s.page.evaluate(() => window.myStates!.describe().panels.find((p) => p.type === 'notes')!.panelId)
  await s.page.evaluate(([id, content]) => window.myStates!.dispatch({ kind: 'note.setContent', panelId: id, content }), [panelId, rich])
  await expect.poll(async () => label(s.page), { timeout: 5000 }).toContain('Saved')
  await editor(s.page).click(); await s.page.keyboard.press('Control+End')
  await s.page.keyboard.press('Enter'); await s.page.keyboard.press('Enter')
  await s.page.keyboard.type('P2-E-FINAL typed after two empty lines')
  // What the editor holds, as its own Markdown (asked of the app; this settles it but saves nothing).
  const expected = await s.page.evaluate(() => window.myStates!.describe().panels.find((p) => p.type === 'notes')!.note!.content)
  const reopened = await end(s, 'close')
  await expect.poll(async () => (await storedNotes(s.reader))[0]?.content, { timeout: 5000 }).toBe(expected)
  // The editor opens the recovered Markdown as the same document: its Markdown again is identical.
  expect(await reopened.evaluate(() => window.myStates!.describe().panels.find((p) => p.type === 'notes')!.note!.content)).toBe(expected)
  await expect(reopened.locator('.panel-notes-surface img[src^="data:image/png"]')).toHaveCount(1)
  await s.context.close()
})

// ---------------------------------------------------------------- F, G

test('F0: a save in flight that never commits, then more writing, then the page goes: the later writing is recovered (same editing)', async ({ browser }) => {
  const s = await session(browser)
  await typeAndSettle(s.page, 'P2-F0-A')
  // The next capture (B) fails and is retried; every write fails from here on.
  await s.page.evaluate(() => { (window as unknown as { __noteFault: unknown }).__noteFault = { mode: 'abort', count: 1000 } })
  await editor(s.page).click(); await s.page.keyboard.press('Control+End'); await s.page.keyboard.type(' P2-F0-B')
  await sleep(s.page, 700)
  await s.page.keyboard.type(' P2-F0-C')
  const reopened = await end(s, 'close')
  await expect.poll(async () => editorText(reopened), { timeout: 5000 }).toContain('P2-F0-C')
  await expect.poll(async () => has(await storedNotes(s.reader), 'P2-F0-C'), { timeout: 3000 }).toBe(true)
  expect(await recoveryCopies(s.reader)).toEqual([])
  await s.context.close()
})

test('F: a competing commit from another tab is not overwritten; the unsaved writing is kept and can be retrieved', async ({ browser }) => {
  const s = await session(browser)
  await typeAndSettle(s.page, 'P2-F-BASE')
  const other = await open(s.context)
  // Tab A types and is left before its save (held, so that is true in every browser); then tab B saves a different version.
  await s.page.evaluate(() => { (window as unknown as { __noteFault: unknown }).__noteFault = { mode: 'abort', count: 1000 } })
  await editor(s.page).click(); await s.page.keyboard.press('Control+End')
  await s.page.keyboard.type(' P2-F-TAB-A-UNSAVED')
  await s.page.close({ runBeforeUnload: true })
  await typeAndSettle(other, ' P2-F-TAB-B-COMMITTED')
  await other.close()
  await sleep(s.reader, 400)
  const page = await open(s.context)
  // B's committed version stands; A's writing is kept as a conflict, not merged or applied.
  expect(await editorText(page)).toContain('P2-F-TAB-B-COMMITTED')
  expect(await editorText(page)).not.toContain('P2-F-TAB-A-UNSAVED')
  await expect(page.getByText(/its note has changed since/)).toBeVisible()
  await page.getByRole('button', { name: 'Recovered writing', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Recovered writing' })
  await expect(dialog.getByRole('textbox')).toHaveValue(/P2-F-TAB-A-UNSAVED/)
  const download = page.waitForEvent('download')
  await dialog.getByRole('button', { name: 'Download' }).click()
  expect((await download).suggestedFilename()).toMatch(/\.md$/)
  // Still there after a reload, until discarded.
  await page.reload(); await waitForCanvas(page)
  await page.getByRole('button', { name: 'Recovered writing', exact: true }).click()
  page.once('dialog', (d) => void d.accept())
  await page.getByRole('dialog', { name: 'Recovered writing' }).getByRole('button', { name: 'Discard' }).click()
  expect(await recoveryCopies(s.reader)).toEqual([])
  await expect(page.getByRole('button', { name: 'Recovered writing', exact: true })).toHaveCount(0)
  await s.context.close()
})

test('G: two tabs leave different unsaved writing: both copies are kept, neither applied, and neither tab removed the other', async ({ browser }) => {
  const s = await session(browser)
  await typeAndSettle(s.page, 'P2-G-BASE')
  const other = await open(s.context)
  for (const [page, text] of [[s.page, ' P2-G-FROM-A'], [other, ' P2-G-FROM-B']] as const) {
    // Neither tab's own save may land (a write started as a page closes can, now and then): both rely on their copies.
    await page.evaluate(() => { (window as unknown as { __noteFault: unknown }).__noteFault = { mode: 'quota', count: 1000 } })
    await editor(page).click(); await page.keyboard.press('Control+End'); await page.keyboard.type(text)
  }
  await s.page.close({ runBeforeUnload: true })
  await other.close({ runBeforeUnload: true })
  await sleep(s.reader, 400)
  const copies = await recoveryCopies(s.reader)
  expect(copies).toHaveLength(2)
  expect(new Set(copies.map((copy) => copy.record.writerId)).size).toBe(2)
  const page = await open(s.context)
  const stored = (await storedNotes(s.reader))[0].content
  expect(stored).not.toContain('P2-G-FROM-A')
  expect(stored).not.toContain('P2-G-FROM-B')
  await page.getByRole('button', { name: 'Recovered writing', exact: true }).click()
  await expect(page.getByRole('dialog', { name: 'Recovered writing' }).getByRole('article')).toHaveCount(2)
  await s.context.close()
})

// ---------------------------------------------------------------- I

test('I: a note deleted in one tab is not recreated by another tab\'s save, retry or recovery; the person is told', async ({ browser }) => {
  const s = await session(browser)
  await typeAndSettle(s.page, 'P2-I-NOTE')
  const other = await open(s.context)
  const info = await s.page.evaluate(() => { const p = window.myStates!.describe().panels.find((x) => x.type === 'notes')!; return { panelId: p.panelId, noteId: (p.config as { activeNoteId: string }).activeNoteId } })
  await s.page.evaluate((i) => window.myStates!.dispatch({ kind: 'note.create', panelId: i.panelId }), info)
  await sleep(s.page, 600)
  await s.page.evaluate((i) => window.myStates!.dispatch({ kind: 'note.delete', panelId: i.panelId, noteId: i.noteId }), info)
  await sleep(s.page, 600)
  await editor(other).click(); await other.keyboard.press('Control+End'); await other.keyboard.type(' P2-I-STALE-TAB')
  await expect(other.locator('.board-save-status.is-failed')).toBeVisible({ timeout: 3000 })
  await expect(other.getByText(/This note was deleted/)).toBeVisible()
  await sleep(other, 1500)
  expect((await storedNotes(s.reader)).some((note) => note.id === info.noteId)).toBe(false)
  // The writing is still in the stale tab's editor to copy, and leaving keeps a copy -- never applied.
  expect(await editorText(other)).toContain('P2-I-STALE-TAB')
  await other.close({ runBeforeUnload: true })
  await sleep(s.reader, 400)
  const page = await open(s.context)
  await sleep(page, 800)
  expect((await storedNotes(s.reader)).some((note) => note.id === info.noteId)).toBe(false)
  await page.getByRole('button', { name: 'Recovered writing', exact: true }).click()
  await expect(page.getByRole('dialog', { name: 'Recovered writing' })).toContainText('The note has been deleted')
  await s.context.close()
})

test('I2: a board deleted in one tab gets no note written by another tab', async ({ browser }) => {
  const s = await session(browser)
  await typeAndSettle(s.page, 'P2-I2-NOTE')
  const boardId = await s.page.evaluate(() => window.myStates!.describe().board!.id)
  const other = await open(s.context)
  s.page.once('dialog', (d) => void d.accept('Second'))
  await s.page.getByRole('combobox', { name: 'Open board' }).click()
  await s.page.getByRole('button', { name: 'New board' }).click()
  await expect.poll(() => s.page.evaluate(() => window.myStates!.describe().board?.name)).toBe('Second')
  await s.page.getByRole('combobox', { name: 'Open board' }).click()
  await s.page.getByRole('listbox', { name: 'Boards' }).getByRole('option').filter({ hasNotText: 'Second' }).first().click()
  await expect.poll(() => s.page.evaluate(() => window.myStates!.describe().board?.id)).toBe(boardId)
  s.page.on('dialog', (d) => void d.accept())
  await s.page.getByRole('button', { name: 'Board and panel options' }).click()
  await s.page.getByRole('menuitem', { name: 'Delete board' }).click()
  await expect.poll(async () => (await storedBoards(s.reader)).includes(boardId)).toBe(false)
  await editor(other).click(); await other.keyboard.press('Control+End'); await other.keyboard.type(' P2-I2-STALE')
  await expect(other.locator('.board-save-status.is-failed')).toBeVisible({ timeout: 3000 })
  await sleep(other, 1500)
  expect((await storedNotes(s.reader)).filter((note) => note.boardId === boardId)).toEqual([])
  expect(await storedBoards(s.reader)).not.toContain(boardId)
  await s.context.close()
})

// ---------------------------------------------------------------- J, K

test('J: a failed save retries by itself; after the retries are used up the writing is kept and Retry save works', async ({ browser }) => {
  const s = await session(browser)
  await typeAndSettle(s.page, 'P2-J-BASE')
  // One aborted transaction: retried automatically, no further typing.
  await s.page.evaluate(() => { (window as unknown as { __noteFault: unknown }).__noteFault = { mode: 'abort', count: 1 } })
  await editor(s.page).click(); await s.page.keyboard.press('Control+End'); await s.page.keyboard.type(' P2-J-ONCE')
  await expect(s.page.locator('.board-save-status.is-failed')).toBeVisible({ timeout: 3000 })
  await expect.poll(async () => has(await storedNotes(s.reader), 'P2-J-ONCE'), { timeout: 4000 }).toBe(true)
  await expect.poll(async () => label(s.page)).toContain('Saved')
  // Quota failures, more than the retries: the writing stays, the label says Not saved, then Retry save.
  await s.page.evaluate(() => { (window as unknown as { __noteFault: unknown }).__noteFault = { mode: 'quota', count: 6 } })
  await s.page.keyboard.type(' P2-J-MANY')
  await sleep(s.page, 9000)
  expect(has(await storedNotes(s.reader), 'P2-J-MANY')).toBe(false)
  await expect(s.page.locator('.board-save-status.is-failed')).toBeVisible()
  expect(await editorText(s.page)).toContain('P2-J-MANY')
  await expect(s.page.getByText(/out of space/)).toBeVisible()
  await s.page.evaluate(() => { (window as unknown as { __noteFault: unknown }).__noteFault = { mode: 'quota', count: 0 } })
  await s.page.getByRole('button', { name: 'Retry save' }).click()
  await expect.poll(async () => has(await storedNotes(s.reader), 'P2-J-MANY'), { timeout: 4000 }).toBe(true)
  await expect.poll(async () => label(s.page)).toContain('Saved')
  await s.context.close()
})

test('K: with localStorage full, typing and saving still work; leaving while the save waits is not claimed safe', async ({ browser }) => {
  const s = await session(browser)
  await typeAndSettle(s.page, 'P2-K-BASE')
  // Fill this origin's localStorage.
  await s.reader.evaluate(() => { let n = 4_000_000; let i = 0; while (n >= 1) { try { localStorage.setItem(`filler-${i++}`, 'x'.repeat(n)) } catch { n = Math.floor(n / 2) } } })
  // The save fails once, so the writing is still unsaved when the page is hidden however slow typing is; its retry then saves it.
  await s.page.evaluate(() => { (window as unknown as { __noteFault: unknown }).__noteFault = { mode: 'abort', count: 1 } })
  await editor(s.page).click(); await s.page.keyboard.press('Control+End'); await s.page.keyboard.type(' P2-K-TYPED')
  // Hidden but still here: the copy cannot be written, and the person is warned.
  await s.page.evaluate(() => { Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' }); document.dispatchEvent(new Event('visibilitychange')) })
  await expect(s.page.getByText(/could not be copied for recovery/)).toBeVisible()
  await s.page.evaluate(() => { Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' }) })
  await expect.poll(async () => has(await storedNotes(s.reader), 'P2-K-TYPED'), { timeout: 3000 }).toBe(true)
  expect(await recoveryCopies(s.reader)).toEqual([])
  await s.reader.evaluate(() => { for (const key of Object.keys(localStorage)) if (key.startsWith('filler-')) localStorage.removeItem(key) })
  await s.context.close()
})

// ---------------------------------------------------------------- L

test('L: board switch, export and share still save the latest writing first', async ({ browser }) => {
  const s = await session(browser)
  await typeAndSettle(s.page, 'P2-L-BASE')
  await editor(s.page).click(); await s.page.keyboard.press('Control+End'); await s.page.keyboard.type(' P2-L-BEFORE-SWITCH')
  s.page.once('dialog', (d) => void d.accept('Elsewhere'))
  await s.page.getByRole('combobox', { name: 'Open board' }).click()
  await s.page.getByRole('button', { name: 'New board' }).click()
  await expect.poll(() => s.page.evaluate(() => window.myStates!.describe().board?.name)).toBe('Elsewhere')
  expect(has(await storedNotes(s.reader), 'P2-L-BEFORE-SWITCH')).toBe(true)
  await s.page.getByRole('combobox', { name: 'Open board' }).click()
  await s.page.getByRole('listbox', { name: 'Boards' }).getByRole('option').filter({ hasNotText: 'Elsewhere' }).first().click()
  await editor(s.page).waitFor(); await sleep(s.page, 600)
  await editor(s.page).click(); await s.page.keyboard.press('Control+End'); await s.page.keyboard.type(' P2-L-BEFORE-EXPORT')
  const download = s.page.waitForEvent('download')
  await s.page.getByRole('button', { name: 'Board and panel options' }).click()
  await s.page.getByRole('menuitem', { name: 'Export board' }).click()
  const { readFileSync } = await import('node:fs')
  const { unzipSync, strFromU8 } = await import('fflate')
  const files = unzipSync(new Uint8Array(readFileSync(await (await download).path())))
  const texts = Object.values(files).map((data) => { try { return strFromU8(data) } catch { return '' } }).join('\n')
  expect(texts).toContain('P2-L-BEFORE-EXPORT')
  expect(texts).not.toMatch(/note-recovery|writer-[0-9a-f]{32}|"revision"/)
  await s.context.close()
})

// ---------------------------------------------------------------- P2F

/** A synthetic hidden transition, for a page Playwright keeps visible (the genuine one: writing-hidden-page.spec.ts). */
const hideSynthetically = (page: Page) => page.evaluate(() => {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' })
  document.dispatchEvent(new Event('visibilitychange'))
  delete (document as unknown as { visibilityState?: unknown }).visibilityState
})

test('P2F E: a frozen writer with a failed save waiting for its retry, recovered by another page, then resumed, never writes its older writing again', async ({ browser }) => {
  // In the app the older save cannot outlive the newer writing: hiding the page flushes, which
  // captures the newer writing (C) and replaces the older save (B) in the queue before anything
  // else runs. This checks that whole sequence end to end; the storage-level guard against an
  // older save of a recovered lineage is proven directly in noteRecovery.test.ts (Race E).
  test.skip(browser.browserType().name() !== 'chromium', 'Freezes the page through the Chromium DevTools protocol')
  type Window_ = { __noteFault?: unknown; __noteFaultAt?: number; __notePuts?: string[] }
  const s = await session(browser)
  await typeAndSettle(s.page, 'P2F-E-BASE')
  // B's save fails, and so does the flush of C on hiding: both wait for a retry, and only the copy holds C.
  await s.page.evaluate(() => { (window as unknown as Window_).__noteFault = { mode: 'abort', count: 2 } })
  await editor(s.page).click(); await s.page.keyboard.press('Control+End')
  await s.page.keyboard.type(' P2F-E-B')
  await expect.poll(async () => s.page.evaluate(() => (window as unknown as Window_).__noteFaultAt ?? null)).not.toBeNull()
  await s.page.keyboard.insertText(' P2F-E-C')
  await hideSynthetically(s.page)
  const putsAtFreeze = await s.page.evaluate(() => (window as unknown as Window_).__notePuts!.slice())
  const cdp = await s.context.newCDPSession(s.page)
  await cdp.send('Page.setWebLifecycleState', { state: 'frozen' })
  // The flush on hiding already tried C (and failed); B is no longer what is queued.
  expect(putsAtFreeze.at(-1)).toContain('P2F-E-C')
  expect(has(await storedNotes(s.reader), 'P2F-E-C')).toBe(false)
  expect((await recoveryCopies(s.reader))[0].record.markdown).toContain('P2F-E-C')
  const other = await open(s.context)
  await expect.poll(async () => editorText(other), { timeout: 5000 }).toContain('P2F-E-C')
  await other.close()
  await cdp.send('Page.setWebLifecycleState', { state: 'active' })
  await sleep(s.page, 1500)
  const later = (await s.page.evaluate(() => (window as unknown as Window_).__notePuts!.slice())).slice(putsAtFreeze.length)
  expect(later.filter((content) => content.includes('P2F-E-B') && !content.includes('P2F-E-C'))).toEqual([])
  await expect.poll(async () => has(await storedNotes(s.reader), 'P2F-E-C')).toBe(true)
  await s.context.close()
})

test('P2F H: a hidden capture followed by pagehide with no new edit is one coherent capture; a later edit replaces it rather than adding one', async ({ browser }) => {
  const s = await session(browser)
  await typeAndSettle(s.page, 'P2F-H-BASE')
  await s.page.evaluate(() => { (window as unknown as { __noteFault: unknown }).__noteFault = { mode: 'abort', count: 1000 } })
  await editor(s.page).click(); await s.page.keyboard.press('Control+End')
  await s.page.keyboard.type(' P2F-H-ONE')
  await hideSynthetically(s.page)
  const first = await recoveryCopies(s.reader)
  expect(first).toHaveLength(1)
  expect(first[0].record).toMatchObject({ capturedOn: 'hidden' })
  // More writing, hidden again: the new capture replaces the page's earlier one.
  await s.page.keyboard.type(' P2F-H-TWO')
  await hideSynthetically(s.page)
  const second = await recoveryCopies(s.reader)
  expect(second).toHaveLength(1)
  expect(second[0].key).not.toBe(first[0].key)
  expect(second[0].record.markdown).toContain('P2F-H-TWO')
  // Left with nothing new: the capture stands as taken.
  await s.page.close({ runBeforeUnload: true })
  await sleep(s.reader, 400)
  const after = await recoveryCopies(s.reader)
  expect(after.map((copy) => copy.key)).toEqual([second[0].key])
  const page = await open(s.context)
  await expect.poll(async () => editorText(page), { timeout: 5000 }).toContain('P2F-H-TWO')
  await s.context.close()
})

test('P2F failed restore: kept, said, retrievable now, and put back by Try again against the note as it is then', async ({ browser }) => {
  const s = await session(browser)
  await typeAndSettle(s.page, 'P2F-R-BASE')
  await s.page.evaluate(() => { (window as unknown as { __noteFault: unknown }).__noteFault = { mode: 'abort', count: 1000 } })
  await editor(s.page).click(); await s.page.keyboard.press('Control+End')
  await s.page.keyboard.type(' P2F-R-LATEST')
  await s.page.close({ runBeforeUnload: true })
  await sleep(s.reader, 400)
  // The next start's restore is refused by storage (every note write fails on that page).
  await s.context.addInitScript(() => { if (sessionStorage.getItem('fail-restore') !== 'done') { (window as unknown as { __noteFault: unknown }).__noteFault = { mode: 'quota', count: 1000 } } })
  const page = await open(s.context)
  await expect(page.getByText('Your recent writing was kept, but it could not be put back into its note yet.')).toBeVisible()
  expect(await editorText(page)).not.toContain('P2F-R-LATEST')
  expect(has(await storedNotes(s.reader), 'P2F-R-LATEST')).toBe(false)
  await page.getByRole('button', { name: 'Recovered writing', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Recovered writing' })
  await expect(dialog.getByRole('textbox')).toHaveValue(/P2F-R-LATEST/)
  await expect(dialog.getByText(/could not be put back into its note yet/)).toBeVisible()
  // Storage works again; Try again.
  await page.evaluate(() => sessionStorage.setItem('fail-restore', 'done'))
  await dialog.getByRole('button', { name: 'Try again' }).click()
  await waitForCanvas(page)
  await expect.poll(async () => editorText(page), { timeout: 5000 }).toContain('P2F-R-LATEST')
  await expect.poll(async () => has(await storedNotes(s.reader), 'P2F-R-LATEST')).toBe(true)
  expect(await recoveryCopies(s.reader)).toEqual([])
  await s.context.close()
})

test('P2F deletion: unrestored recovered writing is disclosed before a note is deleted; cancelling keeps both; confirming discards only what was disclosed', async ({ browser }) => {
  const s = await session(browser)
  await typeAndSettle(s.page, 'P2F-X-BASE')
  // A conflict: tab A's unsaved writing, then tab B commits something else.
  const other = await open(s.context)
  await s.page.evaluate(() => { (window as unknown as { __noteFault: unknown }).__noteFault = { mode: 'abort', count: 1000 } })
  await editor(s.page).click(); await s.page.keyboard.press('Control+End'); await s.page.keyboard.type(' P2F-X-UNRESTORED')
  await s.page.close({ runBeforeUnload: true })
  await typeAndSettle(other, ' P2F-X-COMMITTED')
  await other.close()
  await sleep(s.reader, 400)
  const page = await open(s.context)
  await expect(page.getByRole('button', { name: 'Recovered writing', exact: true })).toBeVisible()
  const notes = await panelOfType(page, 'notes')
  const deleteNote = async () => choosePanelMenuItem(await shapeOf(page, notes.panelId), 'Delete note')
  let message = ''
  page.once('dialog', (d) => { message = d.message(); void d.dismiss() })
  await deleteNote()
  await expect.poll(() => message).toContain('recovered writing that has not been restored')
  expect(await recoveryCopies(s.reader)).toHaveLength(1)
  expect((await storedNotes(s.reader)).length).toBe(1)
  // A stale tab captures more writing of this same note while the confirmation is open: it was
  // not disclosed, so it is kept (and, the note being gone, offered as deleted-note writing).
  const [disclosed] = await recoveryCopies(s.reader)
  page.once('dialog', (d) => {
    void s.reader.evaluate(({ prefix, record }) => localStorage.setItem(`${prefix}${record.noteId}:writer-late:capture-late`, JSON.stringify({ ...record, captureId: 'capture-late', writerId: 'writer-late', lineageId: 'late', markdown: 'P2F-X-LATE' })), { prefix: RECOVERY_PREFIX, record: disclosed.record })
      .then(() => d.accept())
  })
  await deleteNote()
  await expect.poll(async () => (await storedNotes(s.reader)).some((n) => n.content.includes('P2F-X-COMMITTED'))).toBe(false)
  // Polled: another page's localStorage changes reach this reading page a moment later in some browsers (Firefox).
  await expect.poll(async () => (await recoveryCopies(s.reader)).map((copy) => copy.record.markdown), { timeout: 5000 }).toEqual(['P2F-X-LATE'])
  await s.context.close()
})

test('P2F D: the Recovered writing dialog discards only the copy it showed; one recovered or replaced in another tab meanwhile is left alone', async ({ browser }) => {
  const s = await session(browser)
  await typeAndSettle(s.page, 'P2F-D-BASE')
  const other = await open(s.context)
  await s.page.evaluate(() => { (window as unknown as { __noteFault: unknown }).__noteFault = { mode: 'abort', count: 1000 } })
  await editor(s.page).click(); await s.page.keyboard.press('Control+End'); await s.page.keyboard.type(' P2F-D-SHOWN')
  await s.page.close({ runBeforeUnload: true })
  await typeAndSettle(other, ' P2F-D-COMMITTED')
  await other.close()
  await sleep(s.reader, 400)
  const page = await open(s.context)
  await page.getByRole('button', { name: 'Recovered writing', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Recovered writing' })
  await expect(dialog.getByRole('textbox')).toHaveValue(/P2F-D-SHOWN/)
  // Meanwhile, in another tab: the shown copy goes, and a newer capture of the note appears.
  const [shown] = await recoveryCopies(s.reader)
  await s.reader.evaluate(({ key, prefix, record }) => {
    localStorage.removeItem(key)
    localStorage.setItem(`${prefix}${record.noteId}:writer-new:capture-new`, JSON.stringify({ ...record, captureId: 'capture-new', writerId: 'writer-new', markdown: 'P2F-D-NEWER-NEVER-SHOWN' }))
  }, { key: shown.key, prefix: RECOVERY_PREFIX, record: shown.record })
  // Copy and Download still give what was shown.
  const download = page.waitForEvent('download')
  await dialog.getByRole('button', { name: 'Download' }).click()
  const path = await (await download).path()
  const { readFileSync } = await import('node:fs')
  expect(new TextDecoder().decode(readFileSync(path!))).toContain('P2F-D-SHOWN')
  page.once('dialog', (d) => void d.accept())
  await dialog.getByRole('button', { name: 'Discard' }).click()
  await expect(dialog.getByText(/nothing was discarded/)).toBeVisible()
  expect((await recoveryCopies(s.reader)).map((copy) => copy.record.markdown)).toEqual(['P2F-D-NEWER-NEVER-SHOWN'])
  await s.context.close()
})
