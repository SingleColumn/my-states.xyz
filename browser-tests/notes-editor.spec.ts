import { expect, test, type Page } from '@playwright/test'
import { addPanelFromToolbar, cameraZoom, describeCanvas, dispatch, dragLocator, expectCanvasSaved, geometryOf, loadSampleImages, noteBodyOf, openApp, openWithTools, panelById, panelOfType, readStorage, selectPanel, shapeOf, titleOf, undo, waitForCanvas } from './helpers'

/**
 * The writing surface itself: what a writer types becomes structure, what
 * they wrote is what the store holds, and a reload gives it back. The
 * assertion oracle for content is the app's own IndexedDB (readStorage),
 * not the rendered DOM, as in the rest of the suite.
 */
test.describe('Notes editor', () => {
  test('Markdown shortcuts become structure and the note is stored as Markdown', async ({ page }) => {
    await openApp(page)
    const notes = await panelOfType(page, 'notes')
    const body = noteBodyOf(await shapeOf(page, notes.panelId))
    await expect(body).toBeVisible()

    await body.click()
    await page.keyboard.type('# A heading')
    await page.keyboard.press('Enter')
    await page.keyboard.type('Some **bold** prose.')
    await page.keyboard.press('Enter')
    await page.keyboard.type('- first')
    await page.keyboard.press('Enter')
    await page.keyboard.type('second')

    await expect(body.locator('h1')).toHaveText('A heading')
    await expect(body.locator('p strong')).toHaveText('bold')
    await expect(body.locator('ul li')).toHaveCount(2)

    // The store hears the change a board after the last keystroke (the
    // editor batches reports), then saves it a board after that.
    const { board } = await describeCanvas(page)
    await expect.poll(async () => (await readStorage(page, board!.id)).notes[0]?.content, { message: 'the stored Markdown' })
      .toBe('# A heading\n\nSome **bold** prose.\n\n* first\n* second\n')
  })

  test('a reload restores the note into the editor', async ({ page }) => {
    await openApp(page)
    const notes = await panelOfType(page, 'notes')
    const body = noteBodyOf(await shapeOf(page, notes.panelId))
    await body.click()
    await page.keyboard.type('> a quotation')
    await page.keyboard.press('Enter')
    await page.keyboard.press('Enter')
    await page.keyboard.type('after it')
    const { board } = await describeCanvas(page)
    await expect.poll(async () => (await readStorage(page, board!.id)).notes[0]?.content).toBe('> a quotation\n\nafter it\n')

    await page.reload()
    await waitForCanvas(page)
    const again = noteBodyOf(await shapeOf(page, (await panelOfType(page, 'notes')).panelId))
    await expect(again.locator('blockquote')).toHaveText('a quotation')
    await expect(again.locator('p').last()).toHaveText('after it')
  })

  test('an edit made just before switching notes lands in the note it was typed in', async ({ page }) => {
    await openApp(page)
    const notes = await panelOfType(page, 'notes')
    const shape = await shapeOf(page, notes.panelId)
    const body = noteBodyOf(shape)
    await body.click()
    await page.keyboard.type('first note text')
    // No pause: the editor reports every edit as it happens, so the text is
    // already the store's when the note changes under it, and the fresh
    // editor for the new note must start blank.
    await shape.getByRole('button', { name: 'Writing panel actions' }).click()
    await page.getByRole('menuitem', { name: 'New note' }).click()

    const fresh = noteBodyOf(shape)
    await expect(fresh.locator('.is-empty')).toHaveCount(1)
    const { board } = await describeCanvas(page)
    await expect.poll(async () => (await readStorage(page, board!.id)).notes.map((note) => note.content).sort())
      .toEqual(['', 'first note text\n'])
  })
})

