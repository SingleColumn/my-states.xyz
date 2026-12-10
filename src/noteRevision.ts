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
 * A revision also carries a fingerprint of the writing it was committed with
 * (R2A): `rev-<token>.<fingerprint>`. A token alone is only proof of a version
 * if every writer replaces it whenever the writing changes, and older versions
 * of the app do not: they save `{ ...stored, content }` and keep the token
 * (R2A report, C). So a revision counts as the note's identity only while the
 * stored writing still matches its fingerprint. Otherwise -- and for a note
 * written before revisions existed, or by a build from before fingerprints --
 * the identity is derived from exactly what the record holds (its Markdown,
 * document, title and time), so two such records are the same version only if
 * they are the same record. The next ordinary save gives it a real revision.
 */

/** A random token, unique in practice: 128 bits from the platform's random source. */
export function createToken(prefix: string): string {
  const bytes = new Uint8Array(16)
  crypto.getRandomValues(bytes)
  return `${prefix}-${Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')}`
}

/** A fresh revision for a write of this Markdown. */
export const createRevision = (content: string) => `${createToken('rev')}.${writingFingerprint(content)}`

/**
 * The fingerprint of a note's writing: its Markdown, which carries everything
 * the editor can hold (P2 report, G) and is what recovery writes. Trailing
 * whitespace is left out: builds differ in whether they end the Markdown with a
 * line break, which is not a change anyone made to the writing. The title is
 * derived from the first line and the document is written together with the
 * Markdown, so neither adds anything.
 */
export function writingFingerprint(content: string): string {
  let end = content.length
  while (end > 0 && isTrailingSpace(content.charCodeAt(end - 1))) end--
  return contentHash(content, end)
}
const isTrailingSpace = (code: number) => code === 32 || code === 9 || code === 10 || code === 13

/** Whether a stored record's revision is still the version of the writing it holds. */
export function revisionHolds(note: Pick<Note, 'revision' | 'content'>): boolean {
  if (!note.revision) return false
  const separator = note.revision.lastIndexOf('.')
  return separator > 0 && note.revision.slice(separator + 1) === writingFingerprint(note.content)
}

/** The identity of a committed note record, for comparing versions. */
export function committedIdentity(note: Pick<Note, 'revision' | 'content' | 'document' | 'title' | 'updatedAt'>): string {
  if (note.revision && revisionHolds(note)) return note.revision
  return `legacy-${contentHash(JSON.stringify([note.content, note.document ?? null, note.title, note.updatedAt]))}`
}

/**
 * FNV-1a over the string (up to `end`), as two independent 32-bit lanes (64
 * bits in all). For telling records apart, not for security.
 */
export function contentHash(text: string, end: number = text.length): string {
  let a = 0x811c9dc5
  let b = 0x01000193 ^ end
  for (let index = 0; index < end; index++) {
    const code = text.charCodeAt(index)
    a = Math.imul(a ^ code, 0x01000193)
    b = Math.imul(b ^ code, 0x5bd1e995) ^ (b >>> 13)
  }
  return `${(a >>> 0).toString(16).padStart(8, '0')}${(b >>> 0).toString(16).padStart(8, '0')}`
}
