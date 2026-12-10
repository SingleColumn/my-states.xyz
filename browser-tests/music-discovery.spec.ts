import { expect, test, type Page } from '@playwright/test'
import { cameraZoom, choosePanelMenuItem, describeCanvas, dispatch, expectCanvasSaved, openApp, panelOfType, shapeOf, waitForCanvas } from './helpers'

/**
 * The Music panel as every visitor has it: no account with this app, and no
 * Spotify sign-in inside it (removed in 451e984). Searching and suggestions go
 * to this app's own endpoints, answered by the mocks below; what is chosen is
 * played by Spotify's own Embed player, which logs in, if at all, on
 * Spotify's site in a tab of its own.
 *
 * Spotify itself is never reached. Where a player is needed, Spotify's
 * iframe API is a stand-in (`withStandInPlayer`) that records what it is
 * asked to load: these tests establish what the app hands Spotify's player,
 * not that Spotify plays audio (R1 report, section F).
 *
 * R1: the tests for the removed "Connect Spotify" sign-in -- its invitation
 * glow, its return context, its failed-sign-in recovery -- are gone with it;
 * the ones about search, choice and layout now test the current panel.
 */

const playlistResults = [
  ['r1', 'Rain on Glass'],
  ['r2', 'Rain at Night'],
  ['r3', 'Rainy Window'],
] as const

const curatedIds = ['c1', 'c2', 'c3', 'c4', 'c5', 'c6']

function playlistSummary(id: string, name: string) {
  return {
    id,
    name,
    uri: `spotify:playlist:${id}`,
    url: `https://open.spotify.com/playlist/${id}`,
    image: null,
    owner: 'Someone',
    trackCount: 40,
  }
}

/**
 * The curated pool is a source file, and it ships empty so that no
 * invented Spotify id is ever shipped. The dev server hands its modules over
 * as JavaScript, so a pool for the duration of one test is a reply to the
 * request for that module — the panel then reads it exactly as it reads the
 * real one.
 */
async function withCuratedPool(page: Page, ids: readonly string[]) {
  await page.route('**/src/config/spotifyCuratedPlaylists*', async (route) => {
    await route.fulfill({
      contentType: 'text/javascript',
      body: `export const curatedSpotifyPlaylists = ${JSON.stringify(ids.map((id) => ({ id, category: id })))};\n`,
    })
  })
}

/** This app's own discovery endpoints, answered without touching Spotify. */
async function withDiscovery(page: Page) {
  const calls: string[] = []

  await page.route('**/api/spotify/search*', async (route) => {
    calls.push(route.request().url())
    const url = new URL(route.request().url())
    const body = url.searchParams.get('type') === 'track'
      ? { items: [{ id: 't1', name: 'Xtal', uri: 'spotify:track:t1', url: 'https://open.spotify.com/track/t1', image: null, artists: 'Aphex Twin', album: 'SAW 85-92', durationMs: 293_000 }] }
      : { items: playlistResults.map(([id, name]) => playlistSummary(id, name)), hasMore: false }
    await route.fulfill({ json: body })
  })

  // Metadata for whatever ids are asked about, so a test's pool and the
  // cards it produces cannot drift apart.
  await page.route('**/api/spotify/playlists*', async (route) => {
    calls.push(route.request().url())
    const ids = new URL(route.request().url()).searchParams.get('ids')?.split(',') ?? []
    await route.fulfill({ json: { items: ids.map((id) => playlistSummary(id, `Playlist ${id}`)) } })
  })

  // Nothing in this panel may reach Spotify itself without a session. A
  // request that does is a failure, not a slow test.
  await page.route('**://*.spotify.com/**', async (route) => {
    calls.push(route.request().url())
    await route.abort()
  })

  return { calls }
}

async function openMusicPanel(page: Page) {
  await openApp(page)
  const music = await panelOfType(page, 'spotify')
  return { music, shape: await shapeOf(page, music.panelId) }
}