test.describe('formatting tooltip', () => {
  test('keeps formatting when pasting words copied from the editor', async ({ page, context }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write'])
    await openApp(page)
    const notes = await panelOfType(page, 'notes')
    const body = noteBodyOf(await shapeOf(page, notes.panelId))
    await body.click()
    await page.keyboard.type('Bold words')
    await page.keyboard.press('Control+Shift+ArrowLeft')
    await page.keyboard.press('Control+b')
    await page.keyboard.press('Control+c')
    await page.keyboard.press('End')
    await page.keyboard.type(' ')
    await page.keyboard.press('Control+v')
    await expect(body.locator('strong')).toHaveText('words words')
  })

  test('offers clipboard actions and pastes website text without its background color', async ({ page, context }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write'])
    await openApp(page)
    const notes = await panelOfType(page, 'notes')
    const body = noteBodyOf(await shapeOf(page, notes.panelId))
    const bar = page.getByRole('toolbar', { name: 'Formatting' })
    await body.click()
    await page.keyboard.type('A first line')
    await page.keyboard.press('Control+a')
    await body.click({ button: 'right' })
    await bar.getByRole('button', { name: 'Copy', exact: true }).click()
    await expect(bar).toBeHidden()
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('A first line')

    await body.click({ button: 'right' })
    await bar.getByRole('button', { name: 'Cut', exact: true }).click()
    await expect(body).not.toContainText('A first line')
    await body.click({ button: 'right' })
    await bar.getByRole('button', { name: 'Paste', exact: true }).click()
    await expect(body).toContainText('A first line')

    await page.evaluate(async () => {
      await navigator.clipboard.write([new ClipboardItem({
        'text/plain': new Blob(['Website words'], { type: 'text/plain' }),
        'text/html': new Blob(['<strong><span style="background-color: white">Website words</span></strong>'], { type: 'text/html' }),
      })])
    })
    await page.keyboard.press('End')
    await page.keyboard.type(' ')
    await page.keyboard.press('Control+v')
    await expect(body).toContainText('Website words')
    await expect(body.locator('mark')).toHaveCount(0)
    await expect(body.locator('strong')).toHaveCount(0)

    const beforePlain = await body.innerText()
    await body.click({ button: 'right' })
    await bar.getByRole('button', { name: 'Paste as plain text' }).click()
    await expect.poll(async () => (await body.innerText()).length).toBe(beforePlain.length + 'Website words'.length)
    await expect(body.locator('mark')).toHaveCount(0)
  })

  test('is asked for by right-clicking, applies bold, and is dismissed by Escape', async ({ page }) => {
    await openApp(page)
    const notes = await panelOfType(page, 'notes')
    const body = noteBodyOf(await shapeOf(page, notes.panelId))
    await body.click()
    await page.keyboard.type('Plain words here')
    const toolbar = page.getByRole('toolbar', { name: 'Formatting' })

    // Selecting alone leaves the page quiet: the bar waits to be called.
    await page.keyboard.press('Shift+Control+ArrowLeft')
    await page.waitForTimeout(300)
    await expect(toolbar).toBeHidden()

    // Right-clicking within the selection keeps it and calls the bar, which
    // sits on the body, outside the panel's clipping box, at the window's foot.
    const selection = await page.evaluate(() => {
      const rect = window.getSelection()!.getRangeAt(0).getBoundingClientRect()
      return { top: rect.top, x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
    })
    await page.mouse.click(selection.x, selection.y, { button: 'right' })
    await expect(toolbar).toBeVisible()
    // Below the words being read, not over them.
    const barBox = await toolbar.boundingBox()
    expect(barBox!.y).toBeGreaterThanOrEqual(selection.y)

    const bold = toolbar.getByRole('button', { name: 'Bold' })
    await expect(bold).toHaveAttribute('aria-pressed', 'false')
    await bold.click()
    await expect(body.locator('strong')).toHaveText('here')
    // The bar has done what it was called for, so it goes; focus never left
    // the editor and the panel never moved.
    await expect(toolbar).toBeHidden()
    expect(await page.evaluate(() => document.activeElement?.classList.contains('ProseMirror'))).toBe(true)
    expect(geometryOf(await panelById(page, notes.panelId))).toEqual(geometryOf(notes))

    // Called again, Escape sends it away with the writing untouched.
    await page.mouse.click(selection.x, selection.y, { button: 'right' })
    await expect(toolbar).toBeVisible()
    await toolbar.getByRole('button', { name: 'Bold' }).focus()
    await page.keyboard.press('Escape')
    await expect(toolbar).toBeHidden()
    expect(await page.evaluate(() => document.activeElement?.classList.contains('ProseMirror'))).toBe(true)

    const { board } = await describeCanvas(page)
    await expect.poll(async () => (await readStorage(page, board!.id)).notes[0]?.content).toBe('Plain words **here**\n')
  })

  test('goes away when the writing carries on, and when the pointer moves elsewhere', async ({ page }) => {
    await openApp(page)
    const notes = await panelOfType(page, 'notes')
    const shape = await shapeOf(page, notes.panelId)
    const body = noteBodyOf(shape)
    await body.click()
    await page.keyboard.type('One two')
    const toolbar = page.getByRole('toolbar', { name: 'Formatting' })

    const at = async () => {
      const rect = await body.boundingBox()
      return { x: rect!.x + 20, y: rect!.y + 10 }
    }
    const point = await at()
    await page.mouse.click(point.x, point.y, { button: 'right' })
    await expect(toolbar).toBeVisible()
    // An edit answers what the bar was called for.
    await page.keyboard.type('!')
    await expect(toolbar).toBeHidden()

    await page.mouse.click(point.x, point.y, { button: 'right' })
    await expect(toolbar).toBeVisible()
    // So does a press anywhere else.
    await body.click()
    await expect(toolbar).toBeHidden()
  })
  test('keeps its own size when the canvas is zoomed', async ({ page }) => {
    await openApp(page)
    const notes = await panelOfType(page, 'notes')
    const body = noteBodyOf(await shapeOf(page, notes.panelId))
    await body.click()
    await page.keyboard.type('Zoomed words')
    const toolbar = page.getByRole('toolbar', { name: 'Formatting' })
    const first = await body.boundingBox()
    await page.mouse.click(first!.x + 20, first!.y + 10, { button: 'right' })
    await expect(toolbar).toBeVisible()
    const before = await toolbar.boundingBox()

    // Ctrl+wheel over the canvas zooms it (tldraw's binding, see the wheel
    // spec in boundary.spec.ts).
    const bodyBox = await body.boundingBox()
    await page.mouse.move(bodyBox!.x + 20, bodyBox!.y + bodyBox!.height - 20)
    await page.keyboard.down('Control')
    await page.mouse.wheel(0, -600)
    await page.keyboard.up('Control')
    await expect.poll(() => cameraZoom(page)).toBeGreaterThan(1.05)

    // Still up at the new zoom, in the same place at the same size: the bar is
    // app chrome, not canvas content.
    await expect(toolbar).toBeVisible()
    const after = await toolbar.boundingBox()
    expect(Math.abs(after!.height - before!.height)).toBeLessThan(1)
    expect(Math.abs(after!.width - before!.width)).toBeLessThan(1)
    expect(Math.abs(after!.y - before!.y)).toBeLessThan(1)
  })
})


test.describe('insert menu', () => {
  test('opens on /, narrows as you type, and Enter inserts the highlighted item', async ({ page }) => {
    await openApp(page)
    const notes = await panelOfType(page, 'notes')
    const body = noteBodyOf(await shapeOf(page, notes.panelId))
    await body.click()
    const menu = page.getByRole('listbox', { name: 'Insert' })
    await expect(menu).toBeHidden()

    await page.keyboard.type('/')
    await expect(menu).toBeVisible()
    await expect(menu.getByRole('option')).toHaveCount(10)
    await expect(menu.getByRole('option', { name: /^Heading/ })).toHaveAttribute('aria-selected', 'true')

    // Narrowing keeps the highlight on the first match; the arrow moves it.
    await page.keyboard.type('head')
    await expect(menu.getByRole('option')).toHaveCount(3)
    await page.keyboard.press('ArrowDown')
    await expect(menu.getByRole('option', { name: 'Subheading' })).toHaveAttribute('aria-selected', 'true')

    await page.keyboard.press('Enter')
    await expect(menu).toBeHidden()
    await page.keyboard.type('Chapter one')
    await expect(body.locator('h2')).toHaveText('Chapter one')
    // The slash and the filter text are gone, not left in the heading.
    const { board } = await describeCanvas(page)
    await expect.poll(async () => (await readStorage(page, board!.id)).notes[0]?.content).toBe('## Chapter one\n')
  })

  test('a click inserts too, and Escape leaves the slash as typed', async ({ page }) => {
    await openApp(page)
    const notes = await panelOfType(page, 'notes')
    const body = noteBodyOf(await shapeOf(page, notes.panelId))
    await body.click()
    await page.keyboard.type('Above')
    await page.keyboard.press('Enter')
    await page.keyboard.type('/')
    const menu = page.getByRole('listbox', { name: 'Insert' })
    await menu.getByRole('option', { name: 'Divider' }).click()
    await expect(menu).toBeHidden()
    await expect(body.locator('hr')).toHaveCount(1)

    // A slash mid-sentence is just a slash; Escape says so.
    await page.keyboard.type('and/or')
    await expect(menu).toBeHidden()
    await page.keyboard.type(' /')
    await expect(menu).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(menu).toBeHidden()
    await page.keyboard.type('done')
    await expect(menu).toBeHidden()
    const { board } = await describeCanvas(page)
    await expect.poll(async () => (await readStorage(page, board!.id)).notes[0]?.content).toBe('Above\n\n***\n\nand/or /done\n')
  })

  test('places the picture the Images panel is showing', async ({ page }) => {
    await openApp(page)
    const images = await panelOfType(page, 'slideshow')
    const notes = await panelOfType(page, 'notes')
    const body = noteBodyOf(await shapeOf(page, notes.panelId))
    const menu = page.getByRole('listbox', { name: 'Insert' })

    // Nothing loaded yet: the item is there but says why it cannot be used.
    // Named exactly: a picture can also come from a file, and that one is
    // never disabled.
    const fromPanel = menu.getByRole('option', { name: 'Picture from the Images panel' })
    await body.click()
    await page.keyboard.type('/pic')
    await expect(fromPanel).toHaveAttribute('aria-disabled', 'true')
    await page.keyboard.press('Escape')
    await page.keyboard.press('Control+a')
    await page.keyboard.press('Backspace')

    await loadSampleImages(page, images.panelId)
    await body.click()
    await page.keyboard.type('/pic')
    await expect(fromPanel).not.toHaveAttribute('aria-disabled', 'true')
    await fromPanel.click()
    // ProseMirror places a zero-size img.ProseMirror-separator beside an
    // inline image for caret placement; the document's own picture is the other one.
    const picture = body.locator('img:not(.ProseMirror-separator)')
    await expect(picture).toHaveCount(1)
    const src = await picture.getAttribute('src')
    expect(src).toMatch(/^\/|^https?:/)
    const { board } = await describeCanvas(page)
    await expect.poll(async () => (await readStorage(page, board!.id)).notes[0]?.content).toContain(`](${src}`)
  })
})


test.describe('pictures dragged into a note', () => {
  /**
   * Drags the Images panel's grip onto the note. The note keeps the picture
   * itself as an ordinary Markdown picture, never a link back to the panel.
   */
  async function dragPictureIntoNote(page: Page, load: (imagesPanelId: string) => Promise<void> = (panelId) => loadSampleImages(page, panelId)) {
    const images = await panelOfType(page, 'slideshow')
    const notes = await panelOfType(page, 'notes')
    await load(images.panelId)
    // A sample collection starts playing; hold it so the picture dragged
    // stays put until the test moves it on purpose.
    await dispatch(page, { kind: 'images.pause', panelId: images.panelId })
    const body = noteBodyOf(await shapeOf(page, notes.panelId))
    await body.click()
    await page.keyboard.type('Before the picture.')
    const grip = (await shapeOf(page, images.panelId)).getByLabel('Drag into a note to place this picture there')
    await grip.dragTo(body, { targetPosition: { x: 40, y: 40 } })
    // ProseMirror places a zero-size img.ProseMirror-separator beside an
    // inline image for caret placement; the document's own picture is the other one.
    return { images, notes, body, picture: body.locator('.notes-image img:not(.ProseMirror-separator)') }
  }

  test('a picture with a web address keeps it, and stays when the panel moves on, is removed, and after a reload', async ({ page }) => {
    await openApp(page)
    const { images, notes, picture } = await dragPictureIntoNote(page)
    await expect(picture).toHaveCount(1)
    await expect(picture).toBeVisible()
    const src = (await picture.getAttribute('src'))!
    const name = (await picture.getAttribute('alt'))!
    // A sample collection's own address, not a copy and not a panel reference.
    expect(src).toMatch(/^\/sample-images\//)

    // Ordinary Markdown: the picture and its address, nothing about the panel.
    const { board } = await describeCanvas(page)
    await expect.poll(async () => (await readStorage(page, board!.id)).notes[0]?.content).toContain(`](${src}`)
    const content = (await readStorage(page, board!.id)).notes[0]!.content
    expect(content).not.toContain('my-states://')
    expect(content).not.toContain(images.panelId)

    // The note no longer depends on the panel in any way.
    await dispatch(page, { kind: 'images.next', panelId: images.panelId })
    await dispatch(page, { kind: 'panel.remove', panelId: images.panelId })
    await expect(picture).toHaveAttribute('src', src)
    await expect(picture).toBeVisible()

    await page.reload()
    await waitForCanvas(page)
    const again = noteBodyOf(await shapeOf(page, notes.panelId)).locator('.notes-image img:not(.ProseMirror-separator)')
    await expect(again).toHaveAttribute('src', src)
    await expect(again).toHaveAttribute('alt', name)
  })

  test('a picture from the writer\'s own folder is copied into the note', async ({ page }) => {
    await openApp(page)
    const { images, picture } = await dragPictureIntoNote(page, async (panelId) => {
      await (await shapeOf(page, panelId)).locator('input.visually-hidden-file-input').setInputFiles(PICTURE_FOLDER_FIXTURE)
      await expect((await shapeOf(page, panelId)).getByLabel('Drag into a note to place this picture there')).toBeVisible()
    })
    // The folder's address ends with the page, so the note holds the picture's own data.
    await expect(picture).toHaveAttribute('src', /^data:image\/png;base64,/)
    await expect(picture).toHaveAttribute('alt', 'dot')
    const { board } = await describeCanvas(page)
    await expect.poll(async () => (await readStorage(page, board!.id)).notes[0]?.content).toContain('](data:image/png;base64,')
    await dispatch(page, { kind: 'panel.remove', panelId: images.panelId })
    await expect(picture).toHaveAttribute('src', /^data:image\/png;base64,/)
  })

  test('a copy too big to keep in a note is scaled down to fit', async ({ page }) => {
    await openApp(page)
    // Noise does not compress, so this picture is several megabytes as a PNG.
    const result = await page.evaluate(async () => {
      const canvas = document.createElement('canvas')
      canvas.width = 2400
      canvas.height = 1600
      const context = canvas.getContext('2d')!
      const pixels = context.createImageData(canvas.width, canvas.height)
      for (let index = 0; index < pixels.data.length; index += 1) pixels.data[index] = index % 4 === 3 ? 255 : Math.floor(Math.random() * 256)
      context.putImageData(pixels, 0, 0)
      const big = await new Promise<Blob>((resolve) => canvas.toBlob((blob) => resolve(blob!), 'image/png'))
      const { blobToNoteDataUrl, NOTE_PICTURE_LIMIT_BYTES } = await import('/src/panels/notePicture.ts' as string) as typeof import('../src/panels/notePicture')
      const dataUrl = await blobToNoteDataUrl(big)
      const stored = atob(dataUrl.slice(dataUrl.indexOf(',') + 1)).length
      return { original: big.size, stored, limit: NOTE_PICTURE_LIMIT_BYTES, type: dataUrl.slice(5, dataUrl.indexOf(';')) }
    })
    expect(result.original).toBeGreaterThan(result.limit)
    expect(result.stored).toBeLessThanOrEqual(result.limit)
    expect(result.type).toBe('image/webp')
  })

  test('Ctrl+Z after a drop takes back the picture, not the canvas', async ({ page }) => {
    await openApp(page)
    const { body, picture } = await dragPictureIntoNote(page)
    await expect(picture).toHaveCount(1)
    const panelsBefore = (await describeCanvas(page)).panels.map((panel) => panel.panelId)
    await body.click({ position: { x: 20, y: 10 } })
    await undo(page)
    await expect(picture).toHaveCount(0)
    await expect(body).toContainText('Before the picture.')
    expect((await describeCanvas(page)).panels.map((panel) => panel.panelId)).toEqual(panelsBefore)
  })
})


test.describe('writing mode', () => {
  test('holds the text to a measure, keeps the title in the same column, and leaves the note unchanged', async ({ page }) => {
    await openApp(page)
    const notes = await panelOfType(page, 'notes')
    const shape = await shapeOf(page, notes.panelId)
    const body = noteBodyOf(shape)
    await body.click()
    await page.keyboard.type('# A heading')
    await page.keyboard.press('Enter')
    await page.keyboard.type('A paragraph long enough to run past a comfortable reading measure on a full-screen panel, which is the whole point of the measure.')
    const { board } = await describeCanvas(page)
    // Waited for the last word of the paragraph, not the first of the
    // heading: the note is saved a board after it is typed, and taking
    // "before" while that was still in flight compared a half-written note
    // with a whole one.
    await expect.poll(async () => (await readStorage(page, board!.id)).notes[0]?.content)
      .toContain('the whole point of the measure.')
    const before = (await readStorage(page, board!.id)).notes[0]!.content

    await shape.getByRole('button', { name: 'Writing panel actions' }).click()
    await page.getByRole('menuitem', { name: 'Expand panel to full screen' }).click()
    await expect(shape.locator('.notes-editor.is-writing')).toHaveCount(1)

    // The form controls step aside and the writing holds one column.
    await expect(shape.locator('.notes-document-controls')).toHaveCount(0)
    const paragraph = await shape.locator('.notes-editor-content > p').first().boundingBox()
    const heading = await shape.locator('.notes-editor-content > h1').boundingBox()
    expect(Math.abs(heading!.x - paragraph!.x)).toBeLessThan(2)
    // Held to a measure, not the width of a full-screen panel.
    const surface = await shape.locator('.notes-editor-content').boundingBox()
    const editor = await shape.locator('.notes-editor').boundingBox()
    expect(surface!.width).toBeLessThan(editor!.width * 0.9)
    expect(paragraph!.width).toBeLessThan(surface!.width)
    // The surface itself stays full width, so a click anywhere still writes.
    await shape.locator('.notes-editor-content').click({ position: { x: 20, y: 30 } })
    expect(await page.evaluate(() => document.activeElement?.classList.contains('ProseMirror'))).toBe(true)

    // Leaving writing mode gives the panel back and the note is untouched.
    await shape.getByRole('button', { name: 'Writing panel actions' }).click()
    await page.getByRole('menuitem', { name: 'Restore previous panel size' }).click()
    await expect(shape.locator('.notes-editor.is-writing')).toHaveCount(0)
    expect((await readStorage(page, board!.id)).notes[0]?.content).toBe(before)
    expect(geometryOf(await panelById(page, notes.panelId))).toEqual(geometryOf(notes))
  })
})

/**
 * A second Notes panel, clear of the first and holding a note of its own.
 * A new panel lands exactly on top of the one already there, so it is moved
 * before anything is clicked on it; and the app assigns its opening note
 * only to the panels present when notes finish loading, so a panel added
 * before that opens on the empty state and is given a note here.
 */
async function addSecondNotesPanel(page: Page) {
  // The first editor on screen means notes have finished loading.
  await expect(noteBodyOf(await shapeOf(page, (await panelOfType(page, 'notes')).panelId))).toBeVisible()
  const panel = await addPanelFromToolbar(page, 'notes')
  await dragLocator(page, await titleOf(page, panel.panelId), { dx: -80, dy: 150 })
  const shape = await shapeOf(page, panel.panelId)
  await shape.getByRole('button', { name: 'Writing panel actions' }).click()
  await page.getByRole('menuitem', { name: 'New note' }).click()
  const body = noteBodyOf(shape)
  await expect(body).toBeVisible()
  return { panel, shape, body }
}

test.describe('two Notes panels', () => {
  test('each holds its own note and typing in one leaves the other alone', async ({ page }) => {
    await openApp(page)
    const first = await panelOfType(page, 'notes')
    const firstBody = noteBodyOf(await shapeOf(page, first.panelId))
    await firstBody.click()
    await page.keyboard.type('The first note.')

    const { panel: second, body: secondBody } = await addSecondNotesPanel(page)
    await expect(secondBody.locator('.is-empty')).toHaveCount(1)
    await secondBody.click()
    await page.keyboard.type('The second note.')

    // Two editors, two documents, neither disturbed by the other.
    await expect(firstBody).toHaveText('The first note.')
    await expect(secondBody).toHaveText('The second note.')
    const { board } = await describeCanvas(page)
    await expect.poll(async () => (await readStorage(page, board!.id)).notes.map((note) => note.content).sort())
      .toEqual(['The first note.\n', 'The second note.\n'])

    // Each panel names the note it shows, and a reload puts them back.
    const firstNoteId = (await panelById(page, first.panelId)).config as { activeNoteId: string }
    const secondNoteId = (await panelById(page, second.panelId)).config as { activeNoteId: string }
    expect(firstNoteId.activeNoteId).not.toBe(secondNoteId.activeNoteId)
    await expectCanvasSaved(page)
    await page.reload()
    await waitForCanvas(page)
    await expect(noteBodyOf(await shapeOf(page, first.panelId))).toHaveText('The first note.')
    await expect(noteBodyOf(await shapeOf(page, second.panelId))).toHaveText('The second note.')
  })

  test('a note is written in one panel at a time, and the second offers a copy', async ({ page }) => {
    await openApp(page)
    const first = await panelOfType(page, 'notes')
    const firstBody = noteBodyOf(await shapeOf(page, first.panelId))
    await firstBody.click()
    await page.keyboard.type('Written in the first panel.')
    const { board } = await describeCanvas(page)
    await expect.poll(async () => (await readStorage(page, board!.id)).notes[0]?.content).toContain('first panel')
    const noteId = ((await panelById(page, first.panelId)).config as { activeNoteId: string }).activeNoteId

    // A second panel cannot be pointed at the same note: an editor takes the
    // note as it mounts and owns it from then on, so two of them would each
    // hold their own copy and whichever was typed in last would write the
    // whole note over the other.
    const { panel: second, shape: secondShape } = await addSecondNotesPanel(page)
    await expect(dispatch(page, { kind: 'note.select', panelId: second.panelId, noteId })).rejects.toThrow(/another Writing panel/)

    // There is only one usable note in this panel, so a picker with a locked
    // option would suggest a choice that cannot be made.
    await expect(secondShape.getByRole('combobox', { name: 'Choose a note' })).toHaveCount(0)

    // With another available note, the picker returns and lists usable notes.
    await secondShape.getByRole('button', { name: 'Writing panel actions' }).click()
    await page.getByRole('menuitem', { name: 'New note' }).click()
    const picker = secondShape.getByRole('combobox', { name: 'Choose a note' })
    await expect(picker).toBeVisible()
    await expect(picker.locator('option', { hasText: 'open in another Writing panel' })).toHaveCount(0)

    // And the first panel's note is untouched by any of it. Read from
    // storage rather than typed into again: by now the second panel sits
    // over the first, and this is about the note, not the layout.
    await expect.poll(async () => (await readStorage(page, board!.id)).notes.map((note) => note.content))
      .toContain('Written in the first panel.\n')
  })

  test('copying a note that opens with a list names the copy without touching the list', async ({ page }) => {
    await openApp(page)
    const first = await panelOfType(page, 'notes')
    const firstBody = noteBodyOf(await shapeOf(page, first.panelId))
    await firstBody.click()
    await page.keyboard.type('- Buy milk')
    const { board } = await describeCanvas(page)
    await expect.poll(async () => (await readStorage(page, board!.id)).notes[0]?.content).toBe('* Buy milk\n')

    await selectPanel(page, first.panelId)
    await page.keyboard.press('Control+d')
    await expect.poll(async () => (await describeCanvas(page)).panels.filter((panel) => panel.type === 'notes')).toHaveLength(2)
    const copy = (await describeCanvas(page)).panels.find((panel) => panel.type === 'notes' && panel.panelId !== first.panelId)!
    const copyShape = await shapeOf(page, copy.panelId)
    await copyShape.getByRole('button', { name: 'Copy note and start writing' }).click()

    // The bullet is the writing, not the name. Reading it as the name put
    // "(copy)" inside the list item and left the copy called nothing.
    await expect.poll(async () => (await readStorage(page, board!.id)).notes.map((note) => note.content).sort())
      .toEqual(['* Buy milk\n', 'Untitled note (copy)\n\n* Buy milk\n'])
    await expect.poll(async () => (await readStorage(page, board!.id)).notes.map((note) => note.title).sort())
      .toEqual(['', 'Untitled note (copy)'])
  })

  test('a duplicated panel holds the same note, shows why, and can take a copy', async ({ page }) => {
    await openApp(page)
    const first = await panelOfType(page, 'notes')
    const firstBody = noteBodyOf(await shapeOf(page, first.panelId))
    await firstBody.click()
    await page.keyboard.type('The original note.')
    const { board } = await describeCanvas(page)
    await expect.poll(async () => (await readStorage(page, board!.id)).notes[0]?.content).toContain('The original note.')

    // Ctrl+D copies the panel, and a copied Writing panel names the note the
    // original was showing.
    await selectPanel(page, first.panelId)
    await page.keyboard.press('Control+d')
    await expect.poll(async () => (await describeCanvas(page)).panels.filter((panel) => panel.type === 'notes')).toHaveLength(2)
    const copy = (await describeCanvas(page)).panels.find((panel) => panel.type === 'notes' && panel.panelId !== first.panelId)!
    const copyShape = await shapeOf(page, copy.panelId)

    // It does not open it. It says where the note is, and offers the only
    // safe way on.
    await expect(copyShape.getByRole('heading', { name: 'Start writing in this panel' })).toBeVisible()
    await expect(noteBodyOf(copyShape)).toHaveCount(0)
    await copyShape.getByRole('button', { name: 'Copy note and start writing' }).click()

    // Two notes now, and the copy says in its own first line that it is one
    // -- which is where its name lives, so the name survives being typed in.
    await expect(noteBodyOf(copyShape)).toHaveText('The original note. (copy)')
    await expect.poll(async () => (await readStorage(page, board!.id)).notes.map((note) => note.title).sort())
      .toEqual(['The original note.', 'The original note. (copy)'])
    await firstBody.click()
    await page.keyboard.press('End')
    await page.keyboard.type(' Edited after the copy.')
    await expect.poll(async () => (await readStorage(page, board!.id)).notes.map((note) => note.content).sort())
      .toEqual(['The original note. (copy)\n', 'The original note. Edited after the copy.\n'])
  })
})

test.describe('deriving the Markdown', () => {
  test('the footer counts the document while the Markdown waits for the save', async ({ page }) => {
    await openApp(page)
    const notes = await panelOfType(page, 'notes')
    const shape = await shapeOf(page, notes.panelId)
    const body = noteBodyOf(shape)
    await body.click()

    await page.keyboard.type('One two three four five six seven eight')
    // The count comes from the document, which every keystroke reports, so
    // it is current even though nothing has derived the Markdown yet.
    await expect(shape.locator('.card-footer-meta')).toHaveText('39 characters')

    // The save derives the Markdown once, and what lands is the note as typed.
    const { board } = await describeCanvas(page)
    await expect.poll(async () => (await readStorage(page, board!.id)).notes[0]?.content)
      .toBe('One two three four five six seven eight\n')

    // Counted from the prose, so Markdown syntax no longer inflates it.
    // Control+Home, not Home: under a theme whose text wraps, Home lands at
    // the start of the visual line rather than of the paragraph, and `# `
    // typed mid-sentence is just two characters.
    await page.keyboard.press('Control+Home')
    await page.keyboard.type('# ')
    await expect(shape.locator('.card-footer-meta')).toHaveText('39 characters')
    await expect.poll(async () => (await readStorage(page, board!.id)).notes[0]?.content)
      .toBe('# One two three four five six seven eight\n')
  })

  test('hiding the tab derives the Markdown for what was just typed', async ({ page }) => {
    await openApp(page)
    const notes = await panelOfType(page, 'notes')
    const body = noteBodyOf(await shapeOf(page, notes.panelId))
    await body.click()
    await page.keyboard.type('Typed and then hidden.')
    // No pause: the save debounce has not fired, so only the flush can get
    // this into storage -- and it has to derive the Markdown to do so.
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' })
      document.dispatchEvent(new Event('visibilitychange'))
    })
    const { board } = await describeCanvas(page)
    await expect.poll(async () => (await readStorage(page, board!.id)).notes[0]?.content)
      .toBe('Typed and then hidden.\n')
  })

  test('saving a markdown file asks for the Markdown as it stands', async ({ page }) => {
    await openApp(page)
    const notes = await panelOfType(page, 'notes')
    const shape = await shapeOf(page, notes.panelId)
    const body = noteBodyOf(shape)
    await body.click()
    await page.keyboard.type('# Straight to the file')

    // Captured at the blob rather than as a download, so the assertion is
    // on the text the export was handed. Written without pausing first: it
    // comes from the document, not from whatever Markdown the store holds.
    await page.evaluate(() => {
      const create = URL.createObjectURL.bind(URL)
      URL.createObjectURL = (blob: Blob) => {
        void blob.text().then((text) => { (window as unknown as { __exported?: string }).__exported = text })
        return create(blob)
      }
    })
    await shape.getByRole('button', { name: 'Writing panel actions' }).click()
    await page.getByRole('menuitem', { name: 'Save markdown file' }).click()
    await expect.poll(async () => page.evaluate(() => (window as unknown as { __exported?: string }).__exported))
      .toBe('# Straight to the file\n')
  })
})

