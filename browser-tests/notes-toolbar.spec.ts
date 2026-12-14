import { expect, test, type Locator, type Page } from '@playwright/test'
import { describeCanvas, dispatch, expectCanvasSaved, noteBodyOf, openApp, openWithTools, panelOfType, readStorage, shapeOf, waitForCanvas } from './helpers'

/**
 * The writing tools above the note: asked for from the panel's menu, and
 * then showing everything they can do rather than hiding half of it behind
 * another button. Right-clicking and typing a slash still reach the same
 * commands; these specs are about the route that needs no telling.
 */
test.describe('the writing tools', () => {
  test('are off until the panel menu is asked for them, and stay off after a reload', async ({ page }) => {
    await openApp(page)
    const notes = await panelOfType(page, 'notes')
    const shape = await shapeOf(page, notes.panelId)
    const bar = page.getByRole('toolbar', { name: 'Writing tools' })
    await expect(bar).toBeHidden()

    await shape.getByRole('button', { name: 'Writing panel actions' }).click()
    const item = page.getByRole('menuitemcheckbox', { name: 'Show formatting tools' })
    await expect(item).toHaveAttribute('aria-checked', 'false')
    await item.click()
    await expect(bar).toBeVisible()

    // The choice is the writer's and it is kept.
    await page.reload()
    await waitForCanvas(page)
    await expect(page.getByRole('toolbar', { name: 'Writing tools' })).toBeVisible()

    const again = await shapeOf(page, notes.panelId)
    await again.getByRole('button', { name: 'Writing panel actions' }).click()
    const shown = page.getByRole('menuitemcheckbox', { name: 'Show formatting tools' })
    await expect(shown).toHaveAttribute('aria-checked', 'true')
    await shown.click()
    await expect(page.getByRole('toolbar', { name: 'Writing tools' })).toBeHidden()
  })

  test('the panel menu is grouped by what each action is about, and the two deletes are in different groups', async ({ page }) => {
    await openApp(page)
    const shape = await shapeOf(page, (await panelOfType(page, 'notes')).panelId)
    await shape.getByRole('button', { name: 'Writing panel actions' }).click()
    const menu = page.getByRole('menu', { name: 'Writing panel actions' })
    const groups = menu.locator('.card-header-menu-section')
    await expect(groups).toHaveCount(3)
    await expect(groups.nth(0)).toHaveAttribute('aria-label', 'Note')
    await expect(groups.nth(1)).toHaveAttribute('aria-label', 'View')
    await expect(groups.nth(2)).toHaveAttribute('aria-label', 'Panel')
    await expect(groups.nth(0).getByRole('menuitem').last()).toHaveText('Delete note')
    await expect(groups.nth(2).getByRole('menuitem').last()).toHaveText('Delete panel')

    // Text size and paper are one line each, not one line per value.
    await expect(groups.nth(1).getByRole('group', { name: 'Text size' }).getByRole('menuitemradio')).toHaveCount(7)
    await expect(groups.nth(1).getByRole('group', { name: 'Paper' }).getByRole('menuitemradio')).toHaveCount(3)
    await groups.nth(1).getByRole('menuitemradio', { name: 'Paper: Wide' }).click()
    await expect(menu).toBeVisible()
    await expect(groups.nth(1).getByRole('menuitemradio', { name: 'Paper: Wide' })).toHaveAttribute('aria-checked', 'true')
  })

  test('say what the line is, and give a way back out of a list', async ({ page }) => {
    const { body, bar } = await openWithTools(page)
    const style = bar.getByRole('combobox', { name: 'Style of this line' })

    await body.click()
    await page.keyboard.type('- one')
    await page.keyboard.press('Enter')
    await page.keyboard.type('two')
    await expect(style).toHaveValue('bullets')

    // The thing the editor had no route to: ordinary writing after a list,
    // without knowing that Enter on an empty bullet is the way out.
    await style.selectOption('text')
    await expect(style).toHaveValue('text')
    await page.keyboard.type(' and more')
    await expect(body.locator('ul li')).toHaveCount(1)
    await expect(body.locator('p').last()).toHaveText('two and more')

    // And the same menu makes a heading, and says so.
    await style.selectOption('h2')
    await expect(style).toHaveValue('h2')
    await expect(body.locator('h2')).toHaveText('two and more')

    const { board } = await describeCanvas(page)
    await expect.poll(async () => (await readStorage(page, board!.id)).notes[0]?.content)
      .toBe('* one\n\n## two and more\n')
  })

  test('mark words, and say when a mark is on', async ({ page }) => {
    const { body, bar } = await openWithTools(page)
    await body.click()
    await page.keyboard.type('mark these words')
    await page.keyboard.press('Control+a')

    await expect(bar.getByRole('button', { name: 'Bold' })).toHaveAttribute('aria-pressed', 'false')
    await bar.getByRole('button', { name: 'Bold' }).click()
    await expect(body.locator('strong')).toHaveText('mark these words')
    await expect(bar.getByRole('button', { name: 'Bold' })).toHaveAttribute('aria-pressed', 'true')

    await bar.getByRole('button', { name: 'Underline' }).click()
    await expect(body.locator('u')).toHaveText('mark these words')

    const { board } = await describeCanvas(page)
    await expect.poll(async () => (await readStorage(page, board!.id)).notes[0]?.content)
      .toBe('**<u>mark these words</u>**\n')
  })

  test('place a divider without covering the writing to do it', async ({ page }) => {
    const { body, bar } = await openWithTools(page)
    await body.click()
    await page.keyboard.type('Before it')

    // Nothing opens: the button does the thing it names.
    await bar.getByRole('button', { name: 'Divider' }).click()
    await expect(page.getByRole('listbox', { name: 'Insert' })).toBeHidden()
    await expect(body.locator('hr')).toHaveCount(1)

    // The rule goes between the lines: splitting one would leave the
    // remainder as an empty paragraph, which Markdown can only write as a
    // stray `<br />`.
    const { board } = await describeCanvas(page)
    await expect.poll(async () => (await readStorage(page, board!.id)).notes[0]?.content).toContain('Before it\n\n***')
    expect((await readStorage(page, board!.id)).notes[0]?.content).not.toContain('<br />')
  })

  test('open the emoji list at the caret, and leave nothing behind on Escape', async ({ page }) => {
    const { body, bar } = await openWithTools(page)
    const menu = page.getByRole('listbox', { name: 'Insert' })
    await body.click()
    // Mid-sentence, where a typed colon would not have been read as one.
    await page.keyboard.type('Ready')

    await bar.getByRole('button', { name: 'Emoji' }).click()
    await expect(menu).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(menu).toBeHidden()
    const { board } = await describeCanvas(page)
    await expect.poll(async () => (await readStorage(page, board!.id)).notes[0]?.content).toBe('Ready\n')

    // And chosen from, it puts the character in and takes the trigger out --
    // including the space the button had to type for the trigger to be read
    // as one, so the emoji lands exactly where the caret was and the button
    // adds nothing the writer did not ask for.
    await bar.getByRole('button', { name: 'Emoji' }).click()
    await expect(menu).toBeVisible()
    await page.keyboard.type('tick')
    await menu.getByRole('option', { name: 'Done' }).click()
    await expect.poll(async () => (await readStorage(page, board!.id)).notes[0]?.content).toBe('Ready✅\n')
  })

  test('a picture can be pulled to a width, which only then costs the plain Markdown', async ({ page }) => {
    const { body, bar } = await openWithTools(page)
    await body.click()
    const chooser = page.waitForEvent('filechooser')
    await bar.getByRole('button', { name: 'Picture' }).click()
    await (await chooser).setFiles(PNG_FIXTURE)

    const picture = body.locator('.notes-image img')
    await expect(picture).toHaveCount(1)
    // Left alone it is an ordinary Markdown picture: Markdown has no width,
    // so one is only written when there is a width to write.
    const { board } = await describeCanvas(page)
    await expect.poll(async () => (await readStorage(page, board!.id)).notes[0]?.content).toContain('![dot](data:image/png')

    // A picture with a paragraph to itself sits in the middle of the page,
    // with a handle on each side.
    await expect(body.locator('p.notes-picture-alone .notes-image')).toHaveCount(1)
    await picture.hover()
    await expect(body.locator('.notes-image-handle.is-left')).toBeVisible()

    const grip = (await body.locator('.notes-image-handle.is-right').boundingBox())!
    await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2)
    await page.mouse.down()
    await page.mouse.move(grip.x + 200, grip.y + grip.height / 2, { steps: 8 })
    await page.mouse.up()

    // Wider than it was, and now carried as the one form that can hold a
    // size -- as a share of the page, so it follows the paper's width.
    await expect.poll(async () => Math.round((await picture.boundingBox())!.width)).toBeGreaterThan(120)
    await expect.poll(async () => (await readStorage(page, board!.id)).notes[0]?.content)
      .toMatch(/<img src="data:image\/png[^"]*" alt="dot" width="\d+%" \/>/)

    // And it comes back that size, which is the whole point of the tag.
    const pulled = Math.round((await picture.boundingBox())!.width)
    await page.reload()
    await waitForCanvas(page)
    const again = noteBodyOf(await shapeOf(page, (await panelOfType(page, 'notes')).panelId))
    await expect.poll(async () => Math.round((await again.locator('.notes-image img').boundingBox())!.width)).toBe(pulled)
  })

  test('a click on the width handle that does not move leaves the picture as it was, and a drag follows the pointer, at any canvas zoom', async ({ page }) => {
    const { body, bar } = await openWithTools(page)
    await body.click()
    const chooser = page.waitForEvent('filechooser')
    await bar.getByRole('button', { name: 'Picture' }).click()
    await (await chooser).setFiles(PNG_FIXTURE)
    const picture = body.locator('.notes-image img:not(.ProseMirror-separator)')
    await expect(picture).toHaveCount(1)
    const { board } = await describeCanvas(page)
    await expect.poll(async () => (await readStorage(page, board!.id)).notes[0]?.content).toContain('![dot](data:image/png')

    // The canvas draws the panel smaller than its own size. Measuring the
    // picture as drawn once made a plain click save that smaller width.
    const own = await picture.evaluate((image) => (image as HTMLImageElement).offsetWidth)
    const drawn = (await picture.boundingBox())!.width
    expect(drawn).toBeLessThan(own)

    const grip = body.locator('.notes-image-handle.is-right')
    await picture.hover()
    await grip.click()
    await grip.click()
    await expect(picture).not.toHaveAttribute('width')
    expect(await picture.evaluate((image) => (image as HTMLImageElement).offsetWidth)).toBe(own)
    expect((await readStorage(page, board!.id)).notes[0]?.content).not.toContain('<img')

    // A drag keeps the edge under the pointer, whatever the zoom. The
    // picture is centred, so both edges move; the width is kept in whole
    // percentages of the column, so the edge lands within one of them.
    const column = await picture.evaluate((image) => image.closest('p')!.getBoundingClientRect().width)
    const box = (await grip.boundingBox())!
    const before = (await picture.boundingBox())!
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    await page.mouse.down()
    await page.mouse.move(box.x + box.width / 2 + 60, box.y + box.height / 2, { steps: 6 })
    await page.mouse.up()
    await expect.poll(async () => {
      const after = (await picture.boundingBox())!
      return Math.abs(after.x + after.width - (before.x + before.width) - 60)
    }).toBeLessThanOrEqual(column / 100)
    await expect.poll(async () => {
      const after = (await picture.boundingBox())!
      return Math.abs(before.x - after.x - 60)
    }).toBeLessThanOrEqual(column / 100)
  })

  test('a picture in a line of words stays in the line, with a handle on its right only', async ({ page }) => {
    const { body, bar } = await openWithTools(page)
    await body.click()
    await page.keyboard.type('Before ')
    const chooser = page.waitForEvent('filechooser')
    await bar.getByRole('button', { name: 'Picture' }).click()
    await (await chooser).setFiles(PNG_FIXTURE)
    const picture = body.locator('.notes-image img:not(.ProseMirror-separator)')
    await expect(picture).toHaveCount(1)
    await expect(body.locator('p.notes-picture-alone')).toHaveCount(0)
    await picture.hover()
    await expect(body.locator('.notes-image-handle.is-right')).toBeVisible()
    await expect(body.locator('.notes-image-handle.is-left')).toBeHidden()
  })

  test('a picture belongs to the note, not to the canvas underneath it', async ({ page }) => {
    const { body, bar } = await openWithTools(page)
    await body.click()
    const chooser = page.waitForEvent('filechooser')
    await bar.getByRole('button', { name: 'Picture' }).click()
    await (await chooser).setFiles(PNG_FIXTURE)
    const picture = body.locator('.notes-image img')
    await expect(picture).toHaveCount(1)
    const box = (await picture.boundingBox())!
    const middle = { x: box.x + box.width / 2, y: box.y + box.height / 2 }

    // Clicking it picks it, which is also what puts the handle on show: the
    // handle was all but impossible to find when it appeared only while the
    // pointer happened to be on the few pixels of it.
    await page.mouse.click(middle.x, middle.y)
    await expect(body.locator('.notes-image.is-selected')).toHaveCount(1)
    await page.mouse.move(20, 20)
    await expect(body.locator('.notes-image-handle.is-right')).toHaveCSS('opacity', '1')

    // Right-clicking it asks the note, not the canvas. A picture is drawn by
    // the editor with `contenteditable="false"`, so the test for "this is
    // the editor's" cannot be the editable flag on the element itself.
    await page.mouse.click(middle.x, middle.y, { button: 'right' })
    await expect(page.getByRole('toolbar', { name: 'Formatting' })).toBeVisible()
    await expect(page.locator('.tlui-menu')).toHaveCount(0)
  })

  test('place a picture from a file, which the note then carries itself', async ({ page }) => {
    const { body, bar } = await openWithTools(page)
    await body.click()

    const chooser = page.waitForEvent('filechooser')
    await bar.getByRole('button', { name: 'Picture' }).click()
    await (await chooser).setFiles(PNG_FIXTURE)

    // Not plain `img`: ProseMirror keeps a separator image of its own beside
    // an inline node, which is none of the note's business.
    const picture = body.locator('img:not(.ProseMirror-separator)')
    await expect(picture).toHaveCount(1)
    // Kept inside the note, not as a link to a file that would be gone on
    // the next visit, so it survives a reload.
    expect(await picture.getAttribute('src')).toContain('data:image/png;base64,')

    // Waited for rather than raced: the note is saved a board after the
    // edit, and a reload before that would be testing the browser's timing
    // rather than whether the picture is part of the note.
    const { board } = await describeCanvas(page)
    await expect.poll(async () => (await readStorage(page, board!.id)).notes[0]?.content)
      .toContain('![dot](data:image/png;base64,')
    await page.reload()
    await waitForCanvas(page)
    const again = noteBodyOf(await shapeOf(page, (await panelOfType(page, 'notes')).panelId))
    await expect(again.locator('img:not(.ProseMirror-separator)')).toHaveCount(1)
  })
})

