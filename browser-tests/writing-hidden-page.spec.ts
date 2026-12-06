import { expect, test } from '@playwright/test'
import { RawChromium } from './rawChromium'

/**
 * Persistence P2F, hidden-page recovery (P2F report, J).
 *
 * A Writing page that is hidden -- the person switched to another tab -- may
 * be discarded or crash later without ever receiving `pagehide`. Its writing
 * must already be copied for recovery when it becomes hidden. Playwright keeps
 * its own pages "visible", so this runs a Chromium of its own over the raw
 * DevTools protocol, where activating a second tab genuinely hides the first.
 *
 * The ordinary save is made to fail (an injected transaction abort) so the
 * measured edit is provably not committed when the page is hidden; the page
 * is then crashed outright, so nothing after `visibilitychange` can help.
 */

const PREPARE = `(() => {
  localStorage.setItem('mic:welcome-hidden', '1')
  window.__lifecycle = []
  document.addEventListener('visibilitychange', () => window.__lifecycle.push('visibilitychange:' + document.visibilityState))
  window.addEventListener('pagehide', () => window.__lifecycle.push('pagehide'))
  const put = IDBObjectStore.prototype.put
  IDBObjectStore.prototype.put = function (value, key) {
    if (window.__holdNoteSaves && this.name === 'notes') { const request = put.call(this, value, key); this.transaction.abort(); return request }
    return put.call(this, value, key)
  }
})()`

const EDITOR = '.panel-notes-surface .ProseMirror'
const editorText = `document.querySelector(${JSON.stringify(EDITOR)})?.textContent ?? ''`
const storedNotes = `new Promise((resolve) => { const r = indexedDB.open('my-states'); r.onsuccess = () => { const all = r.result.transaction(['notes']).objectStore('notes').getAll(); all.onsuccess = () => { r.result.close(); resolve(all.result.map((n) => n.content)) } } })`
const copies = `Object.keys(localStorage).filter((key) => key.startsWith('mic:note-recovery:v2:')).map((key) => JSON.parse(localStorage.getItem(key)))`

test('a page hidden by switching tabs has its latest writing copied at once, before any pagehide; the copy survives a crash and is recovered', async ({}, testInfo) => {
  test.skip(testInfo.project.name !== 'chromium', 'Drives a Chromium of its own over the DevTools protocol')
  const base = String(testInfo.project.use.baseURL)
  const browser = await RawChromium.launch(9400 + testInfo.workerIndex)
  try {
    const a = await browser.firstTab()
    await a.send('Page.enable')
    await a.send('Page.addScriptToEvaluateOnNewDocument', { source: PREPARE })
    await a.send('Page.navigate', { url: base })
    await a.waitFor(`document.querySelector(${JSON.stringify(EDITOR)})`)
    await a.click(EDITOR)
    await a.type('HIDDEN-BASE')
    await a.waitFor(`document.querySelector('.board-save-status')?.textContent?.includes('Saved')`)

    // From here no ordinary save can commit; then more writing, and the tab is switched away at once.
    await a.evaluate('window.__holdNoteSaves = true')
    await a.type(' HIDDEN-LATEST')
    const b = await browser.openTab('about:blank')
    await a.waitFor(`document.visibilityState === 'hidden'`, 5000)
    await new Promise((resolve) => setTimeout(resolve, 300))

    const lifecycle = await a.evaluate<string[]>('window.__lifecycle')
    expect(lifecycle).toContain('visibilitychange:hidden')
    expect(lifecycle).not.toContain('pagehide')
    const found = await a.evaluate<Array<{ markdown: string; capturedOn: string }>>(copies)
    expect(found).toHaveLength(1)
    expect(found[0].markdown).toContain('HIDDEN-LATEST')
    expect(found[0].capturedOn).toBe('hidden')
    expect((await a.evaluate<string[]>(storedNotes)).some((content) => content.includes('HIDDEN-LATEST'))).toBe(false)

    // The hidden page dies without another event: a renderer crash.
    void a.send('Page.crash').catch(() => {})
    await new Promise((resolve) => setTimeout(resolve, 500))
    a.close()

    // The next visit puts the writing back.
    await b.send('Page.enable')
    await b.send('Page.addScriptToEvaluateOnNewDocument', { source: PREPARE })
    await b.send('Page.navigate', { url: base })
    await b.waitFor(`(${editorText}).includes('HIDDEN-LATEST')`)
    await b.waitFor(`document.body.textContent.includes('Your recent writing has been recovered.')`)
    await b.waitFor(`(${copies}).length === 0`)
    expect((await b.evaluate<string[]>(storedNotes)).some((content) => content.includes('HIDDEN-LATEST'))).toBe(true)
    b.close()
  } finally {
    browser.close()
  }
})