test.describe('the first line names the note', () => {
  test('note.setContent replaces the mounted writing and its derived name immediately', async ({ page }) => {
    await openApp(page)
    const notes = await panelOfType(page, 'notes')
    const body = noteBodyOf(await shapeOf(page, notes.panelId))
    const { board } = await describeCanvas(page)

    await body.click()
    await page.keyboard.type('The old name')
    await dispatch(page, {
      kind: 'note.setContent',
      panelId: notes.panelId,
      content: 'The new name\n\nThe new body.\n',
    })

    await expect(body).toHaveText('The new nameThe new body.')
    await expect.poll(async () => (await readStorage(page, board!.id)).notes[0])
      .toMatchObject({ title: 'The new name', content: 'The new name\n\nThe new body.\n' })

    await body.locator('p').last().click()
    await page.keyboard.press('End')
    await page.keyboard.type(' Still current.')
    await expect.poll(async () => (await readStorage(page, board!.id)).notes[0]?.content)
      .toBe('The new name\n\nThe new body. Still current.\n')
  })

  test('note.setTitle keeps an image that is the first thing in the note', async ({ page }) => {
    await openApp(page)
    const notes = await panelOfType(page, 'notes')
    const shape = await shapeOf(page, notes.panelId)
    const body = noteBodyOf(shape)
    const { board } = await describeCanvas(page)

    await dispatch(page, {
      kind: 'note.setContent',
      panelId: notes.panelId,
      content: '![A photograph](https://example.com/photo.png)\n\nThe body.\n',
    })
    await expect(body.locator('img:not(.ProseMirror-separator)')).toHaveCount(1)
    await dispatch(page, { kind: 'note.setTitle', panelId: notes.panelId, title: 'A safe name' })

    await expect(body.locator('img:not(.ProseMirror-separator)')).toHaveCount(1)
    await expect.poll(async () => (await readStorage(page, board!.id)).notes[0]?.content)
      .toBe('A safe name\n\n![A photograph](https://example.com/photo.png)\n\nThe body.\n')
  })

  test('note.setTitle keeps Markdown punctuation as literal name text', async ({ page }) => {
    await openApp(page)
    const notes = await panelOfType(page, 'notes')
    const body = noteBodyOf(await shapeOf(page, notes.panelId))
    const { board } = await describeCanvas(page)

    await dispatch(page, { kind: 'note.setTitle', panelId: notes.panelId, title: '2 * 3' })
    await expect(body.locator('p').first()).toHaveText('2 * 3')
    await expect.poll(async () => (await readStorage(page, board!.id)).notes[0])
      .toMatchObject({ title: '2 * 3', content: '2 \\* 3\n' })
  })

  test('what is written at the top is what the note is called', async ({ page }) => {
    await openApp(page)
    const notes = await panelOfType(page, 'notes')
    const shape = await shapeOf(page, notes.panelId)
    const body = noteBodyOf(shape)
    const { board } = await describeCanvas(page)

    // No field to name it in: there is one writing surface and the name is
    // the first thing written on it.
    await expect(shape.getByLabel('Note title')).toHaveCount(0)

    await body.click()
    await page.keyboard.type('A title')
    await expect.poll(async () => (await readStorage(page, board!.id)).notes[0]?.title).toBe('A title')

    // A second line is the note, not its name.
    await page.keyboard.press('Enter')
    await page.keyboard.type('The body of it.')
    await expect.poll(async () => (await readStorage(page, board!.id)).notes[0])
      .toMatchObject({ title: 'A title', content: 'A title\n\nThe body of it.\n' })

    // Rewriting the first line renames the note, with nothing else to do.
    await body.locator('p').first().click()
    await page.keyboard.press('End')
    await page.keyboard.type(', renamed')
    await expect.poll(async () => (await readStorage(page, board!.id)).notes[0]?.title).toBe('A title, renamed')
  })

  test('the first line is drawn as a name, so the writer can see it is one', async ({ page }) => {
    await openApp(page)
    const notes = await panelOfType(page, 'notes')
    const shape = await shapeOf(page, notes.panelId)
    const body = noteBodyOf(shape)

    await body.click()
    await page.keyboard.type('A name for it')
    await page.keyboard.press('Enter')
    await page.keyboard.type('And an ordinary line under it.')
    await expect(body.locator('p')).toHaveCount(2)

    // Both are plain paragraphs -- nothing in the document marks a title --
    // so the only thing telling the writer the first line names the note is
    // that it is drawn larger and heavier than the line below it.
    const drawn = await body.locator('p').evaluateAll((lines) => lines.map((line) => {
      const style = getComputedStyle(line)
      return { size: parseFloat(style.fontSize), weight: Number(style.fontWeight) }
    }))
    expect(drawn[0]!.size).toBeGreaterThan(drawn[1]!.size)
    expect(drawn[0]!.weight).toBeGreaterThan(drawn[1]!.weight)
  })

  test('a list on the first line is moved down, leaving a line to be named on', async ({ page }) => {
    await openApp(page)
    const notes = await panelOfType(page, 'notes')
    const shape = await shapeOf(page, notes.panelId)
    const body = noteBodyOf(shape)
    const { board } = await describeCanvas(page)

    await body.click()
    await page.keyboard.type('- Buy milk')

    // The list is kept, whole, with an empty line above it: a name made of a
    // bullet would be no name at all, in the picker or in an export's file
    // name, and the title styling would draw a bulleted title.
    await expect(body.locator('ul li')).toHaveCount(1)
    await expect(body.locator('ul li')).toHaveText('Buy milk')
    expect(await body.evaluate((el) => [...el.children].map((child) => child.tagName))).toEqual(['P', 'UL'])
    await expect.poll(async () => (await readStorage(page, board!.id)).notes[0]?.title).toBe('')

    // The empty line is the document's business and nothing the Markdown
    // needs to carry: Markdown cannot write an empty paragraph, and the
    // `<br />` remark reaches for instead would be a line of HTML at the top
    // of the exported file.
    await expect.poll(async () => (await readStorage(page, board!.id)).notes[0]?.content).toBe('* Buy milk\n')

    // And the line above is a real one: the note is named by typing in it.
    await body.locator('p').first().click()
    await page.keyboard.type('The shopping')
    await expect.poll(async () => (await readStorage(page, board!.id)).notes[0]?.title).toBe('The shopping')
  })

  test('a name written in bold is not given a second title when the note is reopened', async ({ page }) => {
    await openApp(page)
    const notes = await panelOfType(page, 'notes')
    const body = noteBodyOf(await shapeOf(page, notes.panelId))
    const { board } = await describeCanvas(page)

    await body.click()
    await page.keyboard.type('**Notes** from the harbour')
    await expect(body.locator('strong')).toHaveText('Notes')
    // The name is the line as it reads, so the Markdown that carries the
    // bold is not part of it.
    await expect.poll(async () => (await readStorage(page, board!.id)).notes[0]?.title).toBe('Notes from the harbour')
    const written = (await readStorage(page, board!.id)).notes[0]!.content

    await page.reload()
    await waitForCanvas(page)

    // Opening a note is not an edit to it. The name and the first line were
    // once compared in different alphabets -- one read from the document,
    // one from the Markdown source -- so a note whose first line carried any
    // formatting never matched its own name and had a second title written
    // in above it, by nothing more than being looked at.
    await expect.poll(async () => (await readStorage(page, board!.id)).notes[0]?.content).toBe(written)
    const again = noteBodyOf(await shapeOf(page, (await panelOfType(page, 'notes')).panelId))
    await expect(again.locator('h1')).toHaveCount(0)
    await expect(again.locator('p')).toHaveCount(1)
  })

  test('a note stored with a list at the top opens with its naming line already there', async ({ page }) => {
    await openApp(page)
    const notes = await panelOfType(page, 'notes')
    const body = noteBodyOf(await shapeOf(page, notes.panelId))
    const { board } = await describeCanvas(page)

    await body.click()
    await page.keyboard.type('- Buy milk')
    await expect.poll(async () => (await readStorage(page, board!.id)).notes[0]?.content).toBe('* Buy milk\n')

    // Read back from the Markdown alone, which is what a board bundle
    // carries and what the record says: the empty naming line is the
    // document's business and is not written to it.
    await page.addInitScript(() => window.localStorage.setItem('mic:notes-load-from-markdown', 'true'))
    await page.reload()
    await waitForCanvas(page)
    const again = noteBodyOf(await shapeOf(page, (await panelOfType(page, 'notes')).panelId))
    await expect(again.locator('ul li')).toHaveText('Buy milk')

    // Before a single keystroke. The repair runs on transactions, and the
    // state the editor is built with is not one, so the list used to stand
    // first until some later edit moved it -- drawn as the title meanwhile,
    // and taking the note's name out from under the writer when it went.
    expect(await again.evaluate((el) => [...el.children].map((child) => child.tagName))).toEqual(['P', 'UL'])
  })

  test('a name in a script with no ascii in it is still migrated', async ({ page }) => {
    await openApp(page)
    const notes = await panelOfType(page, 'notes')
    const body = noteBodyOf(await shapeOf(page, notes.panelId))
    const { board } = await describeCanvas(page)

    await body.click()
    await page.keyboard.type('犬')
    await expect.poll(async () => (await readStorage(page, board!.id)).notes[0]?.title).toBe('犬')

    // A note named the old way: a title of its own that its writing does not
    // say. Comparing names by their ascii letters alone left both sides of
    // this empty, so every such pair matched and the note was read as one
    // that already named itself.
    await page.evaluate(async () => {
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const open = indexedDB.open('my-states')
        open.onsuccess = () => resolve(open.result)
        open.onerror = () => reject(open.error)
      })
      const store = db.transaction('notes', 'readwrite').objectStore('notes')
      const all = await new Promise<{ id: string, title: string, content: string }[]>((resolve, reject) => {
        const request = store.getAll()
        request.onsuccess = () => resolve(request.result)
        request.onerror = () => reject(request.error)
      })
      const note = all[0]!
      store.put({ ...note, title: '猫', content: '犬\n', document: undefined })
    })

    await page.reload()
    await waitForCanvas(page)

    // The old name is kept, written in where a name now lives.
    const again = noteBodyOf(await shapeOf(page, (await panelOfType(page, 'notes')).panelId))
    await expect(again.locator('h1')).toHaveText('猫')
    await expect.poll(async () => (await readStorage(page, board!.id)).notes[0]?.title).toBe('猫')
  })

  test('legacy names that differ only by punctuation are not treated as equal', async ({ page }) => {
    await openApp(page)
    const notes = await panelOfType(page, 'notes')
    const body = noteBodyOf(await shapeOf(page, notes.panelId))
    const { board } = await describeCanvas(page)

    await body.click()
    await page.keyboard.type('# C# Guide')
    await expect.poll(async () => (await readStorage(page, board!.id)).notes[0]?.content).toBe('# C# Guide\n')
    await page.evaluate(async () => {
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const open = indexedDB.open('my-states')
        open.onsuccess = () => resolve(open.result)
        open.onerror = () => reject(open.error)
      })
      const store = db.transaction('notes', 'readwrite').objectStore('notes')
      const all = await new Promise<{ id: string, title: string, content: string }[]>((resolve, reject) => {
        const request = store.getAll()
        request.onsuccess = () => resolve(request.result)
        request.onerror = () => reject(request.error)
      })
      store.put({ ...all[0]!, title: 'C++ Guide', document: undefined })
    })

    await page.reload()
    await waitForCanvas(page)
    const again = noteBodyOf(await shapeOf(page, notes.panelId))
    await expect(again.locator('h1')).toHaveText(['C++ Guide', 'C# Guide'])
  })

  test('a rename queued for one note survives another editor finishing its mount', async ({ page }) => {
    await openApp(page)
    const notes = await panelOfType(page, 'notes')
    const body = noteBodyOf(await shapeOf(page, notes.panelId))
    const { board } = await describeCanvas(page)
    await body.click()
    await page.keyboard.type('The first note')
    const firstId = (await describeCanvas(page)).panels.find((panel) => panel.panelId === notes.panelId)!.note!.id

    // No rendering pause between these commands: the second note's editor
    // may finish mounting after the panel has already returned to the first.
    await dispatch(page, { kind: 'note.create', panelId: notes.panelId })
    await dispatch(page, { kind: 'note.select', panelId: notes.panelId, noteId: firstId })
    await dispatch(page, { kind: 'note.setTitle', panelId: notes.panelId, title: 'The queued name' })

    await expect(noteBodyOf(await shapeOf(page, notes.panelId)).locator('p').first()).toHaveText('The queued name')
    await expect.poll(async () => (await readStorage(page, board!.id)).notes.map((note) => note.title))
      .toContain('The queued name')
  })

  test('a deliberate blank first line survives Markdown serialization', async ({ page }) => {
    await openApp(page)
    const notes = await panelOfType(page, 'notes')
    const body = noteBodyOf(await shapeOf(page, notes.panelId))
    const { board } = await describeCanvas(page)

    await body.click()
    await page.keyboard.type('A paragraph')
    await page.keyboard.press('Control+Home')
    await page.keyboard.press('Enter')

    await expect.poll(async () => (await readStorage(page, board!.id)).notes[0]?.content)
      .toBe('<br />\n\nA paragraph\n')
  })

  test('undo after the editor creates a naming line is not consumed by that repair', async ({ page }) => {
    await openApp(page)
    const notes = await panelOfType(page, 'notes')
    const body = noteBodyOf(await shapeOf(page, notes.panelId))

    await body.click()
    await page.keyboard.type('- Buy milk')
    await expect(body.locator('ul li')).toHaveText('Buy milk')
    await undo(page)

    expect(await body.textContent()).not.toBe('Buy milk')
  })

  test('a note left on the old placeholder name takes the name its writing gives', async ({ page }) => {
    await openApp(page)
    const notes = await panelOfType(page, 'notes')
    const body = noteBodyOf(await shapeOf(page, notes.panelId))
    const { board } = await describeCanvas(page)

    await body.click()
    await page.keyboard.type('Shopping list')
    await expect.poll(async () => (await readStorage(page, board!.id)).notes[0]?.content).toBe('Shopping list\n')

    // A note from when every unnamed note wore "Untitled note".
    await page.evaluate(async () => {
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const open = indexedDB.open('my-states')
        open.onsuccess = () => resolve(open.result)
        open.onerror = () => reject(open.error)
      })
      const store = db.transaction('notes', 'readwrite').objectStore('notes')
      const all = await new Promise<{ id: string, title: string, content: string }[]>((resolve, reject) => {
        const request = store.getAll()
        request.onsuccess = () => resolve(request.result)
        request.onerror = () => reject(request.error)
      })
      const note = all[0]!
      store.put({ ...note, title: 'Untitled note', content: 'Shopping list\n', document: undefined })
    })

    await page.reload()
    await waitForCanvas(page)

    // The placeholder is not written into the writing, and the record stops
    // saying it: an already-nameable first line causes no edit, so a stale
    // name left here would have stood in the picker and in the name an
    // export saves under until some unrelated keystroke replaced it.
    await expect.poll(async () => (await readStorage(page, board!.id)).notes[0]?.title).toBe('Shopping list')
    const again = noteBodyOf(await shapeOf(page, (await panelOfType(page, 'notes')).panelId))
    await expect(again.locator('h1')).toHaveCount(0)
    await expect(again.locator('p')).toHaveText('Shopping list')
  })

  test('a quotation at the top is moved down the same way', async ({ page }) => {
    await openApp(page)
    const notes = await panelOfType(page, 'notes')
    const body = noteBodyOf(await shapeOf(page, notes.panelId))

    await body.click()
    await page.keyboard.type('> a quotation')

    await expect(body.locator('blockquote')).toHaveText('a quotation')
    expect(await body.evaluate((el) => [...el.children].map((child) => child.tagName))).toEqual(['P', 'BLOCKQUOTE'])
  })

  test('a heading names it by its words, without the hashes', async ({ page }) => {
    await openApp(page)
    const notes = await panelOfType(page, 'notes')
    const shape = await shapeOf(page, notes.panelId)
    const { board } = await describeCanvas(page)

    await noteBodyOf(shape).click()
    await page.keyboard.type('# Written as a heading')
    await expect.poll(async () => (await readStorage(page, board!.id)).notes[0]?.title).toBe('Written as a heading')
  })

  test('the note.setTitle command renames by rewriting the first line', async ({ page }) => {
    await openApp(page)
    const notes = await panelOfType(page, 'notes')
    const body = noteBodyOf(await shapeOf(page, notes.panelId))
    const { board } = await describeCanvas(page)

    await body.click()
    await page.keyboard.type('First name')
    await page.keyboard.press('Enter')
    await page.keyboard.type('The body of it.')
    await expect.poll(async () => (await readStorage(page, board!.id)).notes[0]?.title).toBe('First name')

    await dispatch(page, { kind: 'note.setTitle', panelId: notes.panelId, title: 'Second name' })

    // The writing says the new name, because that is where a name lives.
    await expect(body.locator('p').first()).toHaveText('Second name')

    // ...so the next keystroke does not take it back. Renaming through the
    // record alone lasted exactly one transaction, after which the name was
    // read off the untouched first line again and the rename was gone.
    await body.locator('p').last().click()
    await page.keyboard.press('End')
    await page.keyboard.type(' And more.')
    await expect.poll(async () => (await readStorage(page, board!.id)).notes[0])
      .toMatchObject({ title: 'Second name', content: 'Second name\n\nThe body of it. And more.\n' })
  })

  test('a rename dispatched the board the panel changes note lands on the right one', async ({ page }) => {
    await openApp(page)
    const notes = await panelOfType(page, 'notes')
    const body = noteBodyOf(await shapeOf(page, notes.panelId))
    const { board } = await describeCanvas(page)

    await body.click()
    await page.keyboard.type('The first note')
    await expect.poll(async () => (await readStorage(page, board!.id)).notes[0]?.content).toBe('The first note\n')

    const firstId = (await describeCanvas(page)).panels.find((panel) => panel.panelId === notes.panelId)!.note!.id

    await dispatch(page, { kind: 'note.create', panelId: notes.panelId })
    await noteBodyOf(await shapeOf(page, notes.panelId)).click()
    await page.keyboard.type('The second note')
    await expect.poll(async () => (await readStorage(page, board!.id)).notes.length).toBe(2)

    // Back to back, the way a script would. The panel is pointed at the
    // first note and renamed in the same breath, while the editor standing
    // in it is still the second note's.
    await dispatch(page, { kind: 'note.select', panelId: notes.panelId, noteId: firstId })
    await dispatch(page, { kind: 'note.setTitle', panelId: notes.panelId, title: 'Renamed by a script' })

    // The rename reaches the note it named, and no other note is touched by
    // it: renaming through whichever editor happened to be standing there
    // would have written this name into the note being left.
    await expect.poll(async () => (await readStorage(page, board!.id)).notes.map((note) => note.title).sort())
      .toEqual(['Renamed by a script', 'The second note'])
    await expect(noteBodyOf(await shapeOf(page, notes.panelId)).locator('p').first()).toHaveText('Renamed by a script')
  })

  test('the same in writing mode, where there is no title field either', async ({ page }) => {
    await openApp(page)
    const notes = await panelOfType(page, 'notes')
    const shape = await shapeOf(page, notes.panelId)
    await shape.getByRole('button', { name: 'Writing panel actions' }).click()
    await page.getByRole('menuitem', { name: 'Expand panel to full screen' }).click()
    await expect(shape.locator('.notes-editor.is-writing')).toHaveCount(1)
    await expect(shape.getByLabel('Note title')).toHaveCount(0)

    await noteBodyOf(shape).click()
    await page.keyboard.type('Written large')
    const { board } = await describeCanvas(page)
    await expect.poll(async () => (await readStorage(page, board!.id)).notes[0]?.title).toBe('Written large')
  })
})