test.describe('the writing tools on the page', () => {
  test('sit centred over the writing and keep one shape at every text size', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 820 })
    const { body } = await openWithTools(page)
    await body.click()
    await page.keyboard.type('A line of writing to measure the column by.')
    const shape = await shapeOf(page, (await panelOfType(page, 'notes')).panelId)
    await shape.getByRole('button', { name: 'Writing panel actions' }).click()
    await page.getByRole('menuitem', { name: 'Expand panel to full screen' }).click()
    await expect(page.locator('.canvas-panel-shell.is-full-screen')).toHaveCount(1)

    const shapeOfBar = () => page.evaluate(() => {
      const bar = document.querySelector('.notes-writing-toolbar')!.getBoundingClientRect()
      const page = document.querySelector('.notes-editor-content')!.getBoundingClientRect()
      const buttons = Array.from(document.querySelectorAll('.notes-writing-toolbar .notes-formatting-button'))
        .map((button) => button.getBoundingClientRect())
      return {
        offsetFromCentre: Math.round(bar.x + bar.width / 2 - (page.x + page.width / 2)),
        width: Math.round(bar.width),
        rows: new Set(buttons.map((button) => Math.round(button.y))).size,
      }
    })

    const small = await measured(page, shapeOfBar)
    await setTextSize(page, shape, 'Extra large')
    const large = await measured(page, shapeOfBar)

    // The column grows with the text; the tools do not. Spread across it
    // instead, the gaps between them grew too, which at the larger sizes
    // left the icons looking scattered rather than placed.
    expect(Math.abs(small.offsetFromCentre)).toBeLessThanOrEqual(1)
    expect(Math.abs(large.offsetFromCentre)).toBeLessThanOrEqual(1)
    expect(large.width).toBe(small.width)
    // And they stay on one row: three tools dropping to a second line inside
    // the frame reads as a mistake.
    expect(small.rows).toBe(1)
    expect(large.rows).toBe(1)
  })

  test('the right-click bar stays on one row at 1280 wide, even with the widest choices showing', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 820 })
    await openApp(page)
    await page.evaluate(() => window.localStorage.setItem('mic:notes-editor-font-size', 'social-compact'))
    await page.reload()
    await waitForCanvas(page)
    const body = noteBodyOf(await shapeOf(page, (await panelOfType(page, 'notes')).panelId))
    await body.click()
    await page.keyboard.type('Some words here')
    await page.keyboard.press('Shift+ArrowLeft')
    await body.locator('p', { hasText: 'Some words' }).dispatchEvent('contextmenu')
    const bar = page.getByRole('toolbar', { name: 'Formatting' })
    const rows = () => bar.evaluate((el) => new Set([...el.querySelectorAll('button, select')].map((e) => Math.round(e.getBoundingClientRect().y))).size)
    expect(await rows()).toBe(1)
    // The menus are the same size as the words beside them.
    const sizes = await bar.evaluate((el) => ({
      menus: [...el.querySelectorAll('select')].map((e) => getComputedStyle(e).fontSize),
      worded: getComputedStyle(el.querySelector('.is-worded')!).fontSize,
    }))
    expect(new Set([...sizes.menus, sizes.worded]).size).toBe(1)
    // The closed Font menu is as narrow as its choice; the open list is
    // drawn wider (not measurable from the page, see the screenshots in the report).
    const fontMenu = bar.getByRole('combobox', { name: 'Font' })
    expect((await fontMenu.boundingBox())!.width).toBeLessThan(150)
    // The longest Font name, and a colour, on top of the longest size name.
    await bar.getByRole('combobox', { name: 'Font' }).selectOption('montserrat-extrabold')
    await bar.getByRole('combobox', { name: 'Text colour' }).selectOption({ index: 1 })
    expect(await rows()).toBe(1)
  })

  test('stay centred over the editor when there is no column to follow', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 820 })
    const { body } = await openWithTools(page)
    const notes = await panelOfType(page, 'notes')
    await body.click()
    await page.keyboard.type('A line of writing.')
    // Larger than its default but not full screen.
    await dispatch(page, { kind: 'panel.resize', panelId: notes.panelId, w: 820, h: 560 })

    await expect.poll(async () => page.evaluate(() => {
      const middle = (selector: string) => {
        const rect = document.querySelector(selector)!.getBoundingClientRect()
        return rect.x + rect.width / 2
      }
      return Math.abs(middle('.notes-writing-toolbar') - middle('.notes-editor')) <= 1
    })).toBe(true)
  })

  /*
   * Two tests stood here, for a wheel over the note's title scrolling the
   * note: one in an ordinary panel, one at full screen. The title was the
   * only thing sitting beside the editor's scroll box rather than inside
   * it, and it is now the note's first line, inside the box like every
   * other line. There is no longer a region for the wheel to land on that
   * the tests could cover, so they are gone rather than retargeted at
   * something they were not about.
   *
   * The panel's scroll fallback itself is untouched. Whether it still earns
   * its place with no title beside the editor is worth settling when the
   * first line becomes a constrained title block.
   */
  test('a wheel on the panel frame is still the canvas’s', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 820 })
    const notes = await aNoteWorthScrolling(page)
    const shape = await shapeOf(page, notes.panelId)

    // The header is frame, not content: a drag there moves the panel and a
    // wheel there belongs to the canvas, the same as before.
    const header = (await shape.locator('.card-header').boundingBox())!
    const before = { scroll: await noteScrollTop(page), camera: await cameraOf(page) }
    await page.mouse.move(header.x + header.width / 2, header.y + header.height / 2)
    await page.mouse.wheel(0, -200)
    await expect.poll(() => cameraOf(page)).not.toBe(before.camera)
    expect(await noteScrollTop(page)).toBe(before.scroll)
  })
})

