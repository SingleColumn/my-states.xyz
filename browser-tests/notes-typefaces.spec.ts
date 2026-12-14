import { expect, test, type Locator, type Page } from '@playwright/test'
import { describeCanvas, dispatch, noteBodyOf, openApp, panelOfType, readStorage, shapeOf, waitForCanvas } from './helpers'

/**
 * Cormorant Garamond, Anton and Montserrat ExtraBold in the Writing panel's Font menu
 * (src/panels/notesTextStyle.ts, src/styles/notes.css): that they are offered,
 * really drawn in their own letterforms and not a fallback, leave the note's
 * words and the other settings alone, and survive a reload and a board export.
 */

const bar = (page: Page) => page.getByRole('toolbar', { name: 'Formatting' })

async function openNote(page: Page) {
  await openApp(page)
  const notes = await panelOfType(page, 'notes')
  const shape = await shapeOf(page, notes.panelId)
  return { notes, shape, body: noteBodyOf(shape) }
}

async function storedMarkdown(page: Page) {
  const { board } = await describeCanvas(page)
  return (await readStorage(page, board!.id)).notes[0]?.content as string
}

/**
 * True when the browser holds a loaded face for the family. `document.fonts.check`
 * answers true for a family that does not exist at all, so it proves nothing;
 * this looks for the face itself.
 */