test.describe('floating editor UI and the canvas', () => {
  /**
   * The bar and the menu are mounted on the body, over the canvas but
   * outside it. tldraw takes pointer capture on a press it thinks is its
   * own, which retargets the mouseup and the click onto the canvas: the
   * button never completes, and the pointer goes on dragging the panel
   * after the press is over. Both surfaces mark their presses as handled,
   * which is what keeps tldraw out.
   */
  test('a press on the formatting bar completes as a click, and leaves the canvas alone', async ({ page }) => {
    await openApp(page)
    const notes = await panelOfType(page, 'notes')
    const body = noteBodyOf(await shapeOf(page, notes.panelId))
    await body.click()
    await page.keyboard.type('alpha bravo')
    await page.keyboard.press('Control+Home')
    await page.keyboard.press('Shift+Control+ArrowRight')
    const selection = await page.evaluate(() => {
      const rect = window.getSelection()!.getRangeAt(0).getBoundingClientRect()
      return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
    })
    const bar = page.getByRole('toolbar', { name: 'Formatting' })
    await page.mouse.click(selection.x, selection.y, { button: 'right' })
    await expect(bar).toBeVisible()

    const events: string[] = []
    await page.exposeFunction('__note', (name: string) => { events.push(name) })
    await page.evaluate(() => {
      const target = document.querySelector('.notes-formatting-tooltip')!
      for (const type of ['mouseup', 'click']) {
        target.addEventListener(type, () => (window as unknown as { __note: (n: string) => void }).__note(type))
      }
    })

    const before = geometryOf(await panelById(page, notes.panelId))
    await bar.getByRole('button', { name: 'Bold' }).click()
    await expect(body.locator('strong')).toHaveText('alpha')
    // The press ran its course on the bar rather than on the canvas.
    expect(events).toEqual(['mouseup', 'click'])
    expect(geometryOf(await panelById(page, notes.panelId))).toEqual(before)
  })

  test('a press on an insert menu item completes as a click', async ({ page }) => {
    await openApp(page)
    const notes = await panelOfType(page, 'notes')
    const body = noteBodyOf(await shapeOf(page, notes.panelId))
    await body.click()
    await page.keyboard.type('/')
    const menu = page.getByRole('listbox', { name: 'Insert' })
    const events: string[] = []
    await page.exposeFunction('__note', (name: string) => { events.push(name) })
    await page.evaluate(() => {
      const target = document.querySelector('.notes-insert-menu')!
      for (const type of ['mouseup', 'click']) {
        target.addEventListener(type, () => (window as unknown as { __note: (n: string) => void }).__note(type))
      }
    })
    await menu.getByRole('option', { name: 'Quote' }).click()
    await expect(body.locator('blockquote')).toHaveCount(1)
    expect(events).toEqual(['mouseup', 'click'])
  })
})

