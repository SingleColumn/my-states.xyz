import { mkdirSync, writeFileSync } from 'node:fs'
import { expect, test, type Page } from '@playwright/test'
import { dispatch, loadSampleImages, openApp, panelOfType, waitForCanvas } from './helpers'

/**
 * Development diagnostic, not part of the suite: it only runs with CAPACITY=1.
 *
 *   CAPACITY=1 npx playwright test browser-tests/capacity-diagnostic.spec.ts --project=chromium
 *
 * It measures how much synthetic text fits in the Writing panel for each
 * combination of layout, typeface and text size, in real browser rendering in
 * the screenshot view, and captures each priority composition at its true size
 * (docs/social-compact-typefaces/original). Scaling to phone widths and the
 * contact sheets are made from those by docs/social-compact-typefaces/make-sheets.py.
 * It changes no document and writes nothing the app reads.
 */
test.skip(process.env.CAPACITY !== '1', 'diagnostic: set CAPACITY=1')
test.setTimeout(30 * 60_000)

const OUT = 'docs/social-compact-typefaces'

const FONTS: Record<string, string> = {
  serif: 'Existing Serif (Georgia)',
  typewriter: 'Existing Typewriter',
  'editorial-serif': 'Source Serif 4',
  'compact-sans': 'Roboto Condensed',
  'editorial-sans': 'IBM Plex Sans Condensed',
}
const FAMILY: Record<string, string> = {
  serif: 'Georgia', typewriter: 'Courier New', 'editorial-serif': 'Source Serif 4 Variable', 'compact-sans': 'Roboto Condensed Variable', 'editorial-sans': 'IBM Plex Sans Condensed',
}
const SIZES = { 36: 'social-compact', 40: 'social', 48: 'social-large' } as const

// Original synthetic text; no published work.
const REFLECTION = ['Morning arrives quietly over the harbour, and for a moment nothing needs to be decided, remembered or explained to anyone at all.']
const S1 = 'We kept the old lantern long after the village had switched to electric light, because its glow made the kitchen feel like a boat at anchor, small and warm against the weather that rattled the shutters all winter long.'
const S2 = 'My grandmother trimmed the wick each evening without a word, and I learned that patience is mostly a matter of paying attention to small flames.'
const S3 = 'Now the lantern sits on my shelf, unlit, and still the room seems to lean towards it.'
const P40 = [S1]
const P60 = [`${S1} ${S2}`]
const P80 = [`${S1} ${S2} ${S3}`]
const POEM = ['Salt on the window,  \na gull\'s thin cry,  \nthe tide unlearning  \neverything I said.', 'Stay a little longer,  \nlamp and water,  \nwhile the dark  \nmakes up its mind.']
const SPANISH = ['¿Recuerdas aquella mañana en Zaragoza, cuando el viento nos arrancó los sombreros? «Qué lástima», dijo mi abuela, y se rió; después preparó café, y hablamos del niño, del pingüino del cuento y de la lluvia que nunca llegó.']
// A longer text, to find where each combination runs out.
const CAPACITY = [
  `${S1} ${S2} ${S3}`,
  'In autumn the fishermen mended their nets along the quay, singing half-remembered songs about weather, wages and the unreliable affections of the sea. Children ran between the coils of rope, collecting shells, bottle tops and the occasional glass float that had drifted across an entire ocean to land, improbably, at their feet.',
  'By December the harbour was quiet. Snow arrived without ceremony, settling on the boats until they looked like sleeping animals, and the only sound was the slow creak of timber and the distant bell of a church nobody attended any more. We walked home along the sea wall, saying very little, content to be two small figures in a large and patient landscape.',
  'Years later I returned in spring, when the water was the colour of pewter and the air smelled of tar and rain. The quay was unchanged, though smaller, as places from childhood always are, and a stranger was mending a net exactly as the others had. I stood there until the light began to fail, then climbed the hill to find the house.',
]
const PASSAGES: Record<string, string[]> = { reflection20: REFLECTION, paragraph40: P40, paragraph60: P60, paragraph80: P80, poem: POEM, spanish: SPANISH, capacity: CAPACITY }

