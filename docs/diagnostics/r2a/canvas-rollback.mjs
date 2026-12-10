// R2A diagnostic (Part C): Canvas rollback to main and a mixed-version tab, on one origin and one
// disposable persistent Chromium profile. The candidate is served by its development server (draft
// layouts and the development presentation handle are needed to create composition protection and to
// read restoration facts); main 7f32491 by its production build. Synthetic content only.
//   MAIN_CWD=<main worktree> MAIN_DIST=<main dist> node docs/diagnostics/r2a/canvas-rollback.mjs
import { chromium } from '@playwright/test'
import { spawn, execSync } from 'node:child_process'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const PORT = 5212
const BASE = `http://127.0.0.1:${PORT}`
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const log = (label, value) => console.log(`### ${label} ${JSON.stringify(value)}`)
const round = (n) => Math.round(n)

async function serve(kind) {
  const args = kind === 'main'
    ? ['vite', 'preview', '--port', String(PORT), '--strictPort', '--host', '127.0.0.1', '--outDir', process.env.MAIN_DIST]
    : ['vite', '--port', String(PORT), '--strictPort', '--host', '127.0.0.1']
  const child = spawn('npx', args, { cwd: kind === 'main' ? process.env.MAIN_CWD : process.cwd(), shell: true, stdio: 'ignore' })
  for (let i = 0; i < 160; i++) { try { if ((await fetch(BASE)).ok) return child } catch {} await sleep(500) }
  throw new Error('server did not start')
}
function stop(child) { try { execSync(`taskkill /PID ${child.pid} /T /F`, { stdio: 'ignore' }) } catch {} }

const STAND_IN = `(() => { const api = { createController(element, options, callback) { const frame = document.createElement('iframe'); frame.title = 'Test player'; frame.srcdoc = '<button>Play</button>'; frame.style.border = '0'; element.replaceWith(frame); callback({ loadEntity() {}, play() {}, pause() {}, resume() {}, togglePlay() {}, addListener() {}, destroy() { frame.remove() } }) } }; if (window.onSpotifyIframeApiReady) window.onSpotifyIframeApiReady(api) })()`
const THREE = { id: 'r2a-rollback-layout', reference: { w: 1600, h: 900 }, slots: [
  { type: 'slideshow', x: 0, y: 0, w: 700, h: 900 }, { type: 'notes', x: 720, y: 0, w: 880, h: 580 }, { type: 'spotify', x: 720, y: 600, w: 880, h: 300 }] }
const track = { id: 't1', uri: 'spotify:track:4uLU6hMCjMI75M1A2tKUQC', name: 'Synthetic track', artists: 'Nobody', album: 'None', url: 'https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC', image: null, durationMs: 180000 }

async function open(context) {
  const page = await context.newPage()
  await page.goto(BASE)
  await page.waitForFunction(() => window.myStates?.describe?.().panels?.length > 0, null, { timeout: 60000 })
  await sleep(1500)
  return page
}
const ids = (page) => page.evaluate(() => Object.fromEntries(window.myStates.describe().panels.map((p) => [p.type, p.panelId])))
const dispatch = (page, command) => page.evaluate((c) => window.myStates.dispatch(c), command)
const command = (page, name, ...args) => page.evaluate(({ name, args }) => JSON.parse(JSON.stringify(window.__presentation.commands()[name](...args) ?? null)), { name, args })
async function switchTo(page, name) {
  await page.getByRole('combobox', { name: 'Open board' }).click()
  await page.getByRole('listbox', { name: 'Boards' }).getByRole('option', { name, exact: true }).click()
  for (let i = 0; i < 40 && (await page.evaluate(() => window.myStates.describe().board?.name)) !== name; i++) await sleep(250)
  await sleep(1500)
}
async function newBoard(page, name) {
  page.once('dialog', (d) => d.accept(name))
  await page.getByRole('combobox', { name: 'Open board' }).click()
  await page.getByRole('button', { name: 'New board' }).click()
  for (let i = 0; i < 40 && (await page.evaluate(() => window.myStates.describe().board?.name)) !== name; i++) await sleep(250)
  await sleep(1500)
}