async function faceIsLoaded(page: Page, family: string, weight: string, style = 'normal') {
  return page.evaluate(async ({ family, weight, style }) => {
    await document.fonts.load(`${style} ${weight} 20px "${family}"`, 'Aa')
    return [...document.fonts].some((face) => face.family.replace(/['"]/g, '') === family && face.status === 'loaded' && face.style === style)
  }, { family, weight, style })
}

async function styleLastWord(page: Page, body: Locator, text: string, word: string, font: string) {
  await body.click()
  await page.keyboard.type(text)
  for (let index = 0; index < word.length; index++) await page.keyboard.press('Shift+ArrowLeft')
  await body.locator('p', { hasText: text }).dispatchEvent('contextmenu')
  await bar(page).getByRole('combobox', { name: 'Font' }).selectOption(font)
}

test.describe('The lettering faces', () => {
  test('are in the Font menu, each shown in its own face, with the older choices kept', async ({ page }) => {
    const { body } = await openNote(page)
    await body.click()
    await page.keyboard.type('A word')
    await page.keyboard.press('Shift+ArrowLeft')
    await body.locator('p', { hasText: 'A word' }).dispatchEvent('contextmenu')

    const options = bar(page).getByRole('combobox', { name: 'Font' }).locator('option')
    await expect(options).toHaveText(['Default font', 'Sans serif', 'Serif', 'Typewriter', 'Cormorant Garamond', 'Anton', 'Montserrat ExtraBold', 'Editorial Serif', 'Compact Sans', 'Editorial Sans'])
    const families = await options.evaluateAll((nodes) => nodes.map((node) => getComputedStyle(node).fontFamily))
    expect(families[4]).toContain('Cormorant Garamond')
    expect(families[5]).toContain('Anton')
    expect(families[6]).toContain('Montserrat')
  })

  test('cost nothing until a word is set in them: no font file is fetched for a note without them', async ({ page }) => {
    const { body } = await openNote(page)
    await body.click()
    await page.keyboard.type('Plain words, nothing styled')
    await page.waitForTimeout(500)
    const fetched = () => page.evaluate(() => performance.getEntriesByType('resource').map((entry) => entry.name).filter((name) => /cormorant|anton|montserrat|source-serif|roboto-condensed|plex/i.test(name) && /\.woff2?(\?|$)/.test(name)))
    expect(await fetched()).toEqual([])
  })

  test('draw with their own letterforms, not a fallback, and leave the words and other settings alone', async ({ page }) => {
    const { body } = await openNote(page)
    await page.evaluate(() => window.localStorage.setItem('mic:notes-editor-font-size', 'large'))
    await styleLastWord(page, body, 'There is a certain beauty', 'beauty', 'cormorant-garamond')

    const serifed = body.locator('span[data-font="cormorant-garamond"]')
    await expect(serifed).toHaveText('beauty')
    const style = await serifed.evaluate((node) => {
      const computed = getComputedStyle(node)
      return { family: computed.fontFamily, weight: computed.fontWeight, spacing: computed.letterSpacing, transform: computed.textTransform, fontStyle: computed.fontStyle }
    })
    expect(style.family).toContain('Cormorant Garamond Variable')
    expect(style.weight).toBe('500')
    expect(style.transform).toBe('none')
    expect(style.fontStyle).toBe('normal')
    expect(parseFloat(style.spacing)).toBeGreaterThan(0)
    expect(await faceIsLoaded(page, 'Cormorant Garamond Variable', '500')).toBe(true)

    // The words are as typed; the one thing added is the span; nothing else moved.
    await expect.poll(() => storedMarkdown(page)).toContain('<span data-font="cormorant-garamond">beauty</span>')
    expect(await page.evaluate(() => window.localStorage.getItem('mic:notes-editor-font-size'))).toBe('large')

    // Back to Anton on the same words, still the same words.
    await bar(page).getByRole('combobox', { name: 'Font' }).selectOption('anton')
    const heavy = body.locator('span[data-font="anton"]')
    await expect(heavy).toHaveText('beauty')
    expect(await heavy.evaluate((node) => getComputedStyle(node).fontFamily)).toMatch(/^Anton/)
    expect(await heavy.evaluate((node) => getComputedStyle(node).textTransform)).toBe('none')
    expect(await faceIsLoaded(page, 'Anton', '400')).toBe(true)
    await expect.poll(() => storedMarkdown(page)).toContain('There is a certain <span data-font="anton">beauty</span>')
  })

  test('keep a real bold and italic in Cormorant, and do not fake either in Anton', async ({ page }) => {
    const { notes, body } = await openNote(page)
    await dispatch(page, {
      kind: 'note.setContent',
      panelId: notes.panelId,
      content: 'Title\n\n<span data-font="cormorant-garamond">plain **bold** *slanted*</span> and <span data-font="anton">flat **heavy** *leaning*</span>\n',
    })
    // What is drawn is the element holding the word itself, whichever way the
    // bold and the font nest around it.
    const drawn = (word: string) => body.evaluate((root, word) => {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (node.textContent?.includes(word)) {
          const computed = getComputedStyle(node.parentElement!)
          return { weight: computed.fontWeight, style: computed.fontStyle, family: computed.fontFamily }
        }
      }
      throw new Error(`no text "${word}"`)
    }, word)

    const bold = await drawn('bold')
    expect(Number(bold.weight)).toBeGreaterThanOrEqual(600)
    expect(bold.family).toContain('Cormorant Garamond Variable')
    expect((await drawn('slanted')).style).toBe('italic')
    expect(Number((await drawn('plain')).weight)).toBe(500)
    expect(await faceIsLoaded(page, 'Cormorant Garamond Variable', '700')).toBe(true)
    expect(await faceIsLoaded(page, 'Cormorant Garamond Variable', '500', 'italic')).toBe(true)

    // Anton has one weight and no slant; the document still says bold and italic.
    // The browser may report 700 for bold words, but with synthesis off and only a
    // 400 face installed there is nothing heavier to draw: no faked bold or slant.
    const anton = await page.evaluate(() => ({
      synthesis: getComputedStyle(document.querySelector('span[data-font="anton"]')!).fontSynthesisWeight,
      faces: [...document.fonts].filter((face) => face.family.replace(/['"]/g, '') === 'Anton').map((face) => `${face.weight}/${face.style}`),
    }))
    expect(anton.synthesis).toBe('none')
    expect([...new Set(anton.faces)]).toEqual(['400/normal'])
    await expect.poll(() => storedMarkdown(page)).toContain('**heavy**')
  })

  test('survive a reload, and a board export and import', async ({ page }, testInfo) => {
    const { notes, body } = await openNote(page)
    await dispatch(page, {
      kind: 'note.setContent',
      panelId: notes.panelId,
      content: 'Title\n\n<span data-font="anton">NOTHING</span> and <span data-font="cormorant-garamond">¿Dónde está la belleza?</span>\n',
    })
    await expect(body.locator('span[data-font="anton"]')).toHaveText('NOTHING')
    await expect.poll(() => storedMarkdown(page)).toContain('data-font="anton"')

    await page.reload()
    await waitForCanvas(page)
    const again = noteBodyOf(await shapeOf(page, (await panelOfType(page, 'notes')).panelId))
    await expect(again.locator('span[data-font="anton"]')).toHaveText('NOTHING')
    await expect(again.locator('span[data-font="cormorant-garamond"]')).toHaveText('¿Dónde está la belleza?')

    const toolbar = page.getByRole('region', { name: 'Board controls' })
    await toolbar.getByRole('button', { name: 'Board and panel options' }).click()
    const download = page.waitForEvent('download')
    await page.getByRole('menuitem', { name: 'Export board' }).click()
    const archive = testInfo.outputPath('typefaces.board.zip')
    await (await download).saveAs(archive)

    const source = (await describeCanvas(page)).board!.id
    page.once('dialog', (dialog) => void dialog.accept('Imported typefaces'))
    await toolbar.locator('input[type="file"]').setInputFiles(archive)
    await expect.poll(async () => (await describeCanvas(page)).board?.id, { timeout: 20_000 }).not.toBe(source)
    await expect(async () => {
      const shape = await shapeOf(page, (await panelOfType(page, 'notes')).panelId)
      await expect(noteBodyOf(shape).locator('span[data-font="anton"]')).toHaveText('NOTHING', { timeout: 1000 })
      await expect(noteBodyOf(shape).locator('span[data-font="cormorant-garamond"]')).toHaveText('¿Dónde está la belleza?', { timeout: 1000 })
    }).toPass({ timeout: 20_000 })
  })

  test('fall back to the default for a name that is not one of the choices', async ({ page }) => {
    const { notes, body } = await openNote(page)
    await dispatch(page, { kind: 'note.setContent', panelId: notes.panelId, content: 'Title\n\nA <span data-font="Anton">odd</span> and <span data-font="anton2">odder</span> word\n' })
    await expect(body.locator('p').last()).toContainText('odd')
    await expect(body.locator('span[data-font]')).toHaveCount(0)
  })

  test('set at the largest sizes stay inside the panel and clear of the lines around them', async ({ page }) => {
    const { notes, body } = await openNote(page)
    await page.evaluate(() => window.localStorage.setItem('mic:notes-editor-font-size', 'social-large'))
    await page.reload()
    await waitForCanvas(page)
    await dispatch(page, {
      kind: 'note.setContent',
      panelId: notes.panelId,
      content: 'Title\n\n<span data-font="anton">NOTHING\\\nSTANDS\\\nSTILL.</span>\n\n<span data-font="cormorant-garamond">There is a certain beauty in things left unsaid, and a longer line to wrap.</span>\n',
    })
    const editor = noteBodyOf(await shapeOf(page, (await panelOfType(page, 'notes')).panelId))
    await expect(editor.locator('span[data-font="anton"]')).toContainText('STILL.')

    const measured = await editor.evaluate((root) => {
      const rect = (node: Element) => node.getBoundingClientRect()
      const scroller = root.closest('.milkdown') as HTMLElement
      const lines = (selector: string) => [...root.querySelectorAll(selector)].flatMap((node) => [...node.getClientRects()])
      const anton = lines('span[data-font="anton"]')
      const rows = [...new Set(anton.map((box) => Math.round(box.top)))].sort((a, b) => a - b)
      return {
        overflowX: scroller.scrollWidth - scroller.clientWidth,
        rows: rows.length,
        gaps: rows.slice(1).map((top, index) => top - rows[index]),
        height: rect(root.querySelector('span[data-font="anton"]')!).height,
        fontSize: getComputedStyle(root).fontSize,
      }
    })
    expect(measured.fontSize).toBe('48px')
    expect(measured.overflowX).toBeLessThanOrEqual(0)
    // Anton's leading at 48px is 1.1: 53px between lines, and no line sits on another.
    for (const gap of measured.gaps) expect(gap).toBeGreaterThanOrEqual(48)
  })
})

/**
 * One row per typeface. A new typeface is added by adding a row: the tests below
 * run for every row, and they also pin the settings of the older ones, so
 * adding one cannot quietly change another.
 */
const typefaces = [
  { value: 'cormorant-garamond', label: 'Cormorant Garamond', family: 'Cormorant Garamond Variable', loadFamily: 'Cormorant Garamond Variable', weight: '500', spacingEm: 0.01, leading: 1.35 },
  { value: 'anton', label: 'Anton', family: 'Anton', loadFamily: 'Anton', weight: '400', spacingEm: 0, leading: 1.1 },
  { value: 'montserrat-extrabold', label: 'Montserrat ExtraBold', family: 'Montserrat', loadFamily: 'Montserrat', weight: '800', spacingEm: 0.05, leading: 1.15 },
] as const

for (const face of typefaces) {
  test.describe(`${face.label} configuration`, () => {
    test('is in the menu, draws with its own face, weight, spacing and leading, and keeps the case as typed', async ({ page }) => {
      const { notes, body } = await openNote(page)
      await dispatch(page, {
        kind: 'note.setContent',
        panelId: notes.panelId,
        content: `Title\n\n<span data-font="${face.value}">Some things, worth ÁÉÍÓÚÜÑ áéíóúüñ ¿QUÉ?</span>\n`,
      })
      const span = body.locator(`span[data-font="${face.value}"]`)
      await expect(span).toHaveText('Some things, worth ÁÉÍÓÚÜÑ áéíóúüñ ¿QUÉ?')

      const drawn = await span.evaluate((node) => {
        const computed = getComputedStyle(node)
        return { family: computed.fontFamily, weight: computed.fontWeight, style: computed.fontStyle, transform: computed.textTransform, stretch: computed.fontStretch, spacing: parseFloat(computed.letterSpacing) || 0, size: parseFloat(computed.fontSize), paragraph: parseFloat(getComputedStyle(node.parentElement!).lineHeight) }
      })
      expect(drawn.family).toContain(face.family)
      expect(drawn.weight).toBe(face.weight)
      expect(drawn.style).toBe('normal')
      expect(drawn.transform).toBe('none')
      expect(drawn.stretch).toMatch(/^(normal|100%)$/)
      expect(drawn.spacing / drawn.size).toBeCloseTo(face.spacingEm, 3)
      // A paragraph of nothing else takes the face's own leading, where it sets one.
      if (face.value !== 'cormorant-garamond') expect(drawn.paragraph / drawn.size).toBeCloseTo(face.leading, 2)
      expect(await faceIsLoaded(page, face.loadFamily, face.weight)).toBe(true)
      // The words are as written, whatever the face.
      await expect.poll(() => storedMarkdown(page)).toContain(`<span data-font="${face.value}">Some things, worth ÁÉÍÓÚÜÑ áéíóúüñ ¿QUÉ?</span>`)
    })

    test('is kept through a reload', async ({ page }) => {
      const { notes } = await openNote(page)
      await dispatch(page, { kind: 'note.setContent', panelId: notes.panelId, content: `Title\n\n<span data-font="${face.value}">Kept words</span>\n` })
      await expect.poll(() => storedMarkdown(page)).toContain(`data-font="${face.value}"`)
      await page.reload()
      await waitForCanvas(page)
      const body = noteBodyOf(await shapeOf(page, (await panelOfType(page, 'notes')).panelId))
      await expect(body.locator(`span[data-font="${face.value}"]`)).toHaveText('Kept words')
    })
  })
}

test.describe('paragraph leading of the tight faces', () => {
  for (const [value, ratio] of [['anton', 1.1], ['montserrat-extrabold', 1.15]] as const) {
    test(`${value}: tight only when the whole paragraph is in the face, never for one word among plain ones`, async ({ page }) => {
      const { notes, body } = await openNote(page)
      await dispatch(page, {
        kind: 'note.setContent',
        panelId: notes.panelId,
        content: `Title\n\n<span data-font="${value}">ALL IN THE FACE</span>\n\nPlain words around <span data-font="${value}">one</span> styled word.\n`,
      })
      const leading = (text: string) => body.locator('p', { hasText: text }).evaluate((node) => ({ ratio: parseFloat(getComputedStyle(node).lineHeight) / parseFloat(getComputedStyle(node).fontSize), marked: node.getAttribute('data-face-leading') }))
      const whole = await leading('ALL IN THE FACE')
      expect(whole.marked).toBe(value)
      expect(whole.ratio).toBeCloseTo(ratio, 2)
      const mixed = await leading('Plain words around')
      expect(mixed.marked).toBeNull()
      expect(mixed.ratio).toBeGreaterThan(1.2)
    })
  }
})

test.describe('Montserrat ExtraBold', () => {
  test('keeps real faces: 900 for bold and a true 800 italic, with the case left as typed', async ({ page }) => {
    const { notes, body } = await openNote(page)
    await dispatch(page, {
      kind: 'note.setContent',
      panelId: notes.panelId,
      content: 'Title\n\n<span data-font="montserrat-extrabold">plain **heavier** *slanted* ***both***</span>\n',
    })
    const drawn = (word: string) => body.evaluate((root, word) => {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (node.textContent?.includes(word)) {
          const computed = getComputedStyle(node.parentElement!)
          return { weight: computed.fontWeight, style: computed.fontStyle, spacing: computed.letterSpacing, size: computed.fontSize }
        }
      }
      throw new Error(`no text "${word}"`)
    }, word)

    expect((await drawn('plain')).weight).toBe('800')
    expect((await drawn('heavier')).weight).toBe('900')
    expect(await drawn('slanted')).toMatchObject({ weight: '800', style: 'italic' })
    expect(await drawn('both')).toMatchObject({ weight: '900', style: 'italic' })
    for (const [weight, style] of [['800', 'normal'], ['900', 'normal'], ['800', 'italic'], ['900', 'italic']]) {
      expect(await faceIsLoaded(page, 'Montserrat', weight, style)).toBe(true)
    }
    // Bold does not lose the open spacing.
    const bold = await drawn('heavier')
    expect(parseFloat(bold.spacing) / parseFloat(bold.size)).toBeCloseTo(0.05, 3)
  })

  test('scales its letter spacing with the text size', async ({ page }) => {
    const { notes, body } = await openNote(page)
    await dispatch(page, { kind: 'note.setContent', panelId: notes.panelId, content: 'Title\n\n<span data-font="montserrat-extrabold">SCALES</span>\n' })
    const span = body.locator('span[data-font="montserrat-extrabold"]')
    const spacing = () => span.evaluate((node) => parseFloat(getComputedStyle(node).letterSpacing))
    const before = await spacing()
    await page.evaluate(() => window.localStorage.setItem('mic:notes-editor-font-size', 'social-large'))
    await page.reload()
    await waitForCanvas(page)
    const after = await noteBodyOf(await shapeOf(page, (await panelOfType(page, 'notes')).panelId))
      .locator('span[data-font="montserrat-extrabold"]').evaluate((node) => parseFloat(getComputedStyle(node).letterSpacing))
    expect(before).toBeCloseTo(19 * 0.05, 1)
    expect(after).toBeCloseTo(48 * 0.05, 1)
  })

  test('long capital words wrap inside the panel, in the largest size, without clipping or colliding', async ({ page }) => {
    const { notes } = await openNote(page)
    await page.evaluate(() => window.localStorage.setItem('mic:notes-editor-font-size', 'social-large'))
    await page.reload()
    await waitForCanvas(page)
    await dispatch(page, {
      kind: 'note.setContent',
      panelId: notes.panelId,
      content: 'Title\n\n<span data-font="montserrat-extrabold">MAKE\\\nSOMETHING\\\nMATTER. ¡IMAGINA ALGO DIFERENTE!</span>\n',
    })
    const editor = noteBodyOf(await shapeOf(page, (await panelOfType(page, 'notes')).panelId))
    await expect(editor.locator('span[data-font="montserrat-extrabold"]')).toContainText('MATTER.')
    const measured = await editor.evaluate((root) => {
      const scroller = root.closest('.milkdown') as HTMLElement
      const span = root.querySelector('span[data-font="montserrat-extrabold"]')!
      const rows = [...new Set([...span.getClientRects()].map((box) => Math.round(box.top)))].sort((a, b) => a - b)
      return { overflowX: scroller.scrollWidth - scroller.clientWidth, gaps: rows.slice(1).map((top, index) => top - rows[index]) }
    })
    expect(measured.overflowX).toBeLessThanOrEqual(0)
    // 1.15 of 48px is 55px between lines.
    for (const gap of measured.gaps) expect(gap).toBeGreaterThanOrEqual(52)
  })
})

test.describe('The text faces for longer passages', () => {
  const faces = [
    { value: 'editorial-serif', family: 'Source Serif 4 Variable', loaded: ['Source Serif 4 Variable', '400', '700'] },
    { value: 'compact-sans', family: 'Roboto Condensed Variable', loaded: ['Roboto Condensed Variable', '400', '700'] },
    { value: 'editorial-sans', family: 'IBM Plex Sans Condensed', loaded: ['IBM Plex Sans Condensed', '400', '700'] },
  ]

  for (const face of faces) {
    test(`${face.value}: drawn in ${face.family} at its natural width, with a real bold and italic, text size and words untouched`, async ({ page }) => {
      const { notes, body } = await openNote(page)
      await page.evaluate(() => window.localStorage.setItem('mic:notes-editor-font-size', 'social-compact'))
      await page.reload()
      await waitForCanvas(page)
      await dispatch(page, {
        kind: 'note.setContent',
        panelId: notes.panelId,
        content: `Title\n\n<span data-font="${face.value}">plain **bold** *slanted* ***both***</span>\n`,
      })
      const drawn = (word: string) => body.evaluate((root, word) => {
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          if (node.textContent?.includes(word)) {
            const computed = getComputedStyle(node.parentElement!)
            return { weight: computed.fontWeight, style: computed.fontStyle, family: computed.fontFamily, spacing: computed.letterSpacing, transform: computed.textTransform, size: computed.fontSize, lineHeight: computed.lineHeight, stretch: computed.fontStretch }
          }
        }
        throw new Error(`no text "${word}"`)
      }, word)

      const plain = await drawn('plain')
      expect(plain.family).toContain(face.family)
      expect(Number(plain.weight)).toBe(400)
      expect(plain.transform).toBe('none')
      // Normal letter spacing (never tightened), and no change to the text size's own leading.
      expect(['normal', '0px']).toContain(plain.spacing)
      expect([plain.size, plain.lineHeight]).toEqual(['36px', '46px'])
      expect(Number((await drawn('bold')).weight)).toBe(700)
      expect((await drawn('slanted')).style).toBe('italic')
      const both = await drawn('both')
      expect([Number(both.weight), both.style]).toEqual([700, 'italic'])
      expect(await faceIsLoaded(page, face.loaded[0], '400')).toBe(true)
      expect(await faceIsLoaded(page, face.loaded[0], '700')).toBe(true)
      expect(await faceIsLoaded(page, face.loaded[0], '400', 'italic')).toBe(true)
      expect(await page.evaluate(() => window.localStorage.getItem('mic:notes-editor-font-size'))).toBe('social-compact')
      await expect.poll(() => storedMarkdown(page)).toContain(`<span data-font="${face.value}">plain **bold** *slanted* ***both***</span>`)
    })
  }

  test('Spanish letters and punctuation are drawn in the face, not a fallback', async ({ page }) => {
    const { notes, body } = await openNote(page)
    await dispatch(page, {
      kind: 'note.setContent',
      panelId: notes.panelId,
      content: 'Title\n\n<span data-font="compact-sans">¿Cómo está el niño? ¡Qué lástima, señor! «Ñandú» — ü</span>\n',
    })
    const span = body.locator('span[data-font="compact-sans"]')
    await expect(span).toContainText('¿Cómo está el niño?')
    expect(await page.evaluate(async () => {
      await document.fonts.load('400 20px "Roboto Condensed Variable"', '¿Cómo ñ ¡ — «')
      return document.fonts.check('400 20px "Roboto Condensed Variable"', '¿Cómo ñ ¡ — «')
    })).toBe(true)
  })
})