// Panel rectangles, in canvas units. Balanced is a manual side-by-side square (not a catalogue entry):
// 15-unit gap, the rest split evenly.
const LAYOUTS: Record<string, { notes: [number, number, number, number]; images?: [number, number, number, number] }> = {
  'balanced-side-by-side': { images: [0, 0, 442, 900], notes: [457, 0, 443, 900] },
  'writing-led-new': { images: [0, 0, 320, 900], notes: [335, 0, 565, 900] },
  'stacked-images-writing': { images: [0, 0, 825, 465], notes: [0, 480, 825, 345] },
  'classic-3-panel-notes': { notes: [414, 450, 399, 450] },
  'writing-led-3-panel-notes': { notes: [0, 0, 399, 900] },
}

const contentFor = (font: string, paragraphs: string[]) => `Harbour\n\n${paragraphs.map((p) => `<span data-font="${font}">${p}</span>`).join('\n\n')}\n`

async function enterShot(page: Page) {
  await page.getByRole('button', { name: 'Board and panel options' }).click()
  await page.getByRole('menuitem', { name: 'Prepare board for screenshot' }).click()
  await expect(page.locator('.app-chrome')).toBeHidden()
  await page.waitForTimeout(900)
}
async function exitShot(page: Page) {
  await page.keyboard.press('Escape')
  await expect(page.locator('.app-chrome')).toBeVisible()
}

/** Puts the visible panels at true size (zoom 1) with a margin, whatever the screenshot view centred. */
async function atTrueSize(page: Page) {
  await page.evaluate(() => {
    const e = (window as any).__spike.editor
    const shapes = e.getCurrentPageShapes().filter((s: any) => s.props?.panelId && s.props.visible !== false)
    const boxes = shapes.map((s: any) => e.getShapePageBounds(s))
    const x = Math.min(...boxes.map((b: any) => b.minX)), y = Math.min(...boxes.map((b: any) => b.minY))
    e.setCamera({ x: -x + 40, y: -y + 40, z: 1 }, { immediate: true })
  })
  await page.waitForTimeout(500)
}

