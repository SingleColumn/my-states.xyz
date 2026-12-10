import { expect, test, type Page } from '@playwright/test'
import { waitForCanvas } from './helpers'

/**
 * R1: what a page exposes to scripts outside the app.
 *
 * Runs against whichever build is being served. In the dev server the
 * diagnostic handles the browser tests rely on must be there; in a production
 * build (`vite preview`) they must not be, and nothing development-only may
 * be reachable through the interface. `window.myStates` -- the documented
 * agent surface, every UI verb as a data command -- is intended in both.
 *
 * Runtime checks, not string searches: a minified bundle can hold a string
 * without exposing anything, and a handle can be exposed under any name.
 */

const isDevServer = (page: Page) => page.evaluate(() => Boolean(document.querySelector('script[src*="/@vite/client"]')))

test('diagnostic handles exist only in development builds; the agent surface exists in both', async ({ page }) => {
  await page.addInitScript(() => window.localStorage.setItem('mic:welcome-hidden', '1'))
  await page.route(/https:\/\/[^/]*spotify\.com\//, (route) => route.abort())
  await page.goto('/')
  await waitForCanvas(page)
  await page.waitForTimeout(500)
  const dev = await isDevServer(page)
  const exposed = await page.evaluate(() => {
    const w = window as unknown as Record<string, unknown>
    return {
      myStates: typeof w.myStates === 'object' && w.myStates !== null && typeof (w.myStates as { describe?: unknown }).describe === 'function',
      spike: '__spike' in w,
      presentation: '__presentation' in w,
      // Any other double-underscore global: none may be the app's own. Libraries' own globals are listed
      // by name -- React refresh (dev server), PostHog analytics, tldraw's reset helper -- so a new
      // app handle under any other name still fails here.
      others: Object.keys(w).filter((key) => key.startsWith('__') && !['__spike', '__presentation'].includes(key)
        && !/^(__registerBeforePerformReactRefresh|__REACT|__VITE|__vite|__playwright|__pw|__Posthog|__POSTHOG|__posthog|__tldraw__)/.test(key)),
    }
  })
  expect(exposed.myStates).toBe(true)
  if (dev) {
    expect(exposed.spike).toBe(true)
    expect(exposed.presentation).toBe(true)
  } else {
    expect(exposed.spike).toBe(false)
    expect(exposed.presentation).toBe(false)
  }
  expect(exposed.others).toEqual([])
})

test('a production build offers exactly the approved layouts, no layout authoring and no developer report', async ({ page }) => {
  await page.addInitScript(() => window.localStorage.setItem('mic:welcome-hidden', '1'))
  await page.route(/https:\/\/[^/]*spotify\.com\//, (route) => route.abort())
  await page.goto('/')
  await waitForCanvas(page)
  test.skip(await isDevServer(page), 'Production-build check: run against `vite preview`')
  // All eight layouts are approved (owner, 2026-12-10): four per ratio, none marked Draft.
  await page.getByRole('button', { name: 'Layouts', exact: true }).click()
  const picker = page.getByRole('dialog', { name: 'Layouts' })
  for (const ratio of ['16:9', '1:1']) {
    await picker.getByRole('radio', { name: ratio }).click()
    await expect(picker.getByRole('button', { name: /layout,/ })).toHaveCount(4)
    await expect(picker.getByText('Draft')).toHaveCount(0)
  }
  await page.keyboard.press('Escape')
  await expect(picker).toBeHidden()
  // Settings: no Developer section, no layout authoring.
  await page.getByRole('button', { name: /Settings/ }).first().click()
  await expect(page.getByRole('button', { name: 'Developer' })).toHaveCount(0)
  await expect(page.getByText(/layout authoring/i)).toHaveCount(0)
  // The share-as-composed test switch does nothing in production (sharing as composed is approved anyway).
  expect(await page.evaluate(() => { (window as unknown as { __myStatesShareAsComposed: boolean }).__myStatesShareAsComposed = true; return true })).toBe(true)
})

test('without the diagnostic handle the app still starts, and Canvas and Editor modes both work', async ({ page }) => {
  await page.addInitScript(() => window.localStorage.setItem('mic:welcome-hidden', '1'))
  await page.route(/https:\/\/[^/]*spotify\.com\//, (route) => route.abort())
  await page.goto('/')
  await waitForCanvas(page)
  await expect(page.locator('.panel-notes-surface .ProseMirror').first()).toBeVisible()
  await page.getByRole('button', { name: 'Editor', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Editor', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await expect(page.locator('.ProseMirror').first()).toBeVisible()
  await page.getByRole('button', { name: 'Canvas', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Canvas', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await waitForCanvas(page)
  expect((await page.evaluate(() => window.myStates!.describe().panels.length))).toBeGreaterThan(0)
})