test.describe('the Music panel, before Spotify is connected', () => {
  test('opens on a working search and its suggestions, not on a login wall', async ({ page }) => {
    const { calls } = await withDiscovery(page)
    await withCuratedPool(page, curatedIds)
    const { shape } = await openMusicPanel(page)

    await expect(shape.getByLabel('Search playlists')).toBeVisible()
    await expect(shape.getByText('Suggested for this session')).toBeVisible()
    await expect(shape.locator('.suggestion-card')).toHaveCount(6)
    // No sign-in inside the app (removed in 451e984): the only login is Spotify's own, in a tab of its own.
    await expect(shape.getByRole('button', { name: /connect spotify/i })).toHaveCount(0)
    await expect(shape.getByText('Play a playlist')).toHaveCount(0)

    expect(calls.every((url) => url.includes('/api/spotify/'))).toBe(true)
  })

  test('replaces the suggestions with results as someone types, and gives them back', async ({ page }) => {
    await withDiscovery(page)
    await withCuratedPool(page, curatedIds)
    const { shape } = await openMusicPanel(page)
    await expect(shape.locator('.suggestion-card')).toHaveCount(6)

    await shape.getByLabel('Search playlists').fill('rain')
    await expect(shape.getByRole('button', { name: /Rain on Glass/ })).toBeVisible()
    await expect(shape.getByText('Suggested for this session')).toHaveCount(0)

    await shape.getByLabel('Search playlists').fill('')
    await expect(shape.getByText('Suggested for this session')).toBeVisible()
    await expect(shape.locator('.suggestion-card')).toHaveCount(6)
  })

  test('every suggestion and search result links back to it on Spotify, beside the cover rather than on it', async ({ page }) => {
    // Spotify's Developer Policy II.4.2: its cover art and names come with a link back to them on Spotify;
    // its branding rules: nothing laid over the cover art.
    await withDiscovery(page)
    await withCuratedPool(page, curatedIds)
    const { shape } = await openMusicPanel(page)
    const linksIn = (selector: string) => shape.locator(`${selector} .spotify-link-back`)
    const check = async (selector: string, art: string, text: string) => {
      const choices = shape.locator(selector)
      const count = await choices.count()
      expect(count).toBeGreaterThan(0)
      await expect(linksIn(selector)).toHaveCount(count)
      for (let index = 0; index < count; index++) {
        const choice = choices.nth(index)
        const link = choice.locator('.spotify-link-back')
        // A short panel scrolls its cards, and a card can be taller than the room: each link is checked
        // scrolled into view, where someone would reach it.
        await link.scrollIntoViewIfNeeded()
        await expect(link).toHaveAttribute('href', /^https:\/\/open\.spotify\.com\//)
        await expect(link).toHaveAttribute('target', '_blank')
        await expect(link).toHaveAccessibleName(/^Listen to .+ on Spotify$/)
        // A link inside a button is neither valid nor reachable on its own.
        expect(await link.evaluate((node) => node.closest('button') === null)).toBe(true)
        // The name's own text, not its box: the box includes the padding kept clear for the link.
        const textOnly = () => choice.locator(text).evaluate((node) => { const range = document.createRange(); range.selectNodeContents(node); const r = range.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height } })
        const [linkBox, artBox, textBox] = await Promise.all([link.boundingBox(), choice.locator(art).first().boundingBox(), textOnly()])
        const overlaps = (a: typeof linkBox, b: typeof linkBox) => Boolean(a && b && a.x < b.x + b.width - 0.5 && b.x < a.x + a.width - 0.5 && a.y < b.y + b.height - 0.5 && b.y < a.y + a.height - 0.5)
        expect(overlaps(linkBox, artBox), 'the link is not on the cover').toBe(false)
        expect(overlaps(linkBox, textBox), 'the link does not cover the name').toBe(false)
        // The link is the thing under its own centre, so it can be clicked.
        const hit = await link.evaluate((node) => { const r = node.getBoundingClientRect(); const top = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2); return top !== null && node.contains(top) ? 'link' : `${top?.tagName}.${top?.className} at ${Math.round(r.x)},${Math.round(r.y)} ${Math.round(r.width)}x${Math.round(r.height)}` })
        expect(hit).toBe('link')
      }
    }
    await expect(shape.locator('.suggestion-card')).toHaveCount(6)
    await check('.spotify-choice.is-card', 'img, .suggestion-card-art', 'strong')

    await shape.getByLabel('Search playlists').fill('rain')
    await expect(shape.getByRole('button', { name: /Rain on Glass/ })).toBeVisible()
    await check('.spotify-choice.is-row', '.playlist-option > img, .playlist-option > div', '.playlist-option strong')
    // Choosing is still the card's own button: the link sits beside it.
    await shape.getByRole('button', { name: /Rain on Glass/ }).click()
    await expect(shape.locator('.playlist-option.is-current')).toHaveCount(1)
  })

  test('the footer credits Spotify with its official logo, white on a dark theme and black on a light one, and its links stay on one line', async ({ page }) => {
    await withDiscovery(page)
    await withCuratedPool(page, curatedIds)
    const { shape } = await openMusicPanel(page)
    const footer = shape.locator('.card-footer')
    const shownLogo = footer.locator('.spotify-logo:visible')
    const checkLogo = async (file: string) => {
      await expect(shownLogo).toHaveCount(1)
      await expect(shownLogo).toHaveAttribute('src', `/brand/spotify/${file}`)
      await expect(shownLogo).toHaveAttribute('alt', 'Spotify')
      // Loaded, and no narrower than the 70 px Spotify's guidelines set.
      await expect.poll(() => shownLogo.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0)).toBe(true)
      expect(await shownLogo.evaluate((img: HTMLImageElement) => img.offsetWidth)).toBeGreaterThanOrEqual(70)
      // Clear space of half the icon's height (about 10 px at 21 px high) to the links beside it.
      const gap = await shownLogo.evaluate((img) => {
        const mine = img.getBoundingClientRect()
        const others = [...img.closest('.card-footer')!.querySelectorAll('a, button, .card-footer-meta')].map((node) => node.getBoundingClientRect()).filter((r) => r.width > 0)
        return Math.min(...others.map((r) => (r.left >= mine.right ? r.left - mine.right : mine.left >= r.right ? mine.left - r.right : -1)))
      })
      expect(gap).toBeGreaterThanOrEqual(9.5)
    }
    await expect(footer.getByRole('button', { name: 'Previews without a login' })).toHaveText('Previews')
    await expect(footer.getByRole('link', { name: 'Log in to Spotify' })).toHaveText('Log in')
    for (const control of [footer.getByRole('button', { name: 'Previews without a login' }), footer.getByRole('link', { name: 'Log in to Spotify' })]) {
      const lines = await control.evaluate((node) => { const range = document.createRange(); range.selectNodeContents(node); return new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size })
      expect(lines, 'the footer link is one line').toBe(1)
    }
    // A dark theme is chosen here, not assumed: the themed projects start the page on a light one (Paper), which rightly shows the black logo.
    await dispatch(page, { kind: 'appearance.setBoardTheme', themeId: 'minimal' })
    await expect.poll(() => page.evaluate(() => document.documentElement.dataset.themeMode)).toBe('dark')
    await checkLogo('Spotify_Full_Logo_RGB_White.png')

    await dispatch(page, { kind: 'appearance.setBoardTheme', themeId: 'paper' })
    await expect.poll(() => page.evaluate(() => document.documentElement.dataset.themeMode)).toBe('light')
    await checkLogo('Spotify_Full_Logo_RGB_Black.png')
  })

  test('clearing a search gives the cover back its full room', async ({ page }) => {
    await withDiscovery(page)
    const { music, shape } = await openMusicPanel(page)
    await dispatch(page, { kind: 'panel.update', panelId: music.panelId, config: { playlist: { id: 'p1', uri: 'spotify:playlist:p1', name: 'Dune', url: 'https://open.spotify.com/playlist/p1' } } })
    const card = shape.locator('.spotify-chosen.is-featured')
    await expect(card).toBeVisible()
    const heightOf = () => card.evaluate((node: HTMLElement) => node.offsetHeight)
    await expect.poll(heightOf).toBeGreaterThan(0)
    const before = await heightOf()

    await shape.getByLabel('Search playlists').fill('rain')
    await expect(shape.locator('.playlist-list')).toHaveAttribute('style', /min-height/)
    await shape.getByLabel('Search playlists').fill('')

    await expect(card).toBeVisible()
    await expect(card).not.toHaveAttribute('style', /.+/)
    expect(await heightOf()).toBe(before)
  })

  test('deals another set of suggestions without reloading or connecting', async ({ page }) => {
    await withDiscovery(page)
    await withCuratedPool(page, [...curatedIds, 'c7', 'c8', 'c9', 'c10'])
    const { shape } = await openMusicPanel(page)
    await expect(shape.locator('.suggestion-card')).toHaveCount(6)

    const before = await shape.locator('.suggestion-card strong').allInnerTexts()
    await shape.getByRole('button', { name: 'Shuffle suggestions' }).click()

    await expect.poll(async () => shape.locator('.suggestion-card strong').allInnerTexts())
      .not.toEqual(before)
    expect(page.url()).toContain('127.0.0.1')
  })
})