/** The stored record of a board, independently of either build's runtime. */
const stored = (page, name) => page.evaluate(async (name) => {
  const db = await new Promise((resolve) => { const o = indexedDB.open('my-states'); o.onsuccess = () => resolve(o.result) })
  const all = (store) => new Promise((resolve) => { const r = db.transaction(store).objectStore(store).getAll(); r.onsuccess = () => resolve(r.result) })
  const boards = await all('boards'); const notes = await all('notes')
  db.close()
  const b = boards.find((x) => x.name === name)
  if (!b) return null
  const shapes = Object.values(b.document?.store ?? {}).filter((r) => r.typeName === 'shape' && r.props?.panelId)
  const pr = b.local?.presentationRecovery
  return {
    panels: Object.fromEntries(shapes.map((s) => [s.props.panel.type, { rect: [s.x, s.y, s.props.w, s.props.h].map(Math.round), visible: s.props.visible, focusView: s.props.focusView, panelId: s.props.panelId }])),
    presentationRecovery: pr ? { facts: pr.facts, provenance: pr.provenance ?? null, composition: pr.composition ? Object.keys(pr.composition) : null } : null,
    writing: notes.filter((n) => n.boardId === b.id).map((n) => n.content.trim()),
    fullScreenMemory: Object.keys(localStorage).filter((k) => k.startsWith('mic:full-screen')).map((k) => [k.slice(0, 40), localStorage.getItem(k)?.slice(0, 160)]),
  }
}, name)
/** The candidate's live view: geometry, restoration facts and Music composition protection. */
const live = (page) => page.evaluate(() => {
  const e = window.__spike.editor
  const r = window.__presentation.restoration.readHere()
  return {
    panels: Object.fromEntries(e.getCurrentPageShapes().filter((s) => s.props?.panelId).map((s) => [s.props.panel.type, { rect: [s.x, s.y, s.props.w, s.props.h].map(Math.round), visible: s.props.visible, focusView: s.props.focusView, protected: window.__presentation.commands().isCompositionProtected(s.props.panelId) }])),
    facts: r.status === 'valid' ? r.state : r.status,
    activeFullScreen: window.__presentation.restoration.activeFullScreenHere(),
  }
})