test.describe('links and text size', () => {
  test('a typed domain becomes an address, and Ctrl+click opens it', async ({ page, context }) => {
    await openApp(page)
    const notes = await panelOfType(page, 'notes')
    const body = noteBodyOf(await shapeOf(page, notes.panelId))
    await body.click()
    await page.keyboard.type('Visit the site now')
    await page.keyboard.press('Control+Home')
    await page.keyboard.press('Shift+Control+ArrowRight')
    await page.keyboard.press('Shift+Control+ArrowRight')
    const selection = await page.evaluate(() => {
      const rect = window.getSelection()!.getRangeAt(0).getBoundingClientRect()
      return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
    })
    // A native prompt would show up as a `dialog` event; none should fire.
    const dialogs: string[] = []
    page.on('dialog', (dialog) => { dialogs.push(dialog.type()); void dialog.dismiss() })
    await page.mouse.click(selection.x, selection.y, { button: 'right' })
    await page.getByRole('toolbar', { name: 'Formatting' }).getByRole('button', { name: 'Link' }).click()

    // A themed field, not a native prompt.
    const popover = page.getByRole('group', { name: 'Link' })
    await expect(popover).toBeVisible()
    // What a writer types is a place, not a URL.
    await popover.getByRole('textbox', { name: 'Link address' }).fill('example.com')
    await page.keyboard.press('Enter')
    expect(dialogs).toEqual([])

    const link = body.locator('a')
    await expect(link).toHaveAttribute('href', 'https://example.com')
    const { board } = await describeCanvas(page)
    await expect.poll(async () => (await readStorage(page, board!.id)).notes[0]?.content)
      .toBe('[Visit the](https://example.com) site now\n')

    // A held modifier says so before it acts, and opens on either of the two
    // the browser itself would use.
    expect(await link.evaluate((el) => getComputedStyle(el).cursor)).toBe('text')
    await page.keyboard.down('Control')
    await expect.poll(async () => link.evaluate((el) => getComputedStyle(el).cursor)).toBe('pointer')
    await page.keyboard.up('Control')

    for (const modifier of ['Control', 'Shift'] as const) {
      const opened = context.waitForEvent('page')
      await link.click({ modifiers: [modifier] })
      expect((await opened).url()).toContain('example.com')
    }
    // A plain click leaves the caret free to edit the link's words.
    await link.click()
    expect(await page.evaluate(() => document.activeElement?.classList.contains('ProseMirror'))).toBe(true)

    // The same modifier is ProseMirror's own gesture for selecting the node
    // under the pointer, which drew a box around whatever was clicked. Here
    // the modifier belongs to links, so nothing is boxed.
    // Held around the click, not passed to it: page.mouse.click takes no
    // modifiers and silently ignores one, which made this assertion pass
    // without Ctrl ever being down.
    const rect = (await body.boundingBox())!
    await page.keyboard.down('Control')
    await page.mouse.click(rect.x + rect.width - 30, rect.y + 12)
    await page.keyboard.up('Control')
    await expect(body.locator('.ProseMirror-selectednode')).toHaveCount(0)
  })

  test('each text size brings its own leading', async ({ page }) => {
    await openApp(page)
    const notes = await panelOfType(page, 'notes')
    const shape = await shapeOf(page, notes.panelId)
    await expect(noteBodyOf(shape)).toBeVisible()
    const ladder = [
      ['Small', '17px', '25px'],
      ['Large', '21px', '34px'],
      ['Extra large', '24px', '40px'],
      ['Social compact', '36px', '46px'],
      ['Social', '40px', '52px'],
      ['Social large', '48px', '62px'],
      ['Medium', '19px', '30px'],
    ]
    // The sizes sit in one row that stays open, so they can be tried one
    // after another without opening the menu again.
    await shape.getByRole('button', { name: 'Writing panel actions' }).click()
    for (const [label, fontSize, lineHeight] of ladder) {
      await page.getByRole('menuitemradio', { name: label, exact: true }).click()
      await expect(page.getByRole('menuitemradio', { name: label, exact: true })).toHaveAttribute('aria-checked', 'true')
      await expect.poll(async () => page.evaluate(() => {
        const style = getComputedStyle(document.querySelector('.ProseMirror')!)
        return [style.fontSize, style.lineHeight]
      })).toEqual([fontSize, lineHeight])
    }
  })

  test('the three sizes for pictures are kept, survive a reload, and leave the board alone', async ({ page }) => {
    await openApp(page)
    const notes = await panelOfType(page, 'notes')
    const shape = await shapeOf(page, notes.panelId)
    const editorStyle = () => page.evaluate(() => {
      const style = getComputedStyle(document.querySelector('.ProseMirror')!)
      return [style.fontSize, style.lineHeight]
    })
    // Medium is what a fresh browser gets, and all seven are offered.
    expect(await editorStyle()).toEqual(['19px', '30px'])
    await shape.getByRole('button', { name: 'Writing panel actions' }).click()
    await expect(page.getByRole('group', { name: 'Text size' }).getByRole('menuitemradio')).toHaveCount(7)

    const before = await describeCanvas(page)
    await page.getByRole('menuitemradio', { name: 'Social large', exact: true }).click()
    await expect.poll(editorStyle).toEqual(['48px', '62px'])
    // Only the text changed: no panel moved or resized, and the stored note is the same.
    const after = await describeCanvas(page)
    expect(after.panels.map(({ panelId, x, y, w, h }) => ({ panelId, x, y, w, h })))
      .toEqual(before.panels.map(({ panelId, x, y, w, h }) => ({ panelId, x, y, w, h })))
    expect(await page.evaluate(() => window.localStorage.getItem('mic:notes-editor-font-size'))).toBe('social-large')

    // A reload keeps it.
    await page.reload()
    await waitForCanvas(page)
    await expect.poll(editorStyle).toEqual(['48px', '62px'])

    // A value nothing can name, including one that is a property of every
    // object, falls back to Medium.
    for (const invalid of ['huge', 'constructor']) {
      await page.evaluate((value) => window.localStorage.setItem('mic:notes-editor-font-size', value), invalid)
      await page.reload()
      await waitForCanvas(page)
      await expect.poll(editorStyle).toEqual(['19px', '30px'])
    }
  })

  test('the picture sizes hold in the screenshot view and when a layout is applied', async ({ page }) => {
    await openApp(page)
    const notes = await panelOfType(page, 'notes')
    const shape = await shapeOf(page, notes.panelId)
    await shape.getByRole('button', { name: 'Writing panel actions' }).click()
    await page.getByRole('menuitemradio', { name: 'Social', exact: true }).click()
    await page.keyboard.press('Escape')
    await expect.poll(async () => page.evaluate(() => getComputedStyle(document.querySelector('.ProseMirror')!).fontSize)).toBe('40px')

    // Applying a layout does not touch the size.
    const layouts = page.getByRole('button', { name: 'Layouts', exact: true })
    test.skip(await layouts.count() === 0, 'No layout is approved for this build')
    await layouts.click()
    const picker = page.getByRole('dialog', { name: 'Layouts' })
    await picker.getByRole('radio', { name: '1:1' }).click()
    await picker.getByRole('button', { name: /^Classic layout, Images, Writing and Music, 1:1/ }).click()
    await expect(picker).toBeHidden()
    const style = () => page.evaluate(() => {
      const el = document.querySelector('.ProseMirror')!
      const s = getComputedStyle(el)
      return [s.fontSize, s.lineHeight]
    })
    expect(await style()).toEqual(['40px', '52px'])

    // The screenshot view keeps the typography, and leaves the stored choice as it was.
    const geometry = (await describeCanvas(page)).panels.map(({ panelId, w, h }) => ({ panelId, w, h }))
    await page.getByRole('button', { name: 'Board and panel options' }).click()
    await page.getByRole('menuitem', { name: 'Prepare board for screenshot' }).click()
    await expect(page.locator('.app-chrome')).toBeHidden()
    await expect.poll(style).toEqual(['40px', '52px'])
    expect(await page.evaluate(() => window.localStorage.getItem('mic:notes-editor-font-size'))).toBe('social')
    expect((await describeCanvas(page)).panels.map(({ panelId, w, h }) => ({ panelId, w, h }))).toEqual(geometry)
  })
  test('Social compact is applied from the menu, keeps the typeface, survives a reload and holds in the screenshot view', async ({ page }) => {
    await openApp(page)
    const notes = await panelOfType(page, 'notes')
    const shape = await shapeOf(page, notes.panelId)
    const style = () => page.evaluate(() => {
      const s = getComputedStyle(document.querySelector('.ProseMirror')!)
      return [s.fontSize, s.lineHeight, s.fontFamily]
    })
    const family = (await style())[2]
    const geometry = (await describeCanvas(page)).panels.map(({ panelId, w, h }) => ({ panelId, w, h }))
    await shape.getByRole('button', { name: 'Writing panel actions' }).click()
    // Between Extra large and Social, in that order.
    const labels = await page.getByRole('group', { name: 'Text size' }).getByRole('menuitemradio').evaluateAll((nodes) => nodes.map((node) => node.getAttribute('aria-label') ?? node.textContent))
    expect(labels).toEqual(['Small', 'Medium', 'Large', 'Extra large', 'Social compact', 'Social', 'Social large'])
    await page.getByRole('menuitemradio', { name: 'Social compact', exact: true }).click()
    await page.keyboard.press('Escape')
    await expect.poll(style).toEqual(['36px', '46px', family])
    expect(await page.evaluate(() => window.localStorage.getItem('mic:notes-editor-font-size'))).toBe('social-compact')
    expect((await describeCanvas(page)).panels.map(({ panelId, w, h }) => ({ panelId, w, h }))).toEqual(geometry)

    await page.reload()
    await waitForCanvas(page)
    await expect.poll(style).toEqual(['36px', '46px', family])

    await page.getByRole('button', { name: 'Board and panel options' }).click()
    await page.getByRole('menuitem', { name: 'Prepare board for screenshot' }).click()
    await expect(page.locator('.app-chrome')).toBeHidden()
    await expect.poll(style).toEqual(['36px', '46px', family])
  })
})