async function measure(page: Page, family: string) {
  await page.evaluate((family) => document.fonts.load(`400 20px "${family}"`, 'Aa'), family)
  await page.evaluate(() => document.fonts.ready)
  return page.evaluate((family) => {
    const pm = document.querySelector('.ProseMirror') as HTMLElement
    const scroller = pm.parentElement as HTMLElement
    const scale = pm.getBoundingClientRect().width / pm.offsetWidth
    const pcs = getComputedStyle(pm)
    const pad = { l: parseFloat(pcs.paddingLeft), r: parseFloat(pcs.paddingRight), t: parseFloat(pcs.paddingTop), b: parseFloat(pcs.paddingBottom) }
    const body = [...pm.children].slice(1) as HTMLElement[]
    const span = pm.querySelector('span[data-font]') as HTMLElement
    const scs = getComputedStyle(span)
    const visibleBottom = scroller.getBoundingClientRect().bottom - pad.b * scale
    const contentRight = pm.getBoundingClientRect().right - pad.r * scale
    const words: { bottom: number; top: number; right: number; width: number }[] = []
    for (const paragraph of body) {
      const walker = document.createTreeWalker(paragraph, NodeFilter.SHOW_TEXT)
      for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
        for (const match of node.data.matchAll(/\S+/g)) {
          const range = document.createRange()
          range.setStart(node, match.index!); range.setEnd(node, match.index! + match[0].length)
          const rects = [...range.getClientRects()]
          if (!rects.length) continue
          const last = rects[rects.length - 1]
          words.push({ bottom: last.bottom, top: rects[0].top, right: Math.max(...rects.map((r) => r.right)), width: Math.max(...rects.map((r) => r.width)) / scale })
        }
      }
    }
    let visibleWords = 0
    for (const w of words) { if (w.bottom <= visibleBottom + 0.5) visibleWords++; else break }
    const lines = new Set(words.map((w) => Math.round(w.bottom / scale))).size
    const lineBottoms = new Set(words.filter((w) => w.bottom <= visibleBottom + 0.5).map((w) => Math.round(w.bottom / scale))).size
    const first = words[0], last = words[words.length - 1]
    return {
      panel: { w: Math.round(scroller.offsetWidth), h: Math.round(scroller.offsetHeight) },
      textArea: { w: Math.round(pm.clientWidth - pad.l - pad.r), h: Math.round(scroller.clientHeight - pad.t - pad.b) },
      computed: { family: scs.fontFamily, size: scs.fontSize, lineHeight: scs.lineHeight, weight: scs.fontWeight, letterSpacing: scs.letterSpacing },
      fontLoaded: [...document.fonts].some((f) => f.status === 'loaded' && f.family.replace(/['"]/g, '') === family) || family === 'Georgia' || family === 'Courier New',
      totalWords: words.length,
      visibleWords,
      linesRendered: lines,
      linesVisible: lineBottoms,
      passageHeight: Math.round((last.bottom - first.top) / scale),
      fits: words.length > 0 && last.bottom <= visibleBottom + 0.5,
      horizontalOverflow: words.some((w) => w.right > contentRight + 1),
      longestWord: Math.round(Math.max(...words.map((w) => w.width))),
      scale: Math.round(scale * 1000) / 1000,
    }
  }, family)
}

test('capacity and compositions', async ({ page }) => {
  mkdirSync(`${OUT}/original`, { recursive: true })
  await page.setViewportSize({ width: 1500, height: 1300 })
  await openApp(page)
  const notes = await panelOfType(page, 'notes')
  const images = await panelOfType(page, 'slideshow')
  const music = await panelOfType(page, 'spotify')
  await dispatch(page, { kind: 'panel.setVisible', panelId: music.panelId, visible: false })
  await loadSampleImages(page, images.panelId)

  const place = async (layout: string) => {
    const { notes: n, images: i } = LAYOUTS[layout]
    await dispatch(page, { kind: 'panel.resize', panelId: notes.panelId, w: n[2], h: n[3] })
    await dispatch(page, { kind: 'panel.move', panelId: notes.panelId, x: n[0], y: n[1] })
    if (i) {
      await dispatch(page, { kind: 'panel.resize', panelId: images.panelId, w: i[2], h: i[3] })
      await dispatch(page, { kind: 'panel.move', panelId: images.panelId, x: i[0], y: i[1] })
    }
  }

  const results: unknown[] = []
  for (const [px, sizeId] of Object.entries(SIZES)) {
    await page.evaluate((s) => window.localStorage.setItem('mic:notes-editor-font-size', s), sizeId)
    await page.waitForTimeout(1200)
    await page.reload()
    await waitForCanvas(page)
    for (const layout of Object.keys(LAYOUTS)) {
      // The size of a panel cannot be changed from inside the screenshot view, so place first.
      await place(layout)
      await enterShot(page)
      for (const font of Object.keys(FONTS)) {
        for (const [name, paragraphs] of Object.entries(PASSAGES)) {
          if (name === 'capacity' ? false : !['balanced-side-by-side', 'writing-led-new'].includes(layout)) continue
          await dispatch(page, { kind: 'note.setContent', panelId: notes.panelId, content: contentFor(font, paragraphs) })
          await page.waitForTimeout(120)
          const m = await measure(page, FAMILY[font])
          results.push({ layout, font, fontName: FONTS[font], size: Number(px), passage: name, ...m })
        }
      }
      await exitShot(page)
    }
  }
  writeFileSync(`${OUT}/metrics.json`, JSON.stringify(results, null, 1))
  console.log(`measured ${results.length}`)
})

// ---------------------------------------------------------------------------
// Source Serif 4 has an optical-size axis. The app uses the file without it
// (51 kB, drawn at the font's text size); this compares the line breaks of that
// file, of the optical-size file (122 kB, which draws 40px type as display
// type) and of Georgia, over the same passage and column.
test('Source Serif 4: effect of the optical-size axis', async ({ page }) => {
  await page.goto('/')
  const base = '/node_modules/@fontsource-variable/source-serif-4/files/source-serif-4'
  const rows = await page.evaluate(async ({ base, text }) => {
    const style = document.createElement('style')
    style.textContent = `
      @font-face { font-family: "SS opsz"; font-weight: 200 900; src: url(${base}-latin-opsz-normal.woff2) format('woff2-variations'); }
      @font-face { font-family: "SS wght"; font-weight: 200 900; src: url(${base}-latin-wght-normal.woff2) format('woff2-variations'); }`
    document.head.append(style)
    await Promise.all(['SS opsz', 'SS wght'].map((f) => document.fonts.load(`400 40px "${f}"`, 'Aa')))
    const out: Record<string, unknown> = {}
    for (const [name, family, auto] of [['Georgia', 'Georgia', 'auto'], ['Source Serif 4, wght file (as shipped)', 'SS wght', 'auto'], ['Source Serif 4, optical-size file, auto', 'SS opsz', 'auto'], ['Source Serif 4, optical-size file, opsz 14 (text cut)', 'SS opsz', 'none']]) {
      for (const size of [36, 40]) for (const width of [385, 507]) {
        const div = document.createElement('div')
        div.style.cssText = `position:absolute;left:0;top:0;width:${width}px;font:400 ${size}px/${size === 36 ? 46 : 52}px "${family}",serif;font-optical-sizing:${auto};${auto === 'none' ? 'font-variation-settings:"opsz" 14;' : ''}`
        div.textContent = text
        document.body.append(div)
        const lines = Math.round(div.getBoundingClientRect().height / (size === 36 ? 46 : 52))
        const probe = document.createElement('span'); probe.style.whiteSpace = 'nowrap'; probe.textContent = text; div.replaceChildren(probe)
        out[`${name} | ${size}px | ${width}px`] = { lines, singleLineWidth: Math.round(probe.getBoundingClientRect().width) }
        div.remove()
      }
    }
    return out
  }, { base, text: CAPACITY.join(' ') })
  writeFileSync(`${OUT}/source-serif-opsz.json`, JSON.stringify(rows, null, 1))
  console.log(JSON.stringify(rows, null, 1))
})

// ---------------------------------------------------------------------------
const SHOTS: { layout: string; font: string; size: 36 | 40 }[] = [
  { layout: 'balanced-side-by-side', font: 'serif', size: 40 },
  { layout: 'balanced-side-by-side', font: 'serif', size: 36 },
  { layout: 'balanced-side-by-side', font: 'editorial-serif', size: 40 },
  { layout: 'balanced-side-by-side', font: 'compact-sans', size: 40 },
  { layout: 'balanced-side-by-side', font: 'editorial-sans', size: 40 },
  { layout: 'writing-led-new', font: 'serif', size: 40 },
  { layout: 'writing-led-new', font: 'compact-sans', size: 40 },
  { layout: 'writing-led-new', font: 'editorial-sans', size: 36 },
  { layout: 'balanced-side-by-side', font: 'typewriter', size: 40 },
]

test('captures of the priority compositions, at true size', async ({ page }) => {
  mkdirSync(`${OUT}/original`, { recursive: true })
  await page.setViewportSize({ width: 1500, height: 1300 })
  await openApp(page)
  const notes = await panelOfType(page, 'notes')
  const images = await panelOfType(page, 'slideshow')
  const music = await panelOfType(page, 'spotify')
  await dispatch(page, { kind: 'panel.setVisible', panelId: music.panelId, visible: false })
  await loadSampleImages(page, images.panelId)
  await dispatch(page, { kind: 'images.pause', panelId: images.panelId })
  const place = async (layout: string) => {
    const { notes: n, images: i } = LAYOUTS[layout]
    await dispatch(page, { kind: 'panel.resize', panelId: notes.panelId, w: n[2], h: n[3] })
    await dispatch(page, { kind: 'panel.move', panelId: notes.panelId, x: n[0], y: n[1] })
    await dispatch(page, { kind: 'panel.resize', panelId: images.panelId, w: i![2], h: i![3] })
    await dispatch(page, { kind: 'panel.move', panelId: images.panelId, x: i![0], y: i![1] })
  }
  const capture = async (file: string) => {
    await atTrueSize(page)
    const clip = await page.evaluate(() => {
      const rects = [...document.querySelectorAll('section.panel')].map((el) => el.getBoundingClientRect()).filter((r) => r.width > 0 && r.right > 0 && r.left < innerWidth)
      const left = Math.min(...rects.map((r) => r.left)), top = Math.min(...rects.map((r) => r.top))
      return { x: left, y: top, width: Math.max(...rects.map((r) => r.right)) - left, height: Math.max(...rects.map((r) => r.bottom)) - top }
    })
    await page.screenshot({ path: file, clip })
    return clip
  }
  const done: unknown[] = []
  for (const size of [40, 36] as const) {
    await page.evaluate((s) => window.localStorage.setItem('mic:notes-editor-font-size', s), SIZES[size])
    await page.waitForTimeout(1200)
    await page.reload()
    await waitForCanvas(page)
    for (const shot of SHOTS.filter((s) => s.size === size)) {
      for (const passage of ['reflection20', 'paragraph60', 'paragraph80', 'poem', 'spanish']) {
        await place(shot.layout)
        await dispatch(page, { kind: 'note.setContent', panelId: notes.panelId, content: contentFor(shot.font, PASSAGES[passage]) })
        await page.evaluate((family) => document.fonts.load(`400 20px "${family}"`, 'Aa'), FAMILY[shot.font])
        await enterShot(page)
        const name = `${shot.layout}__${shot.font}__${size}__${passage}`
        const clip = await capture(`${OUT}/original/${name}.png`)
        done.push({ name, ...shot, passage, clip })
        await exitShot(page)
      }
    }
  }
  writeFileSync(`${OUT}/shots.json`, JSON.stringify(done, null, 1))
})

test('the narrow Images panel with portrait, landscape and square pictures', async ({ page }) => {
  mkdirSync(`${OUT}/images-panel`, { recursive: true })
  await page.setViewportSize({ width: 1500, height: 1300 })
  await openApp(page)
  const notes = await panelOfType(page, 'notes')
  const images = await panelOfType(page, 'slideshow')
  const music = await panelOfType(page, 'spotify')
  await dispatch(page, { kind: 'panel.setVisible', panelId: music.panelId, visible: false })
  await loadSampleImages(page, images.panelId)
  await dispatch(page, { kind: 'images.pause', panelId: images.panelId })
  await page.evaluate(() => window.localStorage.setItem('mic:notes-editor-font-size', 'social'))
  await page.waitForTimeout(1200)
  await page.reload()
  await waitForCanvas(page)
  const { notes: n, images: i } = LAYOUTS['writing-led-new']
  await dispatch(page, { kind: 'panel.resize', panelId: notes.panelId, w: n[2], h: n[3] })
  await dispatch(page, { kind: 'panel.move', panelId: notes.panelId, x: n[0], y: n[1] })
  await dispatch(page, { kind: 'panel.resize', panelId: images.panelId, w: i![2], h: i![3] })
  await dispatch(page, { kind: 'panel.move', panelId: images.panelId, x: i![0], y: i![1] })
  await dispatch(page, { kind: 'note.setContent', panelId: notes.panelId, content: contentFor('serif', P60) })
  const seen: Record<string, boolean> = {}
  const report: unknown[] = []
  for (let step = 0; step < 40 && Object.keys(seen).length < 3; step++) {
    const natural = await page.evaluate(() => { const img = document.querySelector('img.slideshow-image-layer') as HTMLImageElement | null; return img ? [img.naturalWidth, img.naturalHeight, getComputedStyle(img).objectFit] as const : null })
    report.push({ step, natural })
    if (natural && natural[0] > 0) {
      const ratio = natural[0] / natural[1]
      const kind = ratio < 0.85 ? 'portrait' : ratio > 1.15 ? 'landscape' : 'square'
      if (!seen[kind]) {
        seen[kind] = true
        await enterShot(page)
        await atTrueSize(page)
        const clip = await page.evaluate(() => { const rects = [...document.querySelectorAll('section.panel')].map((el) => el.getBoundingClientRect()).filter((r) => r.width > 0); const l = Math.min(...rects.map((r) => r.left)), t = Math.min(...rects.map((r) => r.top)); return { x: l, y: t, width: Math.max(...rects.map((r) => r.right)) - l, height: Math.max(...rects.map((r) => r.bottom)) - t } })
        await page.screenshot({ path: `${OUT}/images-panel/${kind}.png`, clip })
        const box = await page.evaluate(() => { const img = document.querySelector('img.slideshow-image-layer') as HTMLImageElement; const r = img.getBoundingClientRect(); const p = img.closest('section.panel')!.getBoundingClientRect(); return { image: [Math.round(r.width), Math.round(r.height)], panel: [Math.round(p.width), Math.round(p.height)], objectFit: getComputedStyle(img).objectFit } })
        report.push({ kind, natural, ...box })
        await exitShot(page)
      }
    }
    await dispatch(page, { kind: 'images.next', panelId: images.panelId })
    await page.waitForTimeout(500)
  }
  writeFileSync(`${OUT}/images-panel/report.json`, JSON.stringify(report, null, 1))
  console.log(JSON.stringify(report))
})

test('screenshots of the three controls', async ({ page }) => {
  test.setTimeout(90_000)
  mkdirSync(`${OUT}/controls`, { recursive: true })
  await openApp(page)
  const notes = await panelOfType(page, 'notes')
  const shape = await (await import('./helpers')).shapeOf(page, notes.panelId)
  // 1. Text size menu
  await shape.getByRole('button', { name: 'Writing panel actions' }).click()
  const sizes = page.getByRole('group', { name: 'Text size' })
  await expect(sizes).toBeVisible()
  const menu = page.getByRole('menu').filter({ has: sizes }).first()
  await (await menu.count() ? menu : sizes).screenshot({ path: `${OUT}/controls/text-size-menu.png` })
  await page.getByRole('menuitemradio', { name: 'Social compact', exact: true }).click()
  await page.keyboard.press('Escape')
  // 2. Font menu, in the formatting bar, opened as a list so each entry shows in its own face
  await dispatch(page, { kind: 'note.setContent', panelId: notes.panelId, content: 'Harbour\n\nA few words to style\n' })
  const body = page.locator('.ProseMirror').first()
  await body.click()
  await page.keyboard.press('End')
  for (let i = 0; i < 5; i++) await page.keyboard.press('Shift+ArrowLeft')
  await body.locator('p', { hasText: 'A few words' }).dispatchEvent('contextmenu')
  const bar = page.getByRole('toolbar', { name: 'Formatting' })
  const select = bar.getByRole('combobox', { name: 'Font' })
  await select.selectOption('compact-sans')
  await bar.screenshot({ path: `${OUT}/controls/formatting-bar.png` })
  // A copy of the menu drawn open as a list (a native drop-down cannot be captured), with the app's own classes.
  await select.evaluate((el: HTMLSelectElement) => {
    const copy = el.cloneNode(true) as HTMLSelectElement
    copy.id = 'font-menu-copy'; copy.size = copy.options.length
    copy.style.cssText = 'position:fixed;left:20px;top:20px;height:auto;min-height:0;width:260px;z-index:99999;font-size:20px'
    document.body.append(copy)
  })
  await page.locator('#font-menu-copy').screenshot({ path: `${OUT}/controls/font-menu.png` })
  await page.keyboard.press('Escape')
  // 3. Layout picker, squares
  await page.getByRole('button', { name: 'Layouts', exact: true }).click()
  const picker = page.getByRole('dialog', { name: 'Layouts' })
  await picker.getByRole('radio', { name: '1:1' }).click()
  await page.waitForTimeout(300)
  await picker.screenshot({ path: `${OUT}/controls/layout-picker-square.png` })
})