/**
 * Spotify's iframe API, stood in for: a frame titled "Test player" in place of
 * Spotify's, and a record of every entity the app asks it to load. Registered
 * after `withDiscovery`, so it takes precedence over that blanket refusal.
 */
async function withStandInPlayer(page: Page, behaviour: 'loads' | 'fails' = 'loads') {
  await page.route('https://open.spotify.com/embed/iframe-api/v1', (route) => behaviour === 'fails'
    ? route.abort()
    : route.fulfill({
      contentType: 'application/javascript',
      body: `(() => { window.__embedLoads = window.__embedLoads || []; const api = { createController(element, options, callback) { window.__embedLoads.push(options.uri); const frame = document.createElement('iframe'); frame.title = 'Test player'; frame.srcdoc = '<button>Play</button>'; frame.style.border = '0'; element.replaceWith(frame); callback({ loadEntity(uri) { window.__embedLoads.push(uri) }, play() {}, pause() {}, resume() {}, togglePlay() {}, addListener() {}, destroy() { frame.remove() } }) } }; if (window.onSpotifyIframeApiReady) window.onSpotifyIframeApiReady(api) })()`,
    }))
}
const embedLoads = (page: Page) => page.evaluate(() => (window as unknown as { __embedLoads?: string[] }).__embedLoads ?? [])
const musicConfig = async (page: Page, panelId: string) => (await describeCanvas(page)).panels.find((panel) => panel.panelId === panelId)?.config as { playlist: { id: string | null; name: string | null } } | undefined
/** Hides the previews card for good, as a visitor can, so it does not cover the panel in tests about something else. */
const withoutPreviewCard = (page: Page) => page.addInitScript(() => window.localStorage.setItem('mic:spotify-preview-notice-hidden', '1'))

