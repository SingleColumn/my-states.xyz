// R2A diagnostic (Part B): mixed-version Writing recovery with actual production builds.
// One disposable persistent Chromium profile per scenario; the same origin is served in turn by a
// production build of origin/main (7f32491) and of the candidate, so both builds share browser storage.
// Synthetic content only. Usage (from the candidate worktree):
//   MAIN_CWD=<main worktree> MAIN_DIST=<main dist> CAND_DIST=<candidate dist> node docs/diagnostics/r2a/mixed-version-writing.mjs [scenario...]
// The only test instrument is a write fault in candidate pages (the same hook as writing-durability.spec.ts),
// used to keep the candidate's newer writing B unsaved so that it is held only by its recovery capture.
import { chromium } from '@playwright/test'
import { spawn, execSync } from 'node:child_process'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const PORT = 5211
const BASE = `http://127.0.0.1:${PORT}`
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const log = (label, value) => console.log(`### ${label} ${JSON.stringify(value)}`)

async function serve(cwd, outDir) {
  const child = spawn('npx', ['vite', 'preview', '--port', String(PORT), '--strictPort', '--host', '127.0.0.1', '--outDir', outDir], { cwd, shell: true, stdio: 'ignore' })
  for (let i = 0; i < 120; i++) { try { if ((await fetch(BASE)).ok) return child } catch {} await sleep(500) }
  throw new Error('server did not start')
}
function stop(child) { try { execSync(`taskkill /PID ${child.pid} /T /F`, { stdio: 'ignore' }) } catch {} }
const main = () => serve(process.env.MAIN_CWD, process.env.MAIN_DIST)
const candidate = () => serve(process.cwd(), process.env.CAND_DIST)

const FAULT_HOOK = () => {
  const original = IDBObjectStore.prototype.put
  IDBObjectStore.prototype.put = function (value, key) {
    const fault = window.__noteFault
    if (fault && fault.count > 0 && this.name === 'notes') {
      fault.count--
      const request = original.call(this, value, key)
      this.transaction.abort()
      return request
    }
    return original.call(this, value, key)
  }
}

async function open(context, { faultable = false } = {}) {
  const page = await context.newPage()
  if (faultable) await page.addInitScript(FAULT_HOOK)
  await page.goto(BASE)
  await page.waitForFunction(() => window.myStates?.describe?.().panels?.length > 0, null, { timeout: 30000 })
  await sleep(1500)
  return page
}
const notesPanel = (page) => page.evaluate(() => window.myStates.describe().panels.find((p) => p.type === 'notes').panelId)
const setContent = async (page, content) => page.evaluate(([id, c]) => window.myStates.dispatch({ kind: 'note.setContent', panelId: id, content: c }), [await notesPanel(page), content])

const stored = (page) => page.evaluate(async () => {
  const db = await new Promise((resolve) => { const o = indexedDB.open('my-states'); o.onsuccess = () => resolve(o.result) })
  const all = (store) => new Promise((resolve) => { const r = db.transaction(store).objectStore(store).getAll(); r.onsuccess = () => resolve(r.result) })
  const notes = await all('notes'); const boards = await all('boards')
  db.close()
  const copies = Object.keys(localStorage).filter((k) => k.startsWith('mic:note-recovery')).sort().map((k) => {
    const v = localStorage.getItem(k)
    if (k.startsWith('mic:note-recovery-state')) return { key: k.split(':').slice(0, 3).join(':'), state: JSON.parse(v).reason }
    const r = JSON.parse(v)
    return { key: k.split(':').slice(0, 3).join(':'), markdown: r.markdown, baseRevision: r.baseRevision?.slice(0, 14), pending: r.pendingRevisions?.length }
  })
  return {
    boards: boards.length,
    notes: notes.map((n) => ({ content: n.content, revision: n.revision ? n.revision.slice(0, 14) : null, recoveredFrom: Boolean(n.recoveredFrom) })),
    copies,
    recoveryNotice: (document.body.innerText.match(/[^\n]*(could not be put back|Recovered writing)[^\n]*/i) || [null])[0],
  }
})
async function waitStored(page, content) {
  for (let i = 0; i < 40; i++) { if ((await stored(page)).notes.some((n) => n.content.trim() === content)) return true; await sleep(250) }
  return false
}

/** Candidate writes A (committed), then B which only its recovery capture holds. */
async function candidateCapturesB(context, a, b) {
  const page = await open(context, { faultable: true })
  await setContent(page, a)
  log('A-committed', await waitStored(page, a))
  log('after-A', await stored(page))
  await page.evaluate(() => { window.__noteFault = { mode: 'abort', count: 1000 } })
  await setContent(page, b)
  await sleep(1200)
  await page.close({ runBeforeUnload: true })
  await sleep(300)
}