test.describe('the link editor', () => {
  test('edits an existing link by placing the caret in it, and removes it', async ({ page }) => {
    const { body, bar } = await openWithTools(page)
    await body.click()
    await page.keyboard.type('a link')
    await page.keyboard.press('Control+a')
    await bar.getByRole('button', { name: 'Link' }).click()
    await page.getByRole('group', { name: 'Link' }).getByRole('textbox', { name: 'Link address' }).fill('old.example')
    await page.keyboard.press('Enter')
    const link = body.locator('a')
    await expect(link).toHaveAttribute('href', 'https://old.example')

    // The caret alone, nowhere selected, is enough: the popover already
    // knows which link that is, and comes back showing its address.
    const box = (await link.boundingBox())!
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
    const linkButton = bar.getByRole('button', { name: 'Link' })
    await expect(linkButton).toHaveAttribute('aria-pressed', 'true')
    await linkButton.click()
    const input = page.getByRole('group', { name: 'Link' }).getByRole('textbox', { name: 'Link address' })
    await expect(input).toHaveValue('https://old.example')
    await input.fill('new.example')
    await page.keyboard.press('Enter')
    await expect(link).toHaveAttribute('href', 'https://new.example')

    const { board } = await describeCanvas(page)
    await expect.poll(async () => (await readStorage(page, board!.id)).notes[0]?.content)
      .toBe('[a link](https://new.example)\n')

    // Removing goes back to plain words, not an empty bracket.
    const box2 = (await link.boundingBox())!
    await page.mouse.click(box2.x + box2.width / 2, box2.y + box2.height / 2)
    await linkButton.click()
    await page.getByRole('button', { name: 'Remove link' }).click()
    await expect(body.locator('a')).toHaveCount(0)
    await expect(body.locator('p')).toHaveText('a link')
    await expect.poll(async () => (await readStorage(page, board!.id)).notes[0]?.content)
      .toBe('a link\n')
  })

  test('Ctrl+K opens the popover, and Escape cancels without changing the document', async ({ page }) => {
    const { body } = await openWithTools(page)
    await body.click()
    await page.keyboard.type('select this phrase please')
    await page.keyboard.press('Control+Home')
    for (let i = 0; i < 2; i++) await page.keyboard.press('Shift+Control+ArrowRight')

    // The shortcut and the question "where is focus now?" in one evaluation,
    // so nothing can run in between: focus has to land in the same tick the
    // shortcut is handled. A frame's delay would send the first characters
    // of the address into the note, replacing the selected words.
    expect(await page.evaluate(() => {
      document.querySelector('.notes-editor-content')!.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true, cancelable: true }))
      return document.activeElement?.getAttribute('aria-label')
    })).toBe('Link address')
    const popover = page.getByRole('group', { name: 'Link' })
    await expect(popover).toBeVisible()
    await page.keyboard.type('should-not-apply.example')
    await page.keyboard.press('Escape')
    await expect(popover).toBeHidden()
    await expect(body.locator('a')).toHaveCount(0)

    const { board } = await describeCanvas(page)
    await expect.poll(async () => (await readStorage(page, board!.id)).notes[0]?.content)
      .toBe('select this phrase please\n')
  })

  test('the button is disabled with nothing to act on, on both bars', async ({ page }) => {
    const { body, bar } = await openWithTools(page)
    await body.click()
    await page.keyboard.type('no selection here')
    await expect(bar.getByRole('button', { name: 'Link' })).toBeDisabled()

    const box = (await body.boundingBox())!
    await page.mouse.click(box.x + 10, box.y + 10, { button: 'right' })
    const formatting = page.getByRole('toolbar', { name: 'Formatting' })
    await expect(formatting).toBeVisible()
    await expect(formatting.getByRole('button', { name: 'Link' })).toBeDisabled()
  })
})