test.describe('the Music panel, choosing music', () => {
  // A click on a result is not a disguised login: it chooses the music, the
  // page stays where it is, and Spotify's own player is handed that music.
  test('chooses a playlist without leaving the page, and hands it to Spotify\'s player', async ({ page }) => {
    await withDiscovery(page)
    await withStandInPlayer(page)
    await withoutPreviewCard(page)
    const { shape, music } = await openMusicPanel(page)
    const urlBefore = page.url()

    await shape.getByLabel('Search playlists').fill('rain')
    await shape.getByRole('button', { name: /Rain on Glass/ }).click()

    await expect.poll(async () => (await musicConfig(page, music.panelId))?.playlist).toMatchObject({ id: 'r1', name: 'Rain on Glass' })
    expect(page.url()).toBe(urlBefore)
    await expect(shape.frameLocator('iframe[title="Test player"]').getByRole('button', { name: 'Play' })).toBeVisible()
    expect(await embedLoads(page)).toContain('spotify:playlist:r1')
    // The way to whole songs sits under the player: Spotify's own login, in a tab of its own.
    const login = shape.getByRole('link', { name: 'Log in to Spotify to hear whole songs' })
    await expect(login).toHaveAttribute('href', 'https://accounts.spotify.com/login')
    await expect(login).toHaveAttribute('target', '_blank')
    await expect(shape.getByRole('button', { name: /connect spotify/i })).toHaveCount(0)
  })

  // A dropdown beside the field made it the narrower half of its row. What the
  // search looks for is a setting, so it lives in the panel's menu and the
  // field runs the full width of the row, as wide as the buttons that come
  // under it once something is chosen.
  test('gives the search field the whole row, with the search type in the panel menu', async ({ page }) => {
    await withDiscovery(page)
    await withStandInPlayer(page)
    await withoutPreviewCard(page)
    const { shape } = await openMusicPanel(page)

    await expect(shape.getByLabel('Search type')).toHaveCount(0)
    await expect(shape.locator('.panel-body select')).toHaveCount(0)
    // The actions under the field (Reset panel, Hide search) come with a choice.
    await expect(shape.locator('.spotify-search-actions')).toHaveCount(0)
    await shape.getByLabel('Search playlists').fill('rain')
    await shape.getByRole('button', { name: /Rain on Glass/ }).click()
    await shape.getByLabel('Search playlists').fill('')

    const field = await shape.getByLabel('Search playlists').boundingBox()
    const buttons = await shape.locator('.spotify-search-actions').boundingBox()
    expect(field && buttons).toBeTruthy()
    expect(Math.abs(field!.x - buttons!.x)).toBeLessThanOrEqual(1)
    expect(Math.abs(field!.width - buttons!.width)).toBeLessThanOrEqual(1)

    await choosePanelMenuItem(shape, 'Search for songs')
    await expect(shape.getByLabel('Search songs')).toBeVisible()
    await expect(shape.getByLabel('Search playlists')).toHaveCount(0)
  })

  // The focus ring reaches out past the field by its width plus its offset.
  // With only the row gap beneath it the ring ended a few pixels from the
  // buttons and looked like it was touching them.
  test('keeps the focus ring of the search field clear of the buttons under it', async ({ page }) => {
    await withDiscovery(page)
    await withStandInPlayer(page)
    await withoutPreviewCard(page)
    const { shape } = await openMusicPanel(page)
    const field = shape.getByLabel('Search playlists')
    await field.fill('rain')
    await shape.getByRole('button', { name: /Rain on Glass/ }).click()
    await field.fill('rain')
    await field.focus()
    await expect(field).toBeFocused()

    const zoom = await cameraZoom(page)
    const measured = await field.evaluate((element) => {
      const style = getComputedStyle(element)
      const buttons = element.closest('.panel-body')!.querySelector('.spotify-search-actions')!
      return {
        reach: Number.parseFloat(style.outlineWidth) + Number.parseFloat(style.outlineOffset),
        gap: buttons.getBoundingClientRect().top - element.getBoundingClientRect().bottom,
        betweenButtons: Number.parseFloat(getComputedStyle(buttons).columnGap),
      }
    })

    expect(measured.reach).toBeGreaterThan(0)
    expect(measured.gap / zoom - measured.reach).toBeGreaterThanOrEqual(measured.betweenButtons - 0.5)
  })

  // The music saved in a board is part of the board: someone opening an
  // imported or shared board chose it along with the board.
  test('plays a playlist saved in the board, and a new choice replaces it', async ({ page }) => {
    await withDiscovery(page)
    await withStandInPlayer(page)
    await withoutPreviewCard(page)
    const { shape, music } = await openMusicPanel(page)
    await dispatch(page, {
      kind: 'panel.update',
      panelId: music.panelId,
      config: { playlist: { id: 's1', uri: 'spotify:playlist:s1', name: 'Saved Earlier', url: 'https://open.spotify.com/playlist/s1', image: null } },
    })
    await expect.poll(async () => (await musicConfig(page, music.panelId))?.playlist).toMatchObject({ id: 's1', name: 'Saved Earlier' })
    await expect(shape.locator('.card-footer-meta')).toHaveText('Saved Earlier')
    await expect.poll(() => embedLoads(page)).toContain('spotify:playlist:s1')

    await shape.getByLabel('Search playlists').fill('rain')
    await shape.getByRole('button', { name: /Rain on Glass/ }).click()
    await expect(shape.locator('.card-footer-meta')).toHaveText('Rain on Glass')
    await expect.poll(() => embedLoads(page)).toContain('spotify:playlist:r1')
    // One player throughout: the new choice is loaded into it, not a second frame.
    await expect(shape.locator('iframe[title="Test player"]')).toHaveCount(1)
  })

  test('still lays itself out when the panel is made small, and in the focus view', async ({ page }) => {
    await withDiscovery(page)
    await withStandInPlayer(page)
    await withoutPreviewCard(page)
    await withCuratedPool(page, curatedIds)
    const { shape, music } = await openMusicPanel(page)
    await expect(shape.locator('.suggestion-card')).toHaveCount(6)

    // The results list measures itself against the room it has: a search,
    // then a much smaller panel, used to leave a sliced row or push the
    // footer off the bottom.
    await shape.getByLabel('Search playlists').fill('rain')
    await expect(shape.getByRole('button', { name: /Rain on Glass/ })).toBeVisible()
    await dispatch(page, { kind: 'panel.resize', panelId: music.panelId, w: 340, h: 340 })
    await expect(shape.locator('.card-footer')).toBeVisible()
    await expect(shape.getByLabel('Search playlists')).toBeVisible()

    // The focus view with nothing chosen: no search, no suggestions, a way back to them.
    await choosePanelMenuItem(shape, 'Focus view')
    await expect(shape.getByText('No music chosen yet.')).toBeVisible()
    await expect(shape.locator('.suggestion-card')).toHaveCount(0)
    await expect(shape.getByLabel('Search playlists')).toHaveCount(0)
    await choosePanelMenuItem(shape, 'Focus view')
    await expect(shape.getByLabel('Search playlists')).toBeVisible()

    // With music chosen, the focus view is the player, the footer names the music and offers the login.
    await shape.getByLabel('Search playlists').fill('rain')
    await shape.getByRole('button', { name: /Rain on Glass/ }).click()
    await choosePanelMenuItem(shape, 'Focus view')
    await expect(shape.locator('.card-footer-meta')).toHaveText('Playlist: Rain on Glass')
    await expect(shape.getByRole('link', { name: 'Log in' })).toHaveAttribute('href', 'https://accounts.spotify.com/login')
    await expect(shape.locator('iframe[title="Test player"]')).toHaveCount(1)
  })
})

