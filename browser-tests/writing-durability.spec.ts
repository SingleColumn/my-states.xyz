import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test'
import { boardPicker, choosePanelMenuItem, panelOfType, shapeOf, waitForCanvas } from './helpers'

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

test('I3: writing refused for good because its note was deleted elsewhere is kept as a recovery copy when the person opens another board, though the page never goes away', async ({ browser }) => {
  const s = await session(browser)
  await typeAndSettle(s.page, 'P2-I3-NOTE')
  const other = await open(s.context)
  const info = await s.page.evaluate(() => { const p = window.myStates!.describe().panels.find((x) => x.type === 'notes')!; return { panelId: p.panelId, noteId: (p.config as { activeNoteId: string }).activeNoteId } })
  await s.page.evaluate((i) => window.myStates!.dispatch({ kind: 'note.create', panelId: i.panelId }), info)
  await sleep(s.page, 600)
  await s.page.evaluate((i) => window.myStates!.dispatch({ kind: 'note.delete', panelId: i.panelId, noteId: i.noteId }), info)
  await sleep(s.page, 600)
  await editor(other).click(); await other.keyboard.press('Control+End'); await other.keyboard.type(' P2-I3-STALE-TAB')
  await expect(other.locator('.board-save-status.is-failed')).toBeVisible({ timeout: 3000 })
  await expect(other.getByText(/This note was deleted/)).toBeVisible()
  // Opening another board in this tab, which stays visible: the refused writing is about to be cleared from the page.
  other.once('dialog', (dialog) => void dialog.accept('Another board'))
  await boardPicker(other).click()
  await other.getByRole('button', { name: 'New board' }).click()
  // The writing is now in a recovery copy, though this page is still here and nothing was written over the deleted note.
  await expect.poll(() => other.evaluate((prefix) => Object.keys(localStorage).filter((key) => key.startsWith(prefix)).map((key) => localStorage.getItem(key)).join('\n'), RECOVERY_PREFIX)).toContain('P2-I3-STALE-TAB')
  expect((await storedNotes(s.reader)).some((note) => note.id === info.noteId)).toBe(false)
  // A page's own copy is its own writing and is not offered back to it; the next page to open offers it, as writing of a deleted note.
  await other.close({ runBeforeUnload: true })
  await sleep(s.reader, 400)
  // The page opens on the board the person last used, the new one, which has no note open to wait for.
  const page = await s.context.newPage()
  await page.goto('/')
  await waitForCanvas(page)
  await sleep(page, 1200)
  await page.getByRole('button', { name: 'Recovered writing', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Recovered writing' })
  await expect(dialog).toContainText('The note has been deleted')
  await expect(dialog).toContainText('P2-I3-STALE-TAB')
  expect((await storedNotes(s.reader)).some((note) => note.id === info.noteId)).toBe(false)
  await s.context.close()
})

// Writing refused for good (its note was deleted in another tab) is still only in the editor. Replacing it on the page -- by
// opening another note, or starting a new one -- must keep it as a recovery copy first, as opening another board does (I3).
for (const [name, replaceWith] of [['opening another note', 'select'], ['starting a new note', 'create']] as const) {
  test(`I4: writing refused for good is kept as a recovery copy when the person is ${name}, though the page never goes away`, async ({ browser }) => {
    const s = await session(browser)
    await typeAndSettle(s.page, 'P2-I4-FIRST')
    const info = await s.page.evaluate(() => { const p = window.myStates!.describe().panels.find((x) => x.type === 'notes')!; return { panelId: p.panelId, firstId: (p.config as { activeNoteId: string }).activeNoteId } })
    await s.page.evaluate((i) => window.myStates!.dispatch({ kind: 'note.create', panelId: i.panelId }), info)
    await sleep(s.page, 600)
    const secondId = await s.page.evaluate((i) => (window.myStates!.describe().panels.find((x) => x.panelId === i.panelId)!.config as { activeNoteId: string }).activeNoteId, info)
    // The second tab opens on the second note, knowing both.
    const other = await open(s.context)
    await s.page.evaluate((i) => window.myStates!.dispatch({ kind: 'note.delete', panelId: i.panelId, noteId: i.secondId }), { ...info, secondId })
    await sleep(s.page, 600)
    await editor(other).click(); await other.keyboard.press('Control+End'); await other.keyboard.type(' P2-I4-STALE-TAB')
    await expect(other.locator('.board-save-status.is-failed')).toBeVisible({ timeout: 3000 })
    await expect(other.getByText(/This note was deleted/)).toBeVisible()
    await other.evaluate(({ panelId, firstId, replaceWith }) => window.myStates!.dispatch(replaceWith === 'select' ? { kind: 'note.select', panelId, noteId: firstId } : { kind: 'note.create', panelId }), { ...info, replaceWith })
    await expect.poll(() => other.evaluate((prefix) => Object.keys(localStorage).filter((key) => key.startsWith(prefix)).map((key) => localStorage.getItem(key)).join('\n'), RECOVERY_PREFIX)).toContain('P2-I4-STALE-TAB')
    expect((await storedNotes(s.reader)).some((note) => note.id === secondId)).toBe(false)
    await other.close({ runBeforeUnload: true })
    await sleep(s.reader, 400)
    const page = await open(s.context)
    await sleep(page, 800)
    await page.getByRole('button', { name: 'Recovered writing', exact: true }).click()
    const dialog = page.getByRole('dialog', { name: 'Recovered writing' })
    await expect(dialog).toContainText('The note has been deleted')
    await expect(dialog).toContainText('P2-I4-STALE-TAB')
    await s.context.close()
  })
}

// When the copy cannot be made (the browser's storage is full or refuses it), the change is refused and the writing stays in the
// editor: unlike leaving the page, a change of note or board can be stopped. Once storage works again the same change goes through.
for (const [name, replaceWith] of [['opening another note', 'select'], ['starting a new note', 'create'], ['opening another board', 'board']] as const) {
  test(`I5: ${name} is refused, and the writing kept in the editor, when its recovery copy cannot be stored; then it goes through`, async ({ browser }) => {
    const s = await session(browser)
    await typeAndSettle(s.page, 'P2-I5-FIRST')
    const info = await s.page.evaluate(() => { const p = window.myStates!.describe().panels.find((x) => x.type === 'notes')!; return { panelId: p.panelId, firstId: (p.config as { activeNoteId: string }).activeNoteId } })
    await s.page.evaluate((i) => window.myStates!.dispatch({ kind: 'note.create', panelId: i.panelId }), info)
    await sleep(s.page, 600)
    const secondId = await s.page.evaluate((i) => (window.myStates!.describe().panels.find((x) => x.panelId === i.panelId)!.config as { activeNoteId: string }).activeNoteId, info)
    const other = await open(s.context)
    await s.page.evaluate((i) => window.myStates!.dispatch({ kind: 'note.delete', panelId: i.panelId, noteId: i.secondId }), { ...info, secondId })
    await sleep(s.page, 600)
    await editor(other).click(); await other.keyboard.press('Control+End'); await other.keyboard.type(' P2-I5-STALE-TAB')
    await expect(other.locator('.board-save-status.is-failed')).toBeVisible({ timeout: 3000 })
    // Storage refuses the recovery copy.
    await other.evaluate((prefix) => {
      const real = Storage.prototype.setItem
      ;(window as unknown as { __realSetItem: typeof real }).__realSetItem = real
      Storage.prototype.setItem = function (key: string, value: string) { if (key.startsWith(prefix)) throw new DOMException('full', 'QuotaExceededError'); return real.call(this, key, value) }
    }, RECOVERY_PREFIX)
    const change = async () => {
      if (replaceWith === 'board') {
        other.once('dialog', (dialog) => void dialog.accept('Another board'))
        await boardPicker(other).click()
        await other.getByRole('button', { name: 'New board' }).click()
      } else {
        await other.evaluate(({ panelId, firstId, replaceWith }) => window.myStates!.dispatch(replaceWith === 'select' ? { kind: 'note.select', panelId, noteId: firstId } : { kind: 'note.create', panelId }).catch(() => {}), { ...info, replaceWith })
      }
    }
    await change()
    await expect(other.getByText(/could not be kept for recovery/).first()).toBeVisible({ timeout: 5000 })
    // Nothing changed: the writing is still in the editor, and no copy exists.
    expect(await editorText(other)).toContain('P2-I5-STALE-TAB')
    expect(await other.evaluate((prefix) => Object.keys(localStorage).filter((key) => key.startsWith(prefix)).length, RECOVERY_PREFIX)).toBe(0)
    // Storage works again: the same change keeps the writing and goes through.
    await other.evaluate(() => { Storage.prototype.setItem = (window as unknown as { __realSetItem: Storage['setItem'] }).__realSetItem })
    await change()
    await expect.poll(() => other.evaluate((prefix) => Object.keys(localStorage).filter((key) => key.startsWith(prefix)).map((key) => localStorage.getItem(key)).join('\n'), RECOVERY_PREFIX)).toContain('P2-I5-STALE-TAB')
    await s.context.close()
  })
}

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
  // The label is recorded in the page from before the fault (R2A): in WebKit typing takes about 2.5 s,
  // so the failed write and its successful retry 0.5 s later can both happen while the test is still
  // typing, and a check that starts afterwards would see only the true later state.
  await s.page.evaluate(() => {
    const w = window as unknown as { __labels: Array<[number, string]> }
    w.__labels = []
    new MutationObserver(() => {
      const status = document.querySelector('.board-save-status')
      const text = status ? `${status.classList.contains('is-failed') ? 'failed' : 'ok'}|${status.textContent}` : ''
      if (w.__labels.at(-1)?.[1] !== text) w.__labels.push([performance.now(), text])
    }).observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['class'] })
  })
  await s.page.evaluate(() => { (window as unknown as { __noteFault: unknown }).__noteFault = { mode: 'abort', count: 1 } })
  await editor(s.page).click(); await s.page.keyboard.press('Control+End'); await s.page.keyboard.type(' P2-J-ONCE')
  // The first label after the failed write says Not saved: never Saved, never still Saving.
  await expect.poll(() => s.page.evaluate(() => {
    const w = window as unknown as { __labels: Array<[number, string]>; __noteFaultAt?: number }
    return w.__noteFaultAt === undefined ? null : w.__labels.find(([at]) => at >= w.__noteFaultAt!)?.[1] ?? null
  }), { timeout: 3000 }).toMatch(/^failed\|Not saved/)
  await expect.poll(async () => has(await storedNotes(s.reader), 'P2-J-ONCE'), { timeout: 4000 }).toBe(true)
  await expect.poll(async () => label(s.page)).toContain('Saved')
  // Quota failures, more than the retries: the writing stays, the label says Not saved, then Retry save.
  // Every write fails until Retry save, and the writing is one edit (one input event): how many
  // captures typing makes, and so how many retry rounds, then does not depend on the browser's
  // typing speed (R2A: in WebKit, slow typing used up a fixed number of faults and a later write landed).
  await s.page.evaluate(() => { (window as unknown as { __noteFault: unknown }).__noteFault = { mode: 'quota', count: 1000 } })
  const putsBefore = await s.page.evaluate(() => (window as unknown as { __notePuts?: string[] }).__notePuts?.length ?? 0)
  await s.page.keyboard.insertText(' P2-J-MANY')
  // 250 ms to the capture, then retries after 0.5, 1, 2 and 4 s: about 7.75 s, plus transaction time.
  await sleep(s.page, 9500)
  expect(has(await storedNotes(s.reader), 'P2-J-MANY')).toBe(false)
  // The capture and exactly four automatic retries; then it waits for Retry save.
  expect(await s.page.evaluate(() => (window as unknown as { __notePuts?: string[] }).__notePuts?.length ?? 0) - putsBefore).toBe(5)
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
  // Saves fail until the warning has shown, so the writing is still unsaved when the page is hidden however
  // slow automated typing is (WebKit); then saving works again, and the next edit saves everything.
  await s.page.evaluate(() => { (window as unknown as { __noteFault: unknown }).__noteFault = { mode: 'abort', count: 1000 } })
  await editor(s.page).click(); await s.page.keyboard.press('Control+End'); await s.page.keyboard.type(' P2-K-TYPED')
  // Hidden but still here: the copy cannot be written, and the person is warned.
  await s.page.evaluate(() => { Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' }); document.dispatchEvent(new Event('visibilitychange')) })
  await expect(s.page.getByText(/could not be copied for recovery/)).toBeVisible()
  await s.page.evaluate(() => { Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' }) })
  await s.page.evaluate(() => { (window as unknown as { __noteFault: unknown }).__noteFault = { mode: 'abort', count: 0 } })
  await editor(s.page).click(); await s.page.keyboard.press('Control+End'); await s.page.keyboard.insertText('.')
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

// ---------------------------------------------------------------- P3A

test('P3A quota: a newer capture that does not fit is refused, the earlier capture is left exactly as it was, the person is warned, and saving carries on', async ({ browser }) => {
  const s = await session(browser)
  await typeAndSettle(s.page, 'P3A-Q-BASE')
  await s.page.evaluate(() => { (window as unknown as { __noteFault: unknown }).__noteFault = { mode: 'abort', count: 1000 } })
  await editor(s.page).click(); await s.page.keyboard.press('Control+End')
  await s.page.keyboard.type(' P3A-Q-ONE')
  await hideSynthetically(s.page)
  const [earlier] = await recoveryCopies(s.reader)
  expect(earlier.record.markdown).toContain('P3A-Q-ONE')
  const earlierRaw = await s.reader.evaluate((key) => localStorage.getItem(key), earlier.key)
  // Fill the origin's localStorage, leaving less room than one more capture needs.
  await s.reader.evaluate(() => { let n = 4_000_000; let i = 0; while (n >= 1) { try { localStorage.setItem(`filler-${i++}`, 'x'.repeat(n)) } catch { n = Math.floor(n / 2) } } })
  await s.page.keyboard.type(' P3A-Q-TWO')
  await hideSynthetically(s.page)
  await expect(s.page.getByText(/could not be copied for recovery/)).toBeVisible()
  const after = await recoveryCopies(s.reader)
  expect(after.map((copy) => copy.key)).toEqual([earlier.key])
  expect(await s.reader.evaluate((key) => localStorage.getItem(key), earlier.key)).toBe(earlierRaw)
  // Normal saving is unaffected: once storage accepts writes, the latest writing commits and the earlier capture goes.
  await s.page.evaluate(() => { (window as unknown as { __noteFault: unknown }).__noteFault = { mode: 'abort', count: 0 } })
  // The next edit starts saving again (the automatic retries were used up while storage refused).
  await editor(s.page).click(); await s.page.keyboard.press('Control+End'); await s.page.keyboard.type(' P3A-Q-THREE')
  await expect.poll(async () => has(await storedNotes(s.reader), 'P3A-Q-THREE'), { timeout: 10000 }).toBe(true)
  expect(has(await storedNotes(s.reader), 'P3A-Q-TWO')).toBe(true)
  await expect.poll(async () => (await recoveryCopies(s.reader)).length, { timeout: 5000 }).toBe(0)
  await s.reader.evaluate(() => { for (const key of Object.keys(localStorage)) if (key.startsWith('filler-')) localStorage.removeItem(key) })
  await s.context.close()
})

/** The Images panel's stored x, read from the committed board document without running the app. */
const storedPanelX = (reader: Page, panelId: string) => reader.evaluate((panelId) => new Promise<number | null>((resolve) => {
  const request = indexedDB.open('my-states')
  request.onsuccess = () => {
    const all = request.result.transaction(['boards']).objectStore('boards').getAll()
    all.onsuccess = () => {
      request.result.close()
      for (const board of all.result as Array<{ document?: { store?: Record<string, { typeName?: string; x?: number; props?: { panelId?: string } }> } }>) {
        for (const record of Object.values(board.document?.store ?? {})) if (record.typeName === 'shape' && record.props?.panelId === panelId) return resolve(record.x ?? null)
      }
      resolve(null)
    }
  }
}), panelId)

/** A page whose first restore attempt is refused by storage: the copy is kept as restore-failed. */
async function failedRestoreSession(browser: Browser, tag: string) {
  const s = await session(browser)
  await typeAndSettle(s.page, `${tag}-BASE`)
  await s.page.evaluate(() => { (window as unknown as { __noteFault: unknown }).__noteFault = { mode: 'abort', count: 1000 } })
  await editor(s.page).click(); await s.page.keyboard.press('Control+End')
  await s.page.keyboard.type(` ${tag}-RECOVERED`)
  await s.page.close({ runBeforeUnload: true })
  await sleep(s.reader, 400)
  // Storage refuses note writes on a page while sessionStorage says so (set before the first load).
  await s.context.addInitScript(() => { if (sessionStorage.getItem('refuse-notes') !== 'off') (window as unknown as { __noteFault: unknown }).__noteFault = { mode: 'quota', count: 1000 } })
  const page = await open(s.context)
  await expect(page.getByText('Your recent writing was kept, but it could not be put back into its note yet.')).toBeVisible()
  await page.evaluate(() => { (window as unknown as { __marker: number }).__marker = 1 })
  return { s, page }
}
const reloaded = async (page: Page) => (await page.evaluate(() => (window as unknown as { __marker?: number }).__marker ?? null)) === null
const openRecoveredWriting = async (page: Page) => {
  await page.getByRole('button', { name: 'Recovered writing', exact: true }).click()
  return page.getByRole('dialog', { name: 'Recovered writing' })
}

test('P3A Try again: current writing and a pending Canvas change are committed before the reload; the restore is then decided against the note as it is', async ({ browser }) => {
  const { s, page } = await failedRestoreSession(browser, 'P3A-R1')
  // Storage works again; the person writes something new and moves a panel, then Try again at once.
  await page.evaluate(() => { sessionStorage.setItem('refuse-notes', 'off'); (window as unknown as { __noteFault: unknown }).__noteFault = { mode: 'quota', count: 0 } })
  await editor(page).click(); await page.keyboard.press('Control+End'); await page.keyboard.type(' P3A-R1-NOW')
  const images = await panelOfType(page, 'slideshow')
  await page.evaluate((id) => window.myStates!.dispatch({ kind: 'panel.move', panelId: id, x: 777, y: 120 }), images.panelId)
  const dialog = await openRecoveredWriting(page)
  // R2A: wait for the reload itself; the old page's canvas can still answer first (production build).
  const navigation = page.waitForEvent('load')
  await dialog.getByRole('button', { name: 'Try again' }).click()
  await navigation
  await waitForCanvas(page)
  expect(await reloaded(page)).toBe(true)
  // Saved before the reload: the writing, and the panel where it was put.
  expect(has(await storedNotes(s.reader), 'P3A-R1-NOW')).toBe(true)
  expect(await storedPanelX(s.reader, images.panelId)).toBe(777)
  // The note changed since the copy was made (by this person, just now): the copy is kept, not applied.
  expect(await editorText(page)).toContain('P3A-R1-NOW')
  expect((await recoveryCopies(s.reader)).map((copy) => copy.record.markdown.includes('P3A-R1-RECOVERED'))).toEqual([true])
  await s.context.close()
})

test('P3A Try again: when the current writing cannot be saved, the page is not reloaded and nothing is lost', async ({ browser }) => {
  const { s, page } = await failedRestoreSession(browser, 'P3A-R2')
  // Note writes still refused: new writing cannot be saved.
  await editor(page).click(); await page.keyboard.press('Control+End'); await page.keyboard.type(' P3A-R2-UNSAVED')
  const dialog = await openRecoveredWriting(page)
  await dialog.getByRole('button', { name: 'Try again' }).click()
  await expect(dialog.getByText(/could not be saved first, so the page was not reloaded/)).toBeVisible({ timeout: 15000 })
  expect(await reloaded(page)).toBe(false)
  await expect(dialog.getByRole('button', { name: 'Try again' })).toBeEnabled()
  expect(await editorText(page)).toContain('P3A-R2-UNSAVED')
  expect((await recoveryCopies(s.reader)).some((copy) => copy.record.markdown.includes('P3A-R2-RECOVERED'))).toBe(true)
  await s.context.close()
})

test('R1 D: Try again with a Canvas change refused for good (the board was saved by a newer version): the page is not reloaded', async ({ browser }) => {
  const { s, page } = await failedRestoreSession(browser, 'R1-D')
  // Note writes work again; the board record is then left as a newer version would leave it.
  await page.evaluate(() => { sessionStorage.setItem('refuse-notes', 'off'); (window as unknown as { __noteFault: unknown }).__noteFault = { mode: 'quota', count: 0 } })
  await page.evaluate(() => new Promise<void>((resolve) => {
    const id = window.myStates!.describe().board!.id
    const request = indexedDB.open('my-states')
    request.onsuccess = () => {
      const tx = request.result.transaction('boards', 'readwrite')
      const get = tx.objectStore('boards').get(id)
      get.onsuccess = () => { tx.objectStore('boards').put({ ...get.result, schemaVersion: (get.result.schemaVersion ?? 0) + 1 }) }
      tx.oncomplete = () => { request.result.close(); resolve() }
    }
  }))
  const images = await panelOfType(page, 'slideshow')
  await page.evaluate((id) => { void window.myStates!.dispatch({ kind: 'panel.move', panelId: id, x: 565, y: 66 }) }, images.panelId)
  await expect(page.locator('.board-save-status.is-failed')).toBeVisible({ timeout: 5000 })
  const dialog = await openRecoveredWriting(page)
  await dialog.getByRole('button', { name: 'Try again' }).click()
  await expect(dialog.getByText(/could not be saved first, so the page was not reloaded/)).toBeVisible({ timeout: 15000 })
  expect(await reloaded(page)).toBe(false)
  expect((await page.evaluate((id) => window.myStates!.describe().panels.find((p) => p.panelId === id)!.x, images.panelId))).toBe(565)
  await s.context.close()
})

test('P3A Try again: an edit made while the preparation is saving is saved too before the reload', async ({ browser }) => {
  const { s, page } = await failedRestoreSession(browser, 'P3A-R3')
  await page.evaluate(() => {
    sessionStorage.setItem('refuse-notes', 'off')
    const w = window as unknown as { __noteFault: unknown; __holdNotes: boolean }
    w.__noteFault = { mode: 'quota', count: 0 }
    // While __holdNotes is set, a note write keeps its transaction open (reads chained one after another)
    // until the test releases it: the preparation is then provably still saving when the edit is made.
    w.__holdNotes = true
    const put = IDBObjectStore.prototype.put
    IDBObjectStore.prototype.put = function (value: unknown, key?: IDBValidKey) {
      const request = put.call(this, value, key)
      if (this.name === 'notes' && w.__holdNotes) {
        const store = this
        const giveUp = performance.now() + 20000
        const next = () => { if (w.__holdNotes && performance.now() < giveUp) store.get('hold').onsuccess = next }
        next()
      }
      return request
    }
  })
  const notes = await panelOfType(page, 'notes')
  const dialog = await openRecoveredWriting(page)
  // What the save label said at the moment the page was left: the reload must come only once everything is saved.
  await page.evaluate(() => window.addEventListener('pagehide', () => sessionStorage.setItem('status-at-reload', document.querySelector('.board-save-status')?.textContent ?? '')))
  await page.evaluate((id) => { void window.myStates!.dispatch({ kind: 'note.setContent', panelId: id, content: 'P3A-R3-BASE P3A-R3-FIRST' }) }, notes.panelId)
  await dialog.getByRole('button', { name: 'Try again' }).click()
  await expect(dialog.getByRole('button', { name: 'Saving your work…' })).toBeVisible()
  // While the preparation's write is held: more writing in the note (the dialog covers the editor, so
  // through the command surface), and in the same moment the held write is released. The new writing
  // is still waiting for its 250 ms save when the flush finishes: only the re-check before reloading
  // can catch it.
  await page.evaluate((id) => {
    void window.myStates!.dispatch({ kind: 'note.setContent', panelId: id, content: 'P3A-R3-BASE P3A-R3-FIRST P3A-R3-DURING' })
    ;(window as unknown as { __holdNotes: boolean }).__holdNotes = false
  }, notes.panelId)
  await expect.poll(async () => reloaded(page).catch(() => false), { timeout: 20000 }).toBe(true)
  await waitForCanvas(page)
  // Committed before the reload, by the preparation: the label said Saved as the page was left.
  expect(await page.evaluate(() => sessionStorage.getItem('status-at-reload'))).toContain('Saved')
  expect(has(await storedNotes(s.reader), 'P3A-R3-DURING')).toBe(true)
  await s.context.close()
})

test('P3A Try again: when the restore is refused again, the copy stays retrievable', async ({ browser }) => {
  const { s, page } = await failedRestoreSession(browser, 'P3A-R4')
  // Nothing unsaved now; storage still refuses note writes on the next load too.
  const dialog = await openRecoveredWriting(page)
  // R2A: wait for the reload itself; the old page's canvas can still answer first (production build).
  const navigation = page.waitForEvent('load')
  await dialog.getByRole('button', { name: 'Try again' }).click()
  await navigation
  await waitForCanvas(page)
  expect(await reloaded(page)).toBe(true)
  await expect(page.getByText('Your recent writing was kept, but it could not be put back into its note yet.')).toBeVisible()
  expect((await recoveryCopies(s.reader)).some((copy) => copy.record.markdown.includes('P3A-R4-RECOVERED'))).toBe(true)
  await s.context.close()
})

// ---------------------------------------------------------------- R2A: agent deletion

/** A conflict copy of the open note: tab A's unsaved writing, then tab B commits something else. */
async function conflictCopy(s: Session, tag: string): Promise<Page> {
  await typeAndSettle(s.page, `${tag}-BASE`)
  const other = await open(s.context)
  await s.page.evaluate(() => { (window as unknown as { __noteFault: unknown }).__noteFault = { mode: 'abort', count: 1000 } })
  await editor(s.page).click(); await s.page.keyboard.press('Control+End'); await s.page.keyboard.type(` ${tag}-UNRESTORED`)
  await s.page.close({ runBeforeUnload: true })
  await typeAndSettle(other, ` ${tag}-COMMITTED`)
  await other.close()
  await sleep(s.reader, 400)
  const page = await open(s.context)
  await expect(page.getByRole('button', { name: 'Recovered writing', exact: true })).toBeVisible()
  return page
}
const activeNote = (page: Page) => page.evaluate(() => { const p = window.myStates!.describe().panels.find((x) => x.type === 'notes')!; return { panelId: p.panelId, noteId: (p.config as { activeNoteId: string }).activeNoteId } })

test('R2A agent: note.delete keeps unrestored recovered writing, offered at once as writing of a deleted note', async ({ browser }) => {
  const s = await session(browser)
  const page = await conflictCopy(s, 'R2A-AG')
  const info = await activeNote(page)
  await page.evaluate((i) => window.myStates!.dispatch({ kind: 'note.create', panelId: i.panelId }), info)
  await sleep(page, 600)
  await page.evaluate((i) => window.myStates!.dispatch({ kind: 'note.delete', panelId: i.panelId, noteId: i.noteId }), info)
  await expect.poll(async () => (await storedNotes(s.reader)).some((note) => note.id === info.noteId)).toBe(false)
  // The copy is kept, not recreated into a note, and retrievable without a reload.
  expect((await recoveryCopies(s.reader)).map((copy) => copy.record.markdown)).toEqual([expect.stringContaining('R2A-AG-UNRESTORED')])
  await page.getByRole('button', { name: 'Recovered writing', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Recovered writing' })
  await expect(dialog).toContainText('The note has been deleted')
  await expect(dialog.getByRole('textbox')).toHaveValue(/R2A-AG-UNRESTORED/)
  await page.keyboard.press('Escape')
  // Still kept after a reload, and still not a note.
  await page.reload(); await waitForCanvas(page); await sleep(page, 800)
  expect((await storedNotes(s.reader)).some((note) => note.id === info.noteId)).toBe(false)
  expect(await recoveryCopies(s.reader)).toHaveLength(1)
  await s.context.close()
})

test('R2A agent: note.delete with discardRecoveredWriting discards exactly that note\'s recovered writing', async ({ browser }) => {
  const s = await session(browser)
  const page = await conflictCopy(s, 'R2A-AGX')
  const info = await activeNote(page)
  // A copy of a different note must not be touched.
  const [copy] = await recoveryCopies(s.reader)
  await s.reader.evaluate(({ prefix, record }) => localStorage.setItem(`${prefix}note-elsewhere:writer-x:capture-x`, JSON.stringify({ ...record, noteId: 'note-elsewhere', captureId: 'capture-x', writerId: 'writer-x', markdown: 'R2A-AGX-OTHER-NOTE' })), { prefix: RECOVERY_PREFIX, record: copy.record })
  await page.evaluate((i) => window.myStates!.dispatch({ kind: 'note.create', panelId: i.panelId }), info)
  await sleep(page, 600)
  await page.evaluate((i) => window.myStates!.dispatch({ kind: 'note.delete', panelId: i.panelId, noteId: i.noteId, discardRecoveredWriting: true }), info)
  await expect.poll(async () => (await storedNotes(s.reader)).some((note) => note.id === info.noteId)).toBe(false)
  await expect.poll(async () => (await recoveryCopies(s.reader)).map((c) => c.record.markdown)).toEqual(['R2A-AGX-OTHER-NOTE'])
  await s.context.close()
})

test('R2A agent: a refused note.delete reports the refusal and changes nothing', async ({ browser }) => {
  const s = await session(browser)
  await typeAndSettle(s.page, 'R2A-AGR-NOTE')
  const info = await activeNote(s.page)
  const refused = await s.page.evaluate((i) => window.myStates!.dispatch({ kind: 'note.delete', panelId: 'no-such-panel', noteId: i.noteId }).then(() => 'resolved', (e: Error) => e.message), info)
  expect(refused).toContain('No panel has the id')
  expect((await storedNotes(s.reader)).some((note) => note.id === info.noteId)).toBe(true)
  await s.context.close()
})
