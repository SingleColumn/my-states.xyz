import type { Note } from './types'

/**
 * Which committed version of a note a record is (Persistence P2).
 *
 * Every write of a note stores a fresh `revision`: a random token made when
 * the write is captured, so two writes never share one, whatever the clock
 * says. Recovery compares revisions, never timestamps: a timestamp has
 * millisecond resolution, can be equal for different content, and moves with
 * the clock.
 *
 * A note written before revisions existed has none. Its identity is then
 * derived from exactly what it holds (its Markdown, document, title and time),
 * so two legacy records are the same version only if they are the same
 * record. The next ordinary save gives it a real revision.
 */

/** A random token, unique in practice: 128 bits from the platform's random source. */
export function createToken(prefix: string): string {
  const bytes = new Uint8Array(16)
  crypto.getRandomValues(bytes)
  return `${prefix}-${Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')}`
}

export const createRevision = () => createToken('rev')

/** The identity of a committed note record, for comparing versions. */
export function committedIdentity(note: Pick<Note, 'revision' | 'content' | 'document' | 'title' | 'updatedAt'>): string {
  if (note.revision) return note.revision
  return `legacy-${contentHash(JSON.stringify([note.content, note.document ?? null, note.title, note.updatedAt]))}`
}

/**
 * FNV-1a over the string, as two independent 32-bit lanes (64 bits in all).
 * For telling records apart, not for security.
 */
export function contentHash(text: string): string {
  let a = 0x811c9dc5
  let b = 0x01000193 ^ text.length
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index)
    a = Math.imul(a ^ code, 0x01000193)
    b = Math.imul(b ^ code, 0x5bd1e995) ^ (b >>> 13)
  }
  return `${(a >>> 0).toString(16).padStart(8, '0')}${(b >>> 0).toString(16).padStart(8, '0')}`
}
