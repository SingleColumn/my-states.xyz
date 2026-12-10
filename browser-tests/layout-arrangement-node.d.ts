// The one Node API the layout arrangement browser tests use (reading a downloaded export).
declare module 'node:fs' {
  export function readFileSync(path: string): Uint8Array
}
