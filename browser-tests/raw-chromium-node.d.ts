// The Node APIs the raw Chromium harness (rawChromium.ts) uses: starting the browser and a throwaway profile.
declare module 'node:child_process' {
  export interface ChildProcess { kill(): boolean }
  export function spawn(command: string, args: readonly string[], options: { stdio: 'ignore' }): ChildProcess
}
declare module 'node:os' {
  export function tmpdir(): string
}
declare module 'node:path' {
  export function join(...parts: string[]): string
}
declare module 'node:fs' {
  export function mkdtempSync(prefix: string): string
  export function rmSync(path: string, options: { recursive: boolean; force: boolean }): void
}
