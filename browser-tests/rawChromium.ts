import { chromium } from '@playwright/test'
import { spawn, type ChildProcess } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * Chromium started directly and driven over the raw DevTools protocol, with
 * no Playwright page management (P2F). Playwright keeps every page it manages
 * "visible" -- a background tab never fires `visibilitychange` -- so the
 * hidden-page path of Writing recovery cannot be reached through it. Here a
 * tab genuinely becomes hidden when another tab is activated, exactly as when
 * a person switches tabs, without any `pagehide`.
 */

interface CdpTarget { id: string; type: string; url: string; webSocketDebuggerUrl: string }

export class RawTab {
  #ws: WebSocket
  #next = 0
  #pending = new Map<number, { resolve(value: unknown): void; reject(error: Error): void }>()

  private constructor(readonly target: CdpTarget, ws: WebSocket) {
    this.#ws = ws
    ws.addEventListener('message', (message) => {
      const data = JSON.parse(String(message.data)) as { id?: number; result?: unknown; error?: { message: string } }
      if (data.id === undefined) return
      const waiter = this.#pending.get(data.id)
      this.#pending.delete(data.id)
      if (data.error) waiter?.reject(new Error(data.error.message))
      else waiter?.resolve(data.result)
    })
  }

  static async attach(target: CdpTarget) {
    const ws = new WebSocket(target.webSocketDebuggerUrl)
    await new Promise((resolve, reject) => { ws.addEventListener('open', resolve); ws.addEventListener('error', reject) })
    return new RawTab(target, ws)
  }

  send<T = unknown>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    const id = ++this.#next
    return new Promise<T>((resolve, reject) => {
      this.#pending.set(id, { resolve: resolve as (value: unknown) => void, reject })
      this.#ws.send(JSON.stringify({ id, method, params }))
    })
  }

  /** Evaluates an expression in the page and returns its JSON-serializable value (awaiting promises). */
  async evaluate<T>(expression: string): Promise<T> {
    const reply = await this.send<{ result: { value: T }; exceptionDetails?: { text: string; exception?: { description?: string } } }>('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
    if (reply.exceptionDetails) throw new Error(reply.exceptionDetails.exception?.description ?? reply.exceptionDetails.text)
    return reply.result.value
  }

  async waitFor(expression: string, timeout = 15_000) {
    const started = Date.now()
    while (!(await this.evaluate<boolean>(`Boolean(${expression})`).catch(() => false))) {
      if (Date.now() - started > timeout) throw new Error(`Timed out waiting for ${expression}`)
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
  }

  /** A genuine click (mouse pressed and released) at the centre of the first element matching `selector`. */
  async click(selector: string) {
    const { x, y } = await this.evaluate<{ x: number; y: number }>(`(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + Math.min(r.height / 2, 20) } })()`)
    for (const type of ['mousePressed', 'mouseReleased']) await this.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 })
  }

  /** Genuine key input, one character at a time. */
  async type(text: string) {
    for (const char of text) {
      await this.send('Input.dispatchKeyEvent', { type: 'keyDown', text: char, key: char, unmodifiedText: char })
      await this.send('Input.dispatchKeyEvent', { type: 'keyUp', key: char })
    }
  }

  close() { this.#ws.close() }
}

export class RawChromium {
  private constructor(private readonly process: ChildProcess, private readonly port: number, private readonly profile: string) {}

  static async launch(port: number): Promise<RawChromium> {
    const profile = mkdtempSync(join(tmpdir(), 'raw-chromium-'))
    const child = spawn(chromium.executablePath(), [
      `--user-data-dir=${profile}`, `--remote-debugging-port=${port}`, '--headless=new',
      '--no-first-run', '--no-default-browser-check', '--window-size=1440,900', 'about:blank',
    ], { stdio: 'ignore' })
    const browser = new RawChromium(child, port, profile)
    const started = Date.now()
    while (Date.now() - started < 15_000) {
      try { await browser.targets(); return browser } catch { await new Promise((resolve) => setTimeout(resolve, 150)) }
    }
    browser.close()
    throw new Error('Chromium did not start')
  }

  async targets(): Promise<CdpTarget[]> {
    const response = await fetch(`http://127.0.0.1:${this.port}/json/list`)
    return (await response.json() as CdpTarget[]).filter((target) => target.type === 'page')
  }

  /** Opens a new tab at `url` and makes it the active one, hiding the tab that was. */
  async openTab(url: string): Promise<RawTab> {
    const response = await fetch(`http://127.0.0.1:${this.port}/json/new?${encodeURIComponent(url)}`, { method: 'PUT' })
    const target = await response.json() as CdpTarget
    await fetch(`http://127.0.0.1:${this.port}/json/activate/${target.id}`)
    return RawTab.attach(target)
  }

  async firstTab(): Promise<RawTab> {
    return RawTab.attach((await this.targets())[0])
  }

  close() {
    this.process.kill()
    // The profile may still be locked for a moment after the process ends.
    setTimeout(() => { try { rmSync(this.profile, { recursive: true, force: true }) } catch { /* left for the OS */ } }, 1000)
  }
}