test.describe('the Music panel and Spotify\'s player', () => {
  test('opens with a way to log in at Spotify, and the previews explained once, when music is first chosen', async ({ page }) => {
    await withDiscovery(page)
    await withStandInPlayer(page)
    const { shape } = await openMusicPanel(page)
    // Before anything is chosen there is already a way to Spotify's own login (in the body, or the
    // footer when suggestions fill the body), and a card explains previews once music is chosen.
    await expect(shape.getByRole('link', { name: /Log in to Spotify/ }).first()).toHaveAttribute('href', 'https://accounts.spotify.com/login')
    await shape.getByLabel('Search playlists').fill('rain')
    await shape.getByRole('button', { name: /Rain on Glass/ }).click()
    const notice = page.getByRole('dialog', { name: 'Before you press play' })
    await expect(notice).toContainText('30-second previews')
    await notice.getByRole('checkbox', { name: "Don't show this again" }).check()
    await notice.getByRole('button', { name: 'Close' }).click()
    await expect(notice).toHaveCount(0)
    // Not again on the next choice, and not after a reload.
    await shape.getByLabel('Search playlists').fill('rain')
    await shape.getByRole('button', { name: /Rain at Night/ }).click()
    await expect(notice).toHaveCount(0)
    await page.reload(); await waitForCanvas(page)
    const again = await shapeOf(page, (await panelOfType(page, 'spotify')).panelId)
    await again.getByLabel('Search playlists').fill('rain')
    await again.getByRole('button', { name: /Rain on Glass/ }).click()
    await expect(notice).toHaveCount(0)
  })

  // The panel cannot see a Spotify login: after the visitor leaves through
  // the login link and comes back, it says how to check. (The tab is hidden
  // and shown by script here: Playwright keeps its own pages visible.)
  test('says "Welcome back" after the visitor leaves through the login link and returns', async ({ page }) => {
    await withDiscovery(page)
    await withStandInPlayer(page)
    await withoutPreviewCard(page)
    await page.context().route('https://accounts.spotify.com/**', (route) => route.abort())
    const { shape } = await openMusicPanel(page)
    await shape.getByLabel('Search playlists').fill('rain')
    await shape.getByRole('button', { name: /Rain on Glass/ }).click()
    await expect(shape.locator('iframe[title="Test player"]')).toHaveCount(1)
    const popup = page.waitForEvent('popup')
    await shape.getByRole('link', { name: 'Log in to Spotify to hear whole songs' }).click()
    await (await popup).close()
    expect(page.url()).not.toContain('spotify.com')
    const setVisibility = (state: 'hidden' | 'visible') => page.evaluate((value) => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => value })
      document.dispatchEvent(new Event('visibilitychange'))
    }, state)
    await setVisibility('hidden')
    await setVisibility('visible')
    await expect(shape.getByRole('status')).toContainText('Welcome back. Press play')
  })

  test('when Spotify\'s player cannot load: says so, offers Try again and the music on Spotify itself', async ({ page }) => {
    await withDiscovery(page)
    await withStandInPlayer(page, 'fails')
    await withoutPreviewCard(page)
    const { shape, music } = await openMusicPanel(page)
    await dispatch(page, {
      kind: 'panel.update',
      panelId: music.panelId,
      config: { playlist: { id: 's1', uri: 'spotify:playlist:s1', name: 'Saved Earlier', url: 'https://open.spotify.com/playlist/s1', image: null } },
    })
    await expect(shape.getByRole('status')).toContainText('Spotify’s player could not load here. Try again, or listen on Spotify.')
    await expect(shape.getByRole('link', { name: 'Open in Spotify' })).toHaveAttribute('href', 'https://open.spotify.com/playlist/s1')
    await expect(shape.getByRole('button', { name: 'Try again' })).toBeVisible()
    // The music stays chosen and named, as a cover, while the player is missing.
    await expect(shape.locator('.spotify-chosen.is-featured')).toContainText('Saved Earlier')
    expect((await musicConfig(page, music.panelId))?.playlist).toMatchObject({ id: 's1' })
  })

  test('Reset panel takes the music off the board and Undo brings it back; Hide search and Find music put the search away and back', async ({ page }) => {
    await withDiscovery(page)
    await withStandInPlayer(page)
    await withoutPreviewCard(page)
    const { shape, music } = await openMusicPanel(page)
    await shape.getByLabel('Search playlists').fill('rain')
    await shape.getByRole('button', { name: /Rain on Glass/ }).click()
    await shape.getByLabel('Search playlists').fill('')
    await shape.getByRole('button', { name: 'Hide search' }).click()
    await expect(shape.getByLabel('Search playlists')).toHaveCount(0)
    await shape.getByRole('button', { name: 'Find music' }).click()
    await expect(shape.getByLabel('Search playlists')).toBeVisible()
    await shape.getByRole('button', { name: 'Reset panel' }).click()
    await expect.poll(async () => (await musicConfig(page, music.panelId))?.playlist.id ?? null).toBeNull()
    await expect(shape.locator('.card-footer-meta')).toHaveText('No playlist loaded')
    await page.locator('.tl-container').focus()
    await page.keyboard.press('ControlOrMeta+Z')
    await expect.poll(async () => (await musicConfig(page, music.panelId))?.playlist.id).toBe('r1')
  })

  test('the music is kept with its board: after a reload, and across a switch to another board and back', async ({ page }) => {
    await withDiscovery(page)
    await withStandInPlayer(page)
    await withoutPreviewCard(page)
    const { shape } = await openMusicPanel(page)
    await shape.getByLabel('Search playlists').fill('rain')
    await shape.getByRole('button', { name: /Rain on Glass/ }).click()
    await expectCanvasSaved(page)
    await page.reload(); await waitForCanvas(page)
    const reopened = await panelOfType(page, 'spotify')
    expect((reopened.config as { playlist: { id: string } }).playlist.id).toBe('r1')
    await expect.poll(() => embedLoads(page)).toContain('spotify:playlist:r1')
    // Another board has its own Music panel, with nothing chosen.
    page.once('dialog', (dialog) => void dialog.accept('Quiet board'))
    await page.getByRole('combobox', { name: 'Open board' }).click(); await page.getByRole('button', { name: 'New board' }).click()
    await expect.poll(async () => (await describeCanvas(page)).board?.name).toBe('Quiet board')
    await waitForCanvas(page)
    expect(((await panelOfType(page, 'spotify')).config as { playlist: { id: string | null } }).playlist.id).toBeNull()
    await page.getByRole('combobox', { name: 'Open board' }).click(); await page.getByRole('listbox', { name: 'Boards' }).getByRole('option', { name: 'A new board', exact: true }).click()
    await expect.poll(async () => (await describeCanvas(page)).board?.name).toBe('A new board')
    await waitForCanvas(page)
    expect(((await panelOfType(page, 'spotify')).config as { playlist: { id: string } }).playlist.id).toBe('r1')
  })

  test('a resource that is not a well-formed Spotify reference is refused, and the board keeps what it had', async ({ page }) => {
    await withDiscovery(page)
    const { music } = await openMusicPanel(page)
    const before = await musicConfig(page, music.panelId)
    const outcome = await page.evaluate((id) => Promise.resolve(window.myStates!.dispatch({ kind: 'panel.update', panelId: id, config: { playlist: { id: 42, uri: ['not', 'a', 'uri'] } } } as never)).then((result) => JSON.stringify(result ?? null), (error) => `threw: ${String(error)}`), music.panelId)
    expect(outcome).not.toBe('null')
    expect(await musicConfig(page, music.panelId)).toEqual(before)
  })
})