test.describe('underline', () => {
  test('is written as HTML in the Markdown and read back from it', async ({ page }) => {
    await openApp(page)
    const notes = await panelOfType(page, 'notes')
    const body = noteBodyOf(await shapeOf(page, notes.panelId))
    await body.click()
    await page.keyboard.type('A firm word')
    // Back over "word" and underline it.
    for (let index = 0; index < 4; index++) await page.keyboard.press('Shift+ArrowLeft')
    await page.keyboard.press('Control+u')
    await expect(body.locator('u')).toHaveText('word')

    // Markdown has no underline, so the note carries the one thing it does
    // allow for what it lacks.
    const { board } = await describeCanvas(page)
    await expect.poll(async () => (await readStorage(page, board!.id)).notes[0]?.content)
      .toBe('A firm <u>word</u>\n')

    // And the tags come back as the mark, not as four literal characters.
    await page.reload()
    await waitForCanvas(page)
    const again = noteBodyOf(await shapeOf(page, (await panelOfType(page, 'notes')).panelId))
    await expect(again.locator('u')).toHaveText('word')
    await expect(again.locator('p')).toHaveText('A firm word')
  })

  test('the formatting bar offers it, and says when it is on', async ({ page }) => {
    await openApp(page)
    const notes = await panelOfType(page, 'notes')
    const shape = await shapeOf(page, notes.panelId)
    const body = noteBodyOf(shape)
    await body.click()
    await page.keyboard.type('underline me')
    await page.keyboard.press('Control+a')

    const bar = page.getByRole('toolbar', { name: 'Formatting' })
    const button = bar.getByRole('button', { name: 'Underline' })
    await body.click({ button: 'right' })
    await expect(button).toHaveAttribute('aria-pressed', 'false')
    await button.click()
    await expect(body.locator('u')).toHaveText('underline me')

    await body.click({ button: 'right' })
    await expect(button).toHaveAttribute('aria-pressed', 'true')
  })
})

test.describe('what a line is', () => {
  test('the bar turns a line into a heading and back, and says which it is', async ({ page }) => {
    await openApp(page)
    const notes = await panelOfType(page, 'notes')
    const body = noteBodyOf(await shapeOf(page, notes.panelId))
    await body.click()
    await page.keyboard.type('A line of writing')

    const bar = page.getByRole('toolbar', { name: 'Formatting' })
    const ask = async () => {
      const rect = (await body.boundingBox())!
      await page.mouse.click(rect.x + 30, rect.y + 12, { button: 'right' })
      await expect(bar).toBeVisible()
    }

    await ask()
    // Ordinary writing says so before anything is chosen.
    await expect(bar.getByRole('button', { name: 'Text', exact: true })).toHaveAttribute('aria-pressed', 'true')
    await bar.getByRole('button', { name: 'Subheading' }).click()
    await expect(body.locator('h2')).toHaveText('A line of writing')

    await ask()
    await expect(bar.getByRole('button', { name: 'Subheading' })).toHaveAttribute('aria-pressed', 'true')
    await expect(bar.getByRole('button', { name: 'Text', exact: true })).toHaveAttribute('aria-pressed', 'false')

    // And the way back, which the editor had no route to before.
    await bar.getByRole('button', { name: 'Text', exact: true }).click()
    await expect(body.locator('h2')).toHaveCount(0)
    const { board } = await describeCanvas(page)
    await expect.poll(async () => (await readStorage(page, board!.id)).notes[0]?.content).toBe('A line of writing\n')
  })

  test('the insert menu offers the way back too', async ({ page }) => {
    await openApp(page)
    const notes = await panelOfType(page, 'notes')
    const body = noteBodyOf(await shapeOf(page, notes.panelId))
    await body.click()
    await page.keyboard.type('## A subheading')
    await expect(body.locator('h2')).toHaveText('A subheading')

    // From the start of the line, so the trigger needs no space in front of
    // it and none is left behind when the item is chosen.
    await page.keyboard.press('Home')
    await page.keyboard.type('/text')
    const menu = page.getByRole('listbox', { name: 'Insert' })
    await menu.getByRole('option', { name: 'Text', exact: true }).click()
    await expect(body.locator('h2')).toHaveCount(0)
    const { board } = await describeCanvas(page)
    await expect.poll(async () => (await readStorage(page, board!.id)).notes[0]?.content).toBe('A subheading\n')
  })
})

test.describe('highlight', () => {
  test('is typed, shortcut or chosen, and written as the convention rather than a tag', async ({ page }) => {
    await openApp(page)
    const notes = await panelOfType(page, 'notes')
    const body = noteBodyOf(await shapeOf(page, notes.panelId))
    await body.click()

    // Typed, the way `*` makes an emphasis.
    await page.keyboard.type('Mark ==these words== as typed')
    await expect(body.locator('mark')).toHaveText('these words')

    // And by shortcut, on a selection.
    await page.keyboard.press('Enter')
    await page.keyboard.type('And a second line')
    await page.keyboard.press('Shift+Home')
    await page.keyboard.press('Control+Shift+h')
    await expect(body.locator('mark')).toHaveCount(2)

    // Written as the convention every reader of it knows, not as a tag: a
    // note that uses a highlight is still Markdown rather than Markdown
    // with HTML in it.
    const { board } = await describeCanvas(page)
    await expect.poll(async () => (await readStorage(page, board!.id)).notes[0]?.content)
      .toBe('Mark ==these words== as typed\n\n==And a second line==\n')

    // And read back as the mark, not as four equals signs in the prose.
    await page.reload()
    await waitForCanvas(page)
    const again = noteBodyOf(await shapeOf(page, (await panelOfType(page, 'notes')).panelId))
    await expect(again.locator('mark')).toHaveCount(2)
    await expect(again.locator('p').first()).toHaveText('Mark these words as typed')
  })

  test('the tools offer it, and say when it is on', async ({ page }) => {
    await openApp(page)
    const notes = await panelOfType(page, 'notes')
    const shape = await shapeOf(page, notes.panelId)
    const body = noteBodyOf(shape)
    await body.click()
    await page.keyboard.type('worth coming back to')
    await page.keyboard.press('Control+a')

    const bar = page.getByRole('toolbar', { name: 'Formatting' })
    await body.click({ button: 'right' })
    const button = bar.getByRole('button', { name: 'Highlight' })
    await expect(button).toHaveAttribute('aria-pressed', 'false')
    await button.click()
    await expect(body.locator('mark')).toHaveText('worth coming back to')

    await body.click({ button: 'right' })
    await expect(bar.getByRole('button', { name: 'Highlight' })).toHaveAttribute('aria-pressed', 'true')
  })

  test('leaves an equals sign alone where it is arithmetic', async ({ page }) => {
    await openApp(page)
    const notes = await panelOfType(page, 'notes')
    const body = noteBodyOf(await shapeOf(page, notes.panelId))
    await body.click()
    // A space against a marker is not a highlight, which is the rule every
    // reader of this convention applies. Without it, any later pair on the
    // line closed a highlight over everything between the two.
    await page.keyboard.type('a == b and c == d')
    await expect(body.locator('mark')).toHaveCount(0)

    const { board } = await describeCanvas(page)
    await expect.poll(async () => (await readStorage(page, board!.id)).notes[0]?.content)
      .toBe('a == b and c == d\n')
  })

  test('leaves the markers alone inside code, where they are characters', async ({ page }) => {
    await openApp(page)
    const notes = await panelOfType(page, 'notes')
    const shape = await shapeOf(page, notes.panelId)
    await shape.getByRole('button', { name: 'Writing panel actions' }).click()
    await page.getByRole('menuitem', { name: 'Open markdown file' }).click()
    await shape.locator('input.visually-hidden-file-input').setInputFiles(EQUALS_FIXTURE)

    // Code is a node of its own, carrying a value rather than text children,
    // so the split never reaches inside it.
    const body = noteBodyOf(await shapeOf(page, notes.panelId))
    await expect(body.locator('code')).toHaveText('x ==y== z')
    await expect(body.locator('mark')).toHaveCount(1)
    await expect(body.locator('mark')).toHaveText('this one')
  })
})

