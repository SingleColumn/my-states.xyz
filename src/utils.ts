export interface DebouncedFunction<T extends (...args: never[]) => void> {
  (...args: Parameters<T>): void
  flush(): void
  cancel(): void
}

export function debounce<T extends (...args: never[]) => void>(fn: T, delayMs: number): DebouncedFunction<T> {
  let timeoutId: number | undefined
  let pendingArgs: Parameters<T> | undefined

  const invoke = () => {
    timeoutId = undefined
    const args = pendingArgs
    pendingArgs = undefined
    if (args) fn(...args)
  }

  const debounced = ((...args: Parameters<T>) => {
    pendingArgs = args
    window.clearTimeout(timeoutId)
    timeoutId = window.setTimeout(invoke, delayMs)
  }) as DebouncedFunction<T>

  debounced.flush = () => {
    if (timeoutId === undefined) return
    window.clearTimeout(timeoutId)
    invoke()
  }
  debounced.cancel = () => {
    window.clearTimeout(timeoutId)
    timeoutId = undefined
    pendingArgs = undefined
  }

  return debounced
}

/**
 * Structural equality for plain data: records, arrays, numbers and strings.
 * tldraw records are plain JSON-shaped objects, so this is enough to tell
 * whether a prepared record would change anything.
 */
export function deepEqual(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true
  if (typeof left !== 'object' || typeof right !== 'object' || left === null || right === null) return false
  if (Array.isArray(left) !== Array.isArray(right)) return false
  const leftKeys = Object.keys(left)
  const rightKeys = Object.keys(right)
  if (leftKeys.length !== rightKeys.length) return false
  return leftKeys.every((key) => Object.prototype.hasOwnProperty.call(right, key)
    && deepEqual((left as Record<string, unknown>)[key], (right as Record<string, unknown>)[key]))
}

export function clamp(value: number, min: number, max: number) {
  return Math.min(Math.max(value, min), max)
}

export function createId(prefix: string) {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
}

/**
 * A name for a copy that is guaranteed free among `existingNames`: "X
 * (copy)", then "X (copy 2)", "X (copy 3)", and so on. Used so Duplicate
 * board never needs to ask -- two boards with the same name in the picker
 * is confusing, and a duplicate's whole point is not to require a decision
 * before it can be made.
 */
export function nextDuplicateName(sourceName: string, existingNames: readonly string[]): string {
  const taken = new Set(existingNames)
  const base = `${sourceName} (copy)`
  if (!taken.has(base)) return base
  for (let suffix = 2; ; suffix += 1) {
    const candidate = `${sourceName} (copy ${suffix})`
    if (!taken.has(candidate)) return candidate
  }
}

/**
 * The name offered when an imported board's own name is already taken. The
 * file's name comes first: the name stored inside an archive is whatever the
 * board was called when exported -- often the starter "A new board", which
 * every fresh browser also has -- while a renamed file is usually what the
 * person means the board to be called. A file still named after the board, or
 * one whose name is taken too, gets a numbered copy name instead.
 */
export function importNameSuggestion(archiveName: string, fileName: string, existingNames: readonly string[]): string {
  const fromFile = fileName.replace(/\.board\.zip$|\.zip$/i, '').trim().slice(0, 80).trim()
  const base = fromFile || archiveName
  return existingNames.includes(base) ? nextDuplicateName(base, existingNames) : base
}