// `npm run dev` serves /api/spotify/* from the same handlers Vercel runs, so
// local development has to refuse a method the way the deployed function does:
// with a 405 and an Allow header, not with whatever Vite would do next. These go
// to the real dev server; no browser page is involved.
test.describe("the dev server's copy of the Spotify API", () => {
  const methods = ['POST', 'PUT', 'PATCH', 'DELETE'] as const
  const routes = ['/api/spotify/search?q=rain', '/api/spotify/playlists?ids=abc123'] as const

  for (const method of methods) {
    test(`refuses ${method} with a 405, as the deployed function does`, async ({ request }) => {
      for (const route of routes) {
        const response = await request.fetch(route, { method })

        expect(response.status()).toBe(405)
        expect(response.headers().allow).toBe('GET')
        expect(response.headers()['content-type']).toContain('application/json')
        expect(await response.json()).toEqual({ error: 'This endpoint only answers GET requests.' })
      }
    })
  }

  test("still answers a GET with its own JSON rather than the app's page", async ({ request }) => {
    const response = await request.get('/api/spotify/search?q=a')

    // Too short a search: refused by the handler itself, which is the point --
    // this is the handler answering, not Vite's fallback.
    expect(response.status()).toBe(400)
    expect(response.headers()['content-type']).toContain('application/json')
  })

  test('leaves a path that is not ours to Vite, so nothing else is swallowed', async ({ request }) => {
    const response = await request.fetch('/api/spotify/nothing-here', { method: 'POST' })

    expect(response.status()).not.toBe(405)
  })
})

/**
 * A stand-in for Spotify's player that plays along: it reports playing and
 * paused as Spotify's does, and counts the players made and destroyed, so a
 * player that reloaded (and so stopped) can be told from one that went on.
 */
async function withPlayingStandIn(page: Page) {
  await page.route('https://open.spotify.com/embed/iframe-api/v1', (route) => route.fulfill({
    contentType: 'application/javascript',
    body: `(() => {
      const state = window.__standIn = { created: 0, destroyed: 0, paused: true, listeners: [] }
      const report = () => state.listeners.forEach((listener) => listener({ data: { isPaused: state.paused, duration: 200000 } }))
      window.__standInPlay = () => { state.paused = false; report() }
      const api = { createController(element, options, callback) {
        state.created += 1
        const frame = document.createElement('iframe'); frame.title = 'Test player'; frame.srcdoc = '<p>player</p>'; frame.style.border = '0'
        element.replaceWith(frame)
        callback({
          loadEntity() {}, play() { state.paused = false; report() }, pause() { state.paused = true; report() }, resume() { state.paused = false; report() },
          togglePlay() { state.paused = !state.paused; report() },
          addListener(name, listener) { if (name === 'playback_update') state.listeners.push(listener); if (name === 'ready') listener({}) },
          destroy() { state.destroyed += 1; state.listeners = []; frame.remove() },
        })
      } }
      if (window.onSpotifyIframeApiReady) window.onSpotifyIframeApiReady(api)
    })()`,
  }))
}
const standIn = (page: Page) => page.evaluate(() => (window as unknown as { __standIn: { created: number; destroyed: number; paused: boolean } }).__standIn)

test('Hide search keeps the size a layout gave the Music panel, so the composition stays whole', async ({ page }) => {
  await withDiscovery(page)
  await withStandInPlayer(page)
  await withoutPreviewCard(page)
  const { music, shape } = await openMusicPanel(page)
  await dispatch(page, { kind: 'panel.update', panelId: music.panelId, config: { playlist: { id: 'k1', uri: 'spotify:playlist:k1', name: 'Kept', url: 'https://open.spotify.com/playlist/k1' } } })
  const geometry = async () => { const panel = (await describeCanvas(page)).panels.find((candidate) => candidate.panelId === music.panelId)!; return { x: panel.x, y: panel.y, w: panel.w, h: panel.h } }
  const layouts = page.getByRole('dialog', { name: 'Layouts' })
  await page.getByRole('button', { name: 'Layouts', exact: true }).click()
  await layouts.getByRole('radio', { name: '1:1' }).click()
  await layouts.getByRole('button', { name: /^Writing-led layout, Images, Writing and Music, 1\:1/ }).click()
  await expect(layouts).toBeHidden()
  const laidOut = await geometry()
  await shape.getByRole('button', { name: 'Hide search' }).click()
  await expect(shape.getByRole('button', { name: 'Find music' })).toBeVisible()
  // Given time to settle: the fit is kept up as the player reports its size.
  await page.waitForTimeout(500)
  expect(await geometry()).toEqual(laidOut)
  // The player is still whole inside the panel.
  const [panelBox, playerBox] = await Promise.all([shape.locator('.panel-spotify-surface').boundingBox(), shape.locator('.spotify-embed-strip').boundingBox()])
  expect(playerBox!.y + playerBox!.height).toBeLessThanOrEqual(panelBox!.y + panelBox!.height)
})

/**
 * The reported case (R1): a 1:1 layout first, then music chosen from search,
 * in a small window (a 1280x800 screen at 150%, less the browser's own bars).
 * Spotify's compact player, signed in, drops its play button below about 320
 * screen pixels wide and its full-size one below about 260 (measured in
 * Chrome, December 2026), so after a choice the player must be the full-size
 * one and wide enough. Searching again, the panel has no room for the player
 * and a useful list together, so the results cover the player (which keeps
 * its size underneath) until something is chosen or Escape is pressed.
 */