test.describe('emoji', () => {
  test('a colon and a word find one, and Enter puts it in the writing', async ({ page }) => {
    await openApp(page)
    const notes = await panelOfType(page, 'notes')
    const body = noteBodyOf(await shapeOf(page, notes.panelId))
    await body.click()
    const menu = page.getByRole('listbox', { name: 'Insert' })

    // A bare colon is punctuation, not a menu.
    await page.keyboard.type('Ready ')
    await page.keyboard.type(':')
    await expect(menu).toBeHidden()

    await page.keyboard.type('tick')
    await expect(menu).toBeVisible()
    await expect(menu.getByRole('option', { name: 'Done' })).toHaveAttribute('aria-selected', 'true')
    await page.keyboard.press('Enter')
    await expect(menu).toBeHidden()

    const { board } = await describeCanvas(page)
    await expect.poll(async () => (await readStorage(page, board!.id)).notes[0]?.content).toBe('Ready ✅\n')
  })

  test('the insert menu opens the whole list for anyone who has not met the colon', async ({ page }) => {
    await openApp(page)
    const notes = await panelOfType(page, 'notes')
    const body = noteBodyOf(await shapeOf(page, notes.panelId))
    await body.click()
    const menu = page.getByRole('listbox', { name: 'Insert' })

    await page.keyboard.type('/emoji')
    await menu.getByRole('option', { name: 'Emoji', exact: true }).click()
    // The same list typing `:` would have given, and more than a screenful
    // of it, which is why the menu scrolls.
    await expect(menu).toBeVisible()
    expect(await menu.getByRole('option').count()).toBeGreaterThan(50)
    await menu.getByRole('option', { name: 'Warning' }).click()

    const { board } = await describeCanvas(page)
    await expect.poll(async () => (await readStorage(page, board!.id)).notes[0]?.content).toBe('⚠️\n')
  })
})

test.describe('opening a markdown file', () => {
  test('becomes a new note named by its first line, leaving the open one alone', async ({ page }) => {
    await openApp(page)
    const notes = await panelOfType(page, 'notes')
    const shape = await shapeOf(page, notes.panelId)
    const body = noteBodyOf(shape)
    await body.click()
    await page.keyboard.type('Already written here')

    await shape.getByRole('button', { name: 'Writing panel actions' }).click()
    await page.getByRole('menuitem', { name: 'Open markdown file' }).click()
    await shape.locator('input.visually-hidden-file-input').setInputFiles(MARKDOWN_FIXTURE)

    const opened = noteBodyOf(await shapeOf(page, notes.panelId))
    await expect(opened.locator('h1')).toHaveText('A heading from the file')
    await expect(opened.locator('p strong')).toHaveText('prose')
    await expect(shape.getByRole('combobox', { name: 'Choose a note' })).toHaveValue(/.+/)
    // Named by the heading the file opens with, not by the file's own name:
    // the first line names the note, and the file brought one with it.
    await expect.poll(async () => {
      const { board } = await describeCanvas(page)
      return (await readStorage(page, board!.id)).notes.map((note) => note.title).sort()
    }).toEqual(['A heading from the file', 'Already written here'])

    // The note that was open is still there, with its own words.
    const { board } = await describeCanvas(page)
    await expect.poll(async () => (await readStorage(page, board!.id)).notes.map((note) => note.content).sort())
      .toEqual(['# A heading from the file\n\nWith **prose** under it.\n', 'Already written here\n'])
  })
})

test.describe('a note from before the structured document existed', () => {
  /**
   * Every note currently stored by any user of this app was written before
   * `document` existed on a Note: `content` (Markdown) alone, with no
   * structured document beside it. NotesEditor.tsx is written to fall back to
   * the Markdown in exactly that case, but nothing had exercised the path --
   * this is the shape every real note is in, not a hypothetical one.
   */
  test('opens intact from its Markdown alone', async ({ page }) => {
    await openApp(page)
    const notes = await panelOfType(page, 'notes')
    const body = noteBodyOf(await shapeOf(page, notes.panelId))
    await body.click()
    await page.keyboard.type('placeholder')

    // The app saves a board after the edit. Rewriting the stored record
    // before that lands would just have the app's own save overwrite it, so
    // this waits for the placeholder to be the settled content first.
    const { board } = await describeCanvas(page)
    await expect.poll(async () => (await readStorage(page, board!.id)).notes[0]?.content)
      .toBe('placeholder\n')

    // Rewritten from outside the app's own code, the way an old record
    // actually looks: `content` only, no `document` key at all.
    const rewritten = await page.evaluate(async (markdown) => {
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open('my-states')
        request.onsuccess = () => resolve(request.result)
        request.onerror = () => reject(request.error)
      })
      const all = await new Promise<Array<Record<string, unknown>>>((resolve, reject) => {
        const request = db.transaction('notes').objectStore('notes').getAll()
        request.onsuccess = () => resolve(request.result)
        request.onerror = () => reject(request.error)
      })
      const note = all[0]
      delete note.document
      note.content = markdown
      await new Promise<void>((resolve, reject) => {
        const request = db.transaction('notes', 'readwrite').objectStore('notes').put(note)
        request.onsuccess = () => resolve()
        request.onerror = () => reject(request.error)
      })
      db.close()
      return { hasDocument: 'document' in note }
    }, LEGACY_MARKDOWN)
    expect(rewritten.hasDocument).toBe(false)

    await page.reload()
    await waitForCanvas(page)
    const again = noteBodyOf(await shapeOf(page, (await panelOfType(page, 'notes')).panelId))

    // The record kept a name of its own, and an old note with a separate title
    // and a headed body keeps both: its name becomes the first line.
    await expect(again.locator('h1')).toHaveText(['placeholder', 'A heading from before'])
    await expect(again.locator('strong')).toHaveText('bold')
    await expect(again.locator('em')).toHaveText('italic')
    await expect(again.locator('a')).toHaveAttribute('href', 'https://example.com')
    await expect(again.locator('blockquote')).toContainText('A quotation')
    await expect(again.locator('ul li')).toHaveCount(2)
    await expect(again.locator('ol li')).toHaveCount(2)
    await expect(again.locator('code')).toHaveText('code')
    await expect(again.locator('hr')).toHaveCount(1)
    await expect(again.locator('p').last()).toHaveText('The last paragraph.')
  })

  /**
   * A stored document holding an element the editor no longer has (here the
   * removed picture-from-a-panel embed) cannot be read. The note must still
   * open, from its Markdown. This once left the panel empty: Milkdown waits
   * for a failed creation to finish before destroying it, so the fallback
   * never ran.
   */
  test('opens from its Markdown when its stored document holds an element the editor no longer has', async ({ page }) => {
    await openApp(page)
    const notes = await panelOfType(page, 'notes')
    const body = noteBodyOf(await shapeOf(page, notes.panelId))
    await body.click()
    await page.keyboard.type('placeholder')
    const { board } = await describeCanvas(page)
    await expect.poll(async () => (await readStorage(page, board!.id)).notes[0]?.content).toBe('placeholder\n')

    await page.evaluate(async () => {
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open('my-states')
        request.onsuccess = () => resolve(request.result)
        request.onerror = () => reject(request.error)
      })
      const all = await new Promise<Array<Record<string, unknown>>>((resolve, reject) => {
        const request = db.transaction('notes').objectStore('notes').getAll()
        request.onsuccess = () => resolve(request.result)
        request.onerror = () => reject(request.error)
      })
      const note = all[0]
      note.content = 'Kept words.\n\n[Images: a picture](my-states://panel/panel-gone?image=img-1)\n'
      note.document = { schemaVersion: 1, doc: { type: 'doc', content: [
        { type: 'paragraph', content: [{ type: 'text', text: 'Kept words.' }] },
        { type: 'panelEmbed', attrs: { panelId: 'panel-gone', title: 'Images: a picture', imageId: 'img-1', width: 100 } },
      ] } }
      await new Promise<void>((resolve, reject) => {
        const request = db.transaction('notes', 'readwrite').objectStore('notes').put(note)
        request.onsuccess = () => resolve()
        request.onerror = () => reject(request.error)
      })
      db.close()
    })

    await page.reload()
    await waitForCanvas(page)
    const again = noteBodyOf(await shapeOf(page, (await panelOfType(page, 'notes')).panelId))
    await expect(again.locator('p').first()).toHaveText('Kept words.')
    // And it can be written in: the next save replaces the unreadable document.
    await again.locator('p').first().click()
    await page.keyboard.press('End')
    await page.keyboard.type(' More.')
    await expect.poll(async () => (await readStorage(page, board!.id)).notes[0]?.content).toContain('Kept words. More.')
  })
})

const LEGACY_MARKDOWN = [
  '# A heading from before',
  '',
  'Some **bold** and *italic* prose with a [link](https://example.com) in it.',
  '',
  '> A quotation',
  '',
  '* first',
  '* second',
  '',
  '1. one',
  '2. two',
  '',
  'Inline `code` and a rule:',
  '',
  '***',
  '',
  'The last paragraph.',
  '',
].join('\n')

/** Read from disk: built in memory it would need a Buffer, and node's types are not in this project. */
const MARKDOWN_FIXTURE = 'browser-tests/fixtures/Kept from elsewhere.md'
const EQUALS_FIXTURE = 'browser-tests/fixtures/equals.md'
const PICTURE_FOLDER_FIXTURE = 'browser-tests/fixtures/picture-folder'