async function scenario(name, run) {
  const profile = mkdtempSync(join(tmpdir(), `r2a-${name}-`))
  const context = await chromium.launchPersistentContext(profile, { headless: true, viewport: { width: 1440, height: 900 } })
  await context.addInitScript(() => { localStorage.setItem('mic:welcome-hidden', '1'); localStorage.setItem('mic:spotify-preview-notice-hidden', '1') })
  await context.route(/https:\/\/[^/]*spotify\.com\//, (route) => route.abort())
  console.log(`\n===== Scenario ${name} =====`)
  let server = null
  const swap = async (next) => { if (server) { stop(server); await sleep(800) } server = await next() }
  try { await run({ context, swap }) } catch (e) { log('ERROR', String(e).slice(0, 300)) }
  if (server) stop(server)
  await context.close()
  await sleep(800)
}

const scenarios = {
  // A: an existing production note (no revision), upgrade, edit, then recover valid unsaved writing.
  A: ({ context, swap }) => (async () => {
    await swap(main)
    let page = await open(context)
    await setContent(page, 'A-MAIN production note')
    await waitStored(page, 'A-MAIN production note')
    log('1-main', await stored(page)); await page.close()
    await swap(candidate)
    await candidateCapturesB(context, 'A-CAND edited after upgrade', 'A-CAND unsaved writing to recover')
    page = await open(context)
    log('3-candidate-recovery', await stored(page)); await page.close()
  })(),
  // B/D: the candidate holds B in a capture based on R1; rollback to main, which writes C keeping R1; re-upgrade.
  B: ({ context, swap }) => (async () => {
    await swap(candidate)
    await candidateCapturesB(context, 'B-A committed by candidate', 'B-B unsaved candidate writing')
    await swap(main)
    let page = await open(context)
    log('2-main-opened', await stored(page))
    await setContent(page, 'B-C written independently on main')
    await waitStored(page, 'B-C written independently on main')
    await sleep(500)
    log('2b-main-wrote-C', await stored(page)); await page.close()
    await swap(candidate)
    page = await open(context)
    log('3-candidate-recovery', await stored(page)); await page.close()
  })(),
  // E: an old (main) tab stays open across the upgrade and commits after the candidate captured.
  E: ({ context, swap }) => (async () => {
    await swap(candidate)
    let page = await open(context)
    await setContent(page, 'E-A committed by candidate'); await waitStored(page, 'E-A committed by candidate'); await page.close()
    await swap(main)
    const oldTab = await open(context)
    log('1-old-tab-open', await stored(oldTab))
    await swap(candidate)
    page = await open(context, { faultable: true })
    await page.evaluate(() => { window.__noteFault = { mode: 'abort', count: 1000 } })
    await setContent(page, 'E-B unsaved candidate writing')
    await sleep(1200)
    await page.close({ runBeforeUnload: true })
    await setContent(oldTab, 'E-C written in the old tab')
    await waitStored(oldTab, 'E-C written in the old tab'); await sleep(500)
    log('2-old-tab-wrote-C', await stored(oldTab))
    page = await open(context)
    log('3-candidate-recovery', await stored(page)); await page.close(); await oldTab.close()
  })(),
  // F: main rewrites the note record with no change to its writing.
  F: ({ context, swap }) => (async () => {
    await swap(candidate)
    await candidateCapturesB(context, 'F-A committed by candidate', 'F-B unsaved candidate writing')
    await swap(main)
    let page = await open(context)
    await setContent(page, 'F-A committed by candidate')
    await sleep(2500)
    log('2-main-rewrote-same-writing', await stored(page)); await page.close()
    await swap(candidate)
    page = await open(context)
    log('3-candidate-recovery', await stored(page)); await page.close()
  })(),
  // G: main deletes the note while a capture exists.
  G: ({ context, swap }) => (async () => {
    await swap(candidate)
    await candidateCapturesB(context, 'G-A committed by candidate', 'G-B unsaved candidate writing')
    await swap(main)
    let page = await open(context)
    const ids = await page.evaluate(() => { const p = window.myStates.describe().panels.find((x) => x.type === 'notes'); return { panelId: p.panelId, noteId: p.config.activeNoteId } })
    await page.evaluate((x) => window.myStates.dispatch({ kind: 'note.create', panelId: x.panelId }), ids)
    await sleep(1000)
    await page.evaluate((x) => window.myStates.dispatch({ kind: 'note.delete', panelId: x.panelId, noteId: x.noteId }), ids)
    await sleep(1500)
    log('2-main-deleted-note', await stored(page)); await page.close()
    await swap(candidate)
    page = await open(context)
    log('3-candidate-recovery', await stored(page)); await page.close()
  })(),
}

const wanted = process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(scenarios)
for (const name of wanted) await scenario(name, scenarios[name])