test('in a 1:1 layout in a small window, music chosen from search gets the full-size player; searching again shows the results over it', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 600 })
  await withDiscovery(page)
  await withStandInPlayer(page)
  await withoutPreviewCard(page)
  const { music, shape } = await openMusicPanel(page)
  const layouts = page.getByRole('dialog', { name: 'Layouts' })
  await page.getByRole('button', { name: 'Layouts', exact: true }).click()
  await layouts.getByRole('radio', { name: '1:1' }).click()
  await layouts.getByRole('button', { name: /^Writing-led layout, Images, Writing and Music, 1\:1/ }).click()
  await expect(layouts).toBeHidden()
  const laidOut = (await describeCanvas(page)).panels.find((panel) => panel.panelId === music.panelId)!
  const player = shape.locator('.spotify-embed-frame')
  const playerSize = async () => { const box = (await player.boundingBox())!; return { w: Math.round(box.width), h: Math.round(box.height) } }

  await shape.getByLabel('Search playlists').fill('rain')
  await shape.getByRole('button', { name: /Rain on Glass/ }).click()
  await expect.poll(playerSize).toMatchObject({ h: 152 })
  expect((await playerSize()).w).toBeGreaterThanOrEqual(265)
  // Choosing the music kept the layout's size, and the way to log in is still offered.
  const after = (await describeCanvas(page)).panels.find((panel) => panel.panelId === music.panelId)!
  expect([after.w, after.h]).toEqual([laidOut.w, laidOut.h])
  await expect(shape.getByRole('link', { name: /Log in to Spotify/ })).toHaveCount(1)

  // Back to the search: the results cover the player, which keeps its size.
  await shape.getByLabel('Search playlists').click()
  await expect(shape.locator('.panel-spotify-surface')).toHaveClass(/is-results-over-player/)
  await expect(shape.getByRole('button', { name: /Rain at Night/ })).toBeVisible()
  expect(await playerSize()).toMatchObject({ h: 152 })
  // Escape uncovers it, as it was; searching again and choosing does too.
  await shape.getByLabel('Search playlists').press('Escape')
  await expect(shape.locator('.panel-spotify-surface')).not.toHaveClass(/is-results-over-player/)
  await shape.getByLabel('Search playlists').click()
  await shape.getByRole('button', { name: /Rain at Night/ }).click()
  await expect(shape.locator('.panel-spotify-surface')).not.toHaveClass(/is-results-over-player/)
  await expect.poll(playerSize).toMatchObject({ h: 152 })
})

/**
 * The same in a layout whose Music panel is short and wide (1:1 Images and
 * Music): the compact player keeps its play button at that width, but there
 * is no room for a row of results beside it. Searching again covers it with
 * the results; a press elsewhere uncovers it.
 */
test('in a short Music panel, searching again once music is chosen shows the results over the player; a press elsewhere brings the player back', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 600 })
  await withDiscovery(page)
  await withStandInPlayer(page)
  await withoutPreviewCard(page)
  const { shape } = await openMusicPanel(page)
  const layouts = page.getByRole('dialog', { name: 'Layouts' })
  await page.getByRole('button', { name: 'Layouts', exact: true }).click()
  await layouts.getByRole('radio', { name: '1:1' }).click()
  await layouts.getByRole('button', { name: /^Balanced layout, Images and Music, 1\:1/ }).click()
  await expect(layouts).toBeHidden()
  const surface = shape.locator('.panel-spotify-surface')
  const player = shape.locator('.spotify-embed-frame')
  const playerHeight = async () => Math.round((await player.boundingBox())!.height)

  await shape.getByLabel('Search playlists').fill('rain')
  await shape.getByRole('button', { name: /Rain on Glass/ }).click()
  await expect.poll(playerHeight).toBe(80)
  // No room for a row beside the player: the results are folded away.
  await expect(shape.getByRole('button', { name: /Rain at Night/ })).toBeHidden()

  await shape.getByLabel('Search playlists').click()
  await expect(surface).toHaveClass(/is-results-over-player/)
  await expect(shape.getByRole('button', { name: /Rain on Glass/ })).toBeVisible()
  await expect(shape.getByRole('button', { name: /Rain at Night/ })).toBeVisible()
  expect(await playerHeight()).toBe(80)
  // The results' frame is on top where the player is.
  const box = (await player.boundingBox())!
  expect(await page.evaluate(({ x, y }) => !!document.elementFromPoint(x, y)?.closest('.spotify-results-frame'), { x: box.x + box.width / 2, y: box.y + box.height / 2 })).toBe(true)

  await page.mouse.click(5, 300)
  await expect(surface).not.toHaveClass(/is-results-over-player/)
  await expect.poll(playerHeight).toBe(80)
  await expect(shape.getByRole('button', { name: /Rain at Night/ })).toBeHidden()
})

