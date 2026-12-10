import { defineConfig, devices } from '@playwright/test'
import baseline from '../../../playwright.config'
// R2A: the release-relevant specs in Firefox and WebKit, one worker. A diagnostic config, not part of npm run test:browser.
// Run: npx playwright test -c docs/diagnostics/r2a/xbrowser.config.ts
export default defineConfig({
  ...baseline,
  testDir: '../../../browser-tests',
  testMatch: /(writing-(durability|keyboard-focus|hidden-page)|r2a-probe-[a-z]+|canvas-durability|music-discovery|production-hygiene|editor-mode-zoom|toolbar-menu-columns|boards)\.spec\.ts/,
  workers: 1,
  projects: [
    { name: 'firefox', use: { ...devices['Desktop Firefox'], viewport: { width: 1440, height: 900 } } },
    { name: 'webkit', use: { ...devices['Desktop Safari'], viewport: { width: 1440, height: 900 } } },
  ],
})