/** A note long enough that there is something to scroll, with the tools on. */
async function aNoteWorthScrolling(page: Page) {
  const { body } = await openWithTools(page)
  const notes = await panelOfType(page, 'notes')
  await body.click()
  for (let line = 0; line < 50; line++) {
    await page.keyboard.type(`line ${line}`)
    await page.keyboard.press('Enter')
  }
  return notes
}

function noteScrollTop(page: Page) {
  return page.evaluate(() => Math.round((document.querySelector('.notes-editor .milkdown') as HTMLElement).scrollTop))
}

function cameraOf(page: Page) {
  return page.evaluate(() => document.querySelector<HTMLElement>('.tl-html-layer')?.style.transform ?? '')
}

test.describe('the empty note', () => {
  test('invites writing with one short line', async ({ page }) => {
    await openApp(page)
    const notes = await panelOfType(page, 'notes')
    const body = noteBodyOf(await shapeOf(page, notes.panelId))
    await expect(body.locator('.is-empty')).toHaveAttribute('data-placeholder', 'Start writing to find the words')
  })
})

test.describe('a panel left at full screen', () => {
  test('is still at full screen after a reload', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 820 })
    await openApp(page)
    const notes = await panelOfType(page, 'notes')
    const shape = await shapeOf(page, notes.panelId)
    await shape.getByRole('button', { name: 'Writing panel actions' }).click()
    await page.getByRole('menuitem', { name: 'Expand panel to full screen' }).click()
    await expect(page.locator('.canvas-panel-shell.is-full-screen')).toHaveCount(1)
    const before = await look(page)
    // Saves are debounced, and the point here is what a saved board comes back
    // as, not a reload racing the save of the panel coming to the front.
    await expectCanvasSaved(page)

    await page.reload()
    await waitForCanvas(page)
    // The geometry came back with the document on its own; what had to be
    // remembered is that the geometry is a full-screen one, and everything
    // the treatment does follows from that.
    await expect.poll(() => look(page)).toEqual(before)

    // And leaving it still puts the panel back where it was, which means the
    // size it had before expanding was remembered too.
    const reopened = await shapeOf(page, notes.panelId)
    await reopened.getByRole('button', { name: 'Writing panel actions' }).click()
    await page.getByRole('menuitem', { name: 'Restore previous panel size' }).click()
    await expect(page.locator('.canvas-panel-shell.is-full-screen')).toHaveCount(0)
    await expect.poll(async () => {
      const panel = (await describeCanvas(page)).panels.find((one) => one.panelId === notes.panelId)!
      return [Math.round(panel.w), Math.round(panel.h)]
    }).toEqual([Math.round(notes.w), Math.round(notes.h)])
  })
})