const profile = mkdtempSync(join(tmpdir(), 'r2a-canvas-rollback-'))
const context = await chromium.launchPersistentContext(profile, { headless: true, viewport: { width: 1440, height: 900 } })
await context.addInitScript(() => { localStorage.setItem('mic:welcome-hidden', '1'); localStorage.setItem('mic:spotify-preview-notice-hidden', '1') })
await context.route('**/api/spotify/**', (route) => route.fulfill({ json: { items: [] } }))
await context.route(/https:\/\/(?!open\.spotify\.com\/embed\/iframe-api)[^/]*spotify\.com\//, (route) => route.abort())
await context.route('https://open.spotify.com/embed/iframe-api/v1', (route) => route.fulfill({ contentType: 'application/javascript', body: STAND_IN }))
const BOARDS = ['RB-FullScreen', 'RB-Focus', 'RB-Layout']
let server = null
const swap = async (kind) => { if (server) { stop(server); await sleep(1000) } server = await serve(kind) }

try {
  // 1. Candidate: three representative boards.
  await swap('candidate')
  let page = await open(context)
  await newBoard(page, 'RB-FullScreen')
  let p = await ids(page)
  await dispatch(page, { kind: 'note.setContent', panelId: p.notes, content: 'RB-FullScreen writing' })
  await dispatch(page, { kind: 'panel.move', panelId: p.slideshow, x: 40, y: 60 })
  await dispatch(page, { kind: 'panel.resize', panelId: p.slideshow, w: 520, h: 360 })
  await dispatch(page, { kind: 'panel.setVisible', panelId: p.spotify, visible: false })
  await sleep(800)
  log('1a-fullscreen-ordinary', await live(page))
  log('1a-fullscreen-enter', await command(page, 'togglePanelFullScreen', p.notes))
  await sleep(2500)
  log('1a-fullscreen-live', await live(page))

  await newBoard(page, 'RB-Focus')
  p = await ids(page)
  await dispatch(page, { kind: 'note.setContent', panelId: p.notes, content: 'RB-Focus writing' })
  await dispatch(page, { kind: 'panel.update', panelId: p.spotify, config: { track } })
  await sleep(1200)
  await dispatch(page, { kind: 'panel.resize', panelId: p.spotify, w: 640, h: 420 })
  await sleep(800)
  log('1b-focus-ordinary', await live(page))
  await dispatch(page, { kind: 'panel.setFocusView', panelId: p.spotify, focusView: true })
  await sleep(800)
  log('1b-nested-fullscreen-enter', await command(page, 'togglePanelFullScreen', p.notes))
  await sleep(2500)
  log('1b-focus-live', await live(page))

  await newBoard(page, 'RB-Layout')
  p = await ids(page)
  await dispatch(page, { kind: 'note.setContent', panelId: p.notes, content: 'RB-Layout writing' })
  await dispatch(page, { kind: 'panel.update', panelId: p.spotify, config: { track } })
  await sleep(1200)
  log('1c-arrange', await command(page, 'applyArrangement', THREE, { slideshow: p.slideshow, notes: p.notes, spotify: p.spotify }))
  await sleep(1200)
  log('1c-hide-search', await command(page, 'hideSearch', p.spotify))
  await sleep(2500)
  log('1c-layout-live', await live(page))
  for (const name of BOARDS) log(`1-stored ${name}`, await stored(page, name))
  await page.close()

  // 2. Rollback: main opens each board and makes one legitimate save (a small move of Images).
  await swap('main')
  page = await open(context)
  for (const name of BOARDS) {
    await switchTo(page, name)
    const m = await ids(page)
    log(`2-main-opened ${name}`, await page.evaluate(() => window.myStates.describe().panels.map((x) => ({ type: x.type, rect: [x.x, x.y, x.w, x.h].map(Math.round), visible: x.visible, focusView: x.focusView }))))
    const images = (await page.evaluate(() => window.myStates.describe().panels.find((x) => x.type === 'slideshow')))
    await dispatch(page, { kind: 'panel.move', panelId: m.slideshow, x: images.x + 2, y: images.y })
    await sleep(2500)
    log(`2-main-saved ${name}`, await stored(page, name))
  }
  await page.close()

  // 3. Candidate again: what it opens, and whether each presentation can be restored.
  await swap('candidate')
  page = await open(context)
  for (const name of BOARDS) {
    await switchTo(page, name)
    const c = await ids(page)
    log(`3-candidate-opened ${name}`, await live(page))
    if (name === 'RB-FullScreen') log('3-leave-fullscreen', await command(page, 'togglePanelFullScreen', c.notes))
    if (name === 'RB-Focus') {
      log('3-leave-nested-fullscreen', await command(page, 'togglePanelFullScreen', c.notes))
      await sleep(600)
      log('3-leave-focus', await dispatch(page, { kind: 'panel.setFocusView', panelId: c.spotify, focusView: false }).then(() => 'ok', (e) => String(e)))
    }
    if (name === 'RB-Layout') log('3-show-search', await command(page, 'showSearch', c.spotify))
    await sleep(1500)
    log(`3-candidate-after-restore ${name}`, await live(page))
    log(`3-stored ${name}`, await stored(page, name))
  }
  await page.close()

  // 4. Mixed-version tab: the candidate saves presentation recovery, then an old tab still open saves the board.
  page = await open(context)
  await switchTo(page, 'RB-Focus')
  let c = await ids(page)
  await dispatch(page, { kind: 'panel.setFocusView', panelId: c.spotify, focusView: true })
  await sleep(2500)
  log('4-candidate-saved-focus', await stored(page, 'RB-Focus'))
  await page.close()
  await swap('main')
  const oldTab = await open(context)
  await switchTo(oldTab, 'RB-Focus')
  await swap('candidate')
  // The old tab's JavaScript keeps running after the server has moved on: it makes an ordinary save.
  const m = await ids(oldTab)
  const imagesNow = await oldTab.evaluate(() => window.myStates.describe().panels.find((x) => x.type === 'slideshow'))
  await dispatch(oldTab, { kind: 'panel.move', panelId: m.slideshow, x: imagesNow.x + 3, y: imagesNow.y })
  await sleep(2500)
  log('4-old-tab-saved', await stored(oldTab, 'RB-Focus'))
  page = await open(context)
  await switchTo(page, 'RB-Focus')
  c = await ids(page)
  log('4-candidate-reopened', await live(page))
  log('4-leave-focus', await dispatch(page, { kind: 'panel.setFocusView', panelId: c.spotify, focusView: false }).then(() => 'ok', (e) => String(e)))
  await sleep(1200)
  log('4-candidate-after-restore', await live(page))
  await page.close(); await oldTab.close()
} catch (e) {
  log('ERROR', String(e).slice(0, 400))
}
if (server) stop(server)
await context.close()
