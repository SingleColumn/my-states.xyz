import { expect, test, type Page } from '@playwright/test'
import { describeCanvas, dispatch, openApp } from './helpers'

/**
 * The heading on every panel's header is one size in every panel, whatever the
 * panel's own size (--panel-heading-size, design-tokens.css), so panels of
 * different sizes side by side -- a layout -- do not carry different headings.
 * Only the heading is fixed: the rest of the type ladder stays fluid.
 */

test.setTimeout(120_000)

type Sizes = { headings: Record<string, string>; trackTitle: string | null; noteHeading: string | null }

/** The computed size of each shown panel's heading, a Music track title, and a heading inside the written note. */
const read = (page: Page): Promise<Sizes> => page.evaluate(() => {
  const headings: Record<string, string> = {}
  for (const shape of document.querySelectorAll<HTMLElement>('.tl-shape')) {
    const title = shape.querySelector<HTMLElement>('.card-header .card-title')
    if (title && title.getBoundingClientRect().width > 0) headings[title.textContent!.trim()] = getComputedStyle(title).fontSize
  }
  const track = document.querySelector<HTMLElement>('.track-title')
  const noteHeading = document.querySelector<HTMLElement>('.notes-editor-content h1')
  return { headings, trackTitle: track ? getComputedStyle(track).fontSize : null, noteHeading: noteHeading ? getComputedStyle(noteHeading).fontSize : null }
})

/**
 * The heading size of each type scale (design-tokens.css). A theme chooses its scale (terminal is compact, paper is spacious),
 * so the size to expect is the one for the scale this page is on, not a fixed 21px.
 */
const HEADING_SIZE_BY_SCALE: Record<string, string> = { compact: '18px', standard: '21px', spacious: '25px' }
const headingSizeOnThisPage = (page: Page) => page.evaluate((sizes) => sizes[document.documentElement.dataset.typeScale || 'standard'], HEADING_SIZE_BY_SCALE)

const track = { id: 't1', uri: 'spotify:track:t1', name: 'Both Sides Now', artists: 'Joni Mitchell', album: 'Clouds', url: 'https://open.spotify.com/track/t1', image: null, durationMs: 180000 }

test('panel headings are one size across panels of very different sizes; content type is untouched', async ({ page }) => {
  await openApp(page)
  const panels = (await describeCanvas(page)).panels
  const id = (type: string) => panels.find((p) => p.type === type)!.panelId
  await dispatch(page, { kind: 'note.setContent', panelId: id('notes'), content: '# A heading\n\nSome words.' })
  await dispatch(page, { kind: 'panel.update', panelId: id('spotify'), config: { track } })
  // The track title is drawn once the song has been applied: wait for it rather than for a while.
  await expect(page.locator('.track-title')).toBeVisible()
  await expect(page.locator('.notes-editor-content h1')).toBeVisible()
  await page.waitForTimeout(500)
  const ordinary = await read(page)
  expect(Object.keys(ordinary.headings).sort()).toEqual(['Images', 'Music', 'Writing'])
  const headingSize = await headingSizeOnThisPage(page)
  expect(headingSize).toBeTruthy()
  expect(new Set(Object.values(ordinary.headings))).toEqual(new Set([headingSize]))

  // Very different panel sizes: a large Writing panel (which used to grow its heading to about 40px) and a small one.
  await dispatch(page, { kind: 'panel.resize', panelId: id('notes'), w: 1400, h: 1000 })
  await dispatch(page, { kind: 'panel.resize', panelId: id('slideshow'), w: 320, h: 260 })
  await dispatch(page, { kind: 'panel.resize', panelId: id('spotify'), w: 900, h: 700 })
  await expect(page.locator('.track-title')).toBeVisible()
  await page.waitForTimeout(500)
  const varied = await read(page)
  expect(new Set(Object.values(varied.headings))).toEqual(new Set([headingSize]))

  // Content type is untouched. A Music track title is still fluid, so it grows with its panel; a heading inside the written
  // note follows the writer's own text size (1.5 x 19px), not the panel, as before.
  expect(parseFloat(varied.trackTitle!)).toBeGreaterThan(parseFloat(ordinary.trackTitle!))
  expect(varied.noteHeading).toBe(ordinary.noteHeading)
  expect(ordinary.noteHeading).toBe('28.5px')
})

test('the type scale a theme chooses still decides the heading size, and it is still one size across panels', async ({ page }) => {
  await openApp(page)
  for (const [scale, size] of [['compact', '18px'], ['spacious', '25px']] as const) {
    await page.evaluate((scale) => { document.documentElement.dataset.typeScale = scale }, scale)
    await page.waitForTimeout(300)
    expect(new Set(Object.values((await read(page)).headings)), scale).toEqual(new Set([size]))
  }
})