/** Read once the value has stopped changing, so a measurement is of a settled layout. */
async function measured<T>(page: Page, read: () => Promise<T>): Promise<T> {
  let last: T | undefined
  await expect.poll(async () => {
    const next = await read()
    const same = JSON.stringify(next) === JSON.stringify(last)
    last = next
    return same
  }).toBe(true)
  return last!
}

async function setTextSize(page: Page, shape: Locator, label: string) {
  const menuButton = shape.getByRole('button', { name: 'Writing panel actions' })
  await menuButton.click()
  await page.getByRole('menuitemradio', { name: label, exact: true }).click()
  // A size leaves the menu open, so it can be compared with the next one.
  await menuButton.click()
  await expect(page.getByRole('menu', { name: 'Writing panel actions' })).toHaveCount(0)
}

function look(page: Page) {
  return page.evaluate(() => ({
    expanded: (document.querySelector('.app-root') as HTMLElement).dataset.panelFullScreen ?? null,
    // The form controls stand outside writing mode and step aside inside
    // it, which is the tell the user reported.
    documentControls: !!document.querySelector('.notes-document-controls'),
    chromeLeft: Math.round(document.querySelector('.app-chrome')!.getBoundingClientRect().x),
  }))
}

/** A 1x1 dot on disk: in memory it would need a Buffer, and node's types are not in this project. */
const PNG_FIXTURE = 'browser-tests/fixtures/dot.png'