test.describe('music from a hidden Music panel', () => {
  test.beforeEach(async ({ page }) => {
    // The player is kept by moving it without a reload (moveBefore); a browser without it restarts the player instead.
    await page.goto('about:blank')
    test.skip(!(await page.evaluate(() => typeof (Element.prototype as unknown as { moveBefore?: unknown }).moveBefore === 'function')), 'needs moveBefore')
  })

  test('plays on while the panel is hidden, with Pause and Show in the toolbar; showing it again keeps the same player', async ({ page }) => {
    await withDiscovery(page)
    await withPlayingStandIn(page)
    await withoutPreviewCard(page)
    const { music } = await openMusicPanel(page)
    await dispatch(page, { kind: 'panel.update', panelId: music.panelId, config: { playlist: { id: 'h1', uri: 'spotify:playlist:h1', name: 'Hidden Hours', url: 'https://open.spotify.com/playlist/h1' } } })
    await expect.poll(async () => (await standIn(page))?.created ?? 0).toBe(1)
    await page.evaluate(() => (window as unknown as { __standInPlay(): void }).__standInPlay())
    const control = page.getByRole('group', { name: 'Music from the hidden Music panel' })
    await expect(control).toHaveCount(0)

    // What a layout without the Music panel does to it.
    await dispatch(page, { kind: 'panel.setVisible', panelId: music.panelId, visible: false })
    await expect(control.getByRole('button', { name: 'Pause the music' })).toContainText('Music playing')
    expect(await standIn(page)).toMatchObject({ created: 1, destroyed: 0, paused: false })
    expect(await page.locator('iframe[title="Test player"]').count()).toBe(1)

    await control.getByRole('button', { name: 'Pause the music' }).click()
    await expect(control.getByRole('button', { name: 'Play the music' })).toContainText('Music paused')
    expect((await standIn(page)).paused).toBe(true)
    await control.getByRole('button', { name: 'Play the music' }).click()
    await expect(control.getByRole('button', { name: 'Pause the music' })).toBeVisible()

    await control.getByRole('button', { name: 'Show the Music panel' }).click()
    await expect(control).toHaveCount(0)
    const shape = await shapeOf(page, music.panelId)
    await expect(shape.locator('iframe[title="Test player"]')).toHaveCount(1)
    // The same player, moved back: none made, none destroyed, still playing.
    expect(await standIn(page)).toMatchObject({ created: 1, destroyed: 0, paused: false })
  })

  test('the reported case: a 1:1 layout with Images and Music, then one with Images and Writing; the music plays on', async ({ page }) => {
    await withDiscovery(page)
    await withPlayingStandIn(page)
    await withoutPreviewCard(page)
    const { music } = await openMusicPanel(page)
    await dispatch(page, { kind: 'panel.update', panelId: music.panelId, config: { playlist: { id: 'h1', uri: 'spotify:playlist:h1', name: 'Hidden Hours', url: 'https://open.spotify.com/playlist/h1' } } })
    await expect.poll(async () => (await standIn(page))?.created ?? 0).toBe(1)
    await page.evaluate(() => (window as unknown as { __standInPlay(): void }).__standInPlay())
    const layouts = page.getByRole('dialog', { name: 'Layouts' })
    const apply = async (name: string) => {
      await page.getByRole('button', { name: 'Layouts', exact: true }).click()
      await expect(layouts).toBeVisible()
      await layouts.getByRole('radio', { name: '1:1' }).click()
      await layouts.getByRole('button', { name: new RegExp(`^${name}, 1\:1`) }).click()
      await expect(layouts).toBeHidden()
    }
    await apply('Balanced layout, Images and Music')
    await expect.poll(async () => (await describeCanvas(page)).panels.find((panel) => panel.panelId === music.panelId)?.visible).toBe(true)
    await apply('Balanced layout, Images and Writing')
    await expect.poll(async () => (await describeCanvas(page)).panels.find((panel) => panel.panelId === music.panelId)?.visible).toBe(false)
    await expect(page.getByRole('group', { name: 'Music from the hidden Music panel' }).getByRole('button', { name: 'Pause the music' })).toBeVisible()
    expect(await standIn(page)).toMatchObject({ created: 1, destroyed: 0, paused: false })
  })

  test('R2A reported case: with Music paused and Show in the toolbar and a wide-lettered theme, no toolbar control overlaps another or leaves the window', async ({ page }) => {
    await withDiscovery(page)
    await withPlayingStandIn(page)
    await withoutPreviewCard(page)
    const { music } = await openMusicPanel(page)
    await dispatch(page, { kind: 'panel.update', panelId: music.panelId, config: { playlist: { id: 'h1', uri: 'spotify:playlist:h1', name: 'Hidden Hours', url: 'https://open.spotify.com/playlist/h1' } } })
    await expect.poll(async () => (await standIn(page))?.created ?? 0).toBe(1)
    await page.evaluate(() => (window as unknown as { __standInPlay(): void }).__standInPlay())
    await dispatch(page, { kind: 'panel.setVisible', panelId: music.panelId, visible: false })
    await expect(page.getByRole('group', { name: 'Music from the hidden Music panel' })).toBeVisible()
    // Ukiyo: typewriter lettering, the reported theme.
    await dispatch(page, { kind: 'appearance.setGlobalTheme', themeId: 'ukiyo' })
    await expect.poll(async () => (await describeCanvas(page)).theme.id).toBe('ukiyo')
    for (const width of [1670, 1440, 1280, 1024, 900, 760]) {
      await page.setViewportSize({ width, height: 900 })
      await page.waitForTimeout(250)
      const boxes = await page.locator('.app-chrome button, .app-chrome select').evaluateAll((controls) => controls
        .filter((control) => control.getClientRects().length > 0)
        .map((control) => ({ name: control.getAttribute('aria-label') ?? control.textContent ?? '', ...control.getBoundingClientRect().toJSON() as DOMRect })))
      for (const box of boxes) expect(box.right, `${box.name} at ${width}`).toBeLessThanOrEqual(width)
      for (const [index, a] of boxes.entries()) for (const b of boxes.slice(index + 1)) {
        const inside = (p: DOMRect, q: DOMRect) => p.left >= q.left && p.right <= q.right && p.top >= q.top && p.bottom <= q.bottom
        if (inside(a, b) || inside(b, a)) continue
        expect(a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1, `${a.name} / ${b.name} at ${width}`).toBe(false)
      }
    }
    // The ··· menu is reachable by a real click, not covered by Add panel.
    await page.setViewportSize({ width: 1280, height: 900 })
    await page.getByRole('button', { name: 'Board and panel options' }).click()
    await expect(page.getByRole('menu', { name: 'Board and panel options' })).toBeVisible()
  })

  test('the music stops when another board is opened', async ({ page }) => {
    await withDiscovery(page)
    await withPlayingStandIn(page)
    await withoutPreviewCard(page)
    const { music } = await openMusicPanel(page)
    await dispatch(page, { kind: 'panel.update', panelId: music.panelId, config: { playlist: { id: 'h1', uri: 'spotify:playlist:h1', name: 'Hidden Hours', url: 'https://open.spotify.com/playlist/h1' } } })
    await expect.poll(async () => (await standIn(page))?.created ?? 0).toBe(1)
    await page.evaluate(() => (window as unknown as { __standInPlay(): void }).__standInPlay())
    const control = page.getByRole('group', { name: 'Music from the hidden Music panel' })

    await dispatch(page, { kind: 'panel.setVisible', panelId: music.panelId, visible: false })
    await expect(control).toBeVisible()
    page.once('dialog', (dialog) => dialog.accept('Another board'))
    await page.getByRole('combobox', { name: 'Open board' }).click()
    await page.getByRole('button', { name: 'New board' }).click()
    await expect(control).toHaveCount(0)
    await expect.poll(async () => (await standIn(page)).destroyed).toBe(1)
    await expect(page.locator('iframe[title="Test player"]')).toHaveCount(0)

    // A hidden panel cannot be deleted (it is locked until shown), so a new
    // board is the one way its music ends without it being shown again.
    await expect(page.getByRole('group', { name: 'Music from the hidden Music panel' })).toHaveCount(0)
  })
})
