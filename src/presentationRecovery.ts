import type { TLStoreSnapshot } from 'tldraw'
import type { PanelShape } from './panelShapeSchema'
import { PANEL_SHAPE_TYPE } from './panelShapeTypes'
import {
  checkRestorationState,
  parseRestorationState,
  resolveOrdinaryGeometry,
  restorablePanelFromShape,
  withoutPanels,
  withoutStaleEntries,
  type PresentationRestorationState,
  type RestorablePanel,
  type RestorationRead,
  type RestoreRect,
} from './presentationRestoration'
import { deepEqual } from './utils'

/**
 * What this browser keeps about a board's temporary presentation, beside its
 * saved document (Stage 1, Step 5).
 *
 * The live board is authoritative: shapes hold geometry, the page's session
 * metadata holds the restoration facts (presentationRestoration.ts), and
 * object identity holds which sizes were set by hand (App.tsx). This is a
 * *captured copy* of the last two, taken in the same synchronous moment as
 * the document it goes with, written in the same IndexedDB record put, and
 * read back only when the board is opened. It is never consulted while the
 * board is open.
 *
 * It is local to this device: never part of a board's portable content
 * (exports, duplicates, shares, a future server copy). Plain values only.
 */

export const LOCAL_PRESENTATION_VERSION = 1

/** Which sizes the person set by hand, for one Music panel. */
export interface PanelProvenance {
  /**
   * The panel's current rectangle, when its size was set by hand. Kept only
   * to check, on opening, that the loaded record is the one classified: the
   * classification itself comes from the live record objects at capture.
   */
  current?: RestoreRect
  /** The rectangle focus view gives back was set by hand. */
  focusRestore?: true
  /** The rectangle full screen gives back was set by hand. */
  fullScreenRestore?: true
}

/**
 * Which Music rectangles are part of a composition the app must not refit
 * on its own (Stage 1, Step 6B, Policy B): a height fitted to the player that
 * a received board arrived with, for instance. Not "set by hand" -- nobody
 * resized it here -- and nothing in it is a size: like PanelProvenance it
 * classifies the current rectangle (checked on opening against the record
 * loaded) and the remembered rectangles beneath focus view and full screen.
 * While a rectangle is protected, only something the person does to its
 * size or its music changes it (App.tsx composedRef).
 */
export type CompositionProtection = PanelProvenance

export interface LocalPresentationRecovery {
  version: typeof LOCAL_PRESENTATION_VERSION
  /** The valid restoration facts at capture, entries for absent panels removed. Empty means none active. */
  facts: PresentationRestorationState
  provenance?: Record<string, PanelProvenance>
  /**
   * Optional (Step 6B, Policy B); absent means nothing is protected. Added to
   * version 1: a build that does not know it reads the record as malformed
   * (its parser refuses unknown keys) -- see the Step 6B report, Q.7.
   */
  composition?: Record<string, CompositionProtection>
  /**
   * Set when the live facts could not be read at capture (malformed). The
   * document is still saved, so board content is never held back; on
   * opening, nothing is restored and the person is told. Reset panel layout
   * is the way out, as for malformed facts on the canvas.
   */
  unreadable?: true
}

/** What the stored record says, before it is trusted. */
export type StoredRecoveryRead =
  /** Not migrated: the board was saved before Step 5 (or by an older build). */
  | { status: 'absent' }
  | { status: 'valid'; recovery: LocalPresentationRecovery }
  | { status: 'malformed' }
  /** Written by a newer build: neither read nor overwritten. */
  | { status: 'unsupported-version'; version: unknown }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseRect(value: unknown): RestoreRect | null {
  if (!isRecord(value)) return null
  const { x, y, w, h, rotation } = value
  if (![x, y, w, h, rotation].every((n) => typeof n === 'number' && Number.isFinite(n)) || Object.keys(value).length !== 5) return null
  return { x: x as number, y: y as number, w: w as number, h: h as number, rotation: rotation as number }
}

/** A stored map of rectangle classifications (provenance or composition), strictly; null when unreadable. */
function parseClassification(value: unknown): Record<string, PanelProvenance> | null {
  if (!isRecord(value)) return null
  const out: Record<string, PanelProvenance> = {}
  for (const [panelId, entry] of Object.entries(value)) {
    if (panelId === '__proto__' || !isRecord(entry)) return null
    const classes: PanelProvenance = {}
    for (const [key, flag] of Object.entries(entry)) {
      if (key === 'current') {
        const rect = parseRect(flag)
        if (!rect) return null
        classes.current = rect
      } else if ((key === 'focusRestore' || key === 'fullScreenRestore') && flag === true) classes[key] = true
      else return null
    }
    Object.defineProperty(out, panelId, { value: classes, enumerable: true, writable: true, configurable: true })
  }
  return out
}

/** Reads a stored value strictly; never repairs. */
export function parseLocalPresentationRecovery(value: unknown): StoredRecoveryRead {
  if (value === undefined) return { status: 'absent' }
  if (!isRecord(value)) return { status: 'malformed' }
  if (value.version !== LOCAL_PRESENTATION_VERSION) {
    return typeof value.version === 'number' && value.version > LOCAL_PRESENTATION_VERSION ? { status: 'unsupported-version', version: value.version } : { status: 'malformed' }
  }
  const facts = parseRestorationState(value.facts)
  if (facts.status !== 'valid') return { status: 'malformed' }
  const recovery: LocalPresentationRecovery = { version: LOCAL_PRESENTATION_VERSION, facts: facts.state }
  if (value.unreadable !== undefined) {
    if (value.unreadable !== true) return { status: 'malformed' }
    recovery.unreadable = true
  }
  for (const field of ['provenance', 'composition'] as const) {
    if (value[field] === undefined) continue
    const classes = parseClassification(value[field])
    if (!classes) return { status: 'malformed' }
    if (Object.keys(classes).length) recovery[field] = classes
  }
  for (const key of Object.keys(value)) {
    if (!['version', 'facts', 'provenance', 'composition', 'unreadable'].includes(key)) return { status: 'malformed' }
  }
  return { status: 'valid', recovery }
}

/** The explicit "nothing active" state every new or migrated board carries. */
export function emptyLocalPresentationRecovery(): LocalPresentationRecovery {
  return { version: LOCAL_PRESENTATION_VERSION, facts: {} }
}

/**
 * The recovery for a capture: the live facts, entries for panels not in the
 * document left out (a deleted panel's dormant entry is only useful to this
 * visit's undo history, which a reopened board does not have), and the
 * provenance given. Malformed live facts are not serialised as valid: the
 * capture is marked unreadable instead. Pure; plain copies only.
 */
export function captureLocalPresentationRecovery(
  live: RestorationRead,
  panels: readonly RestorablePanel[],
  provenance: Record<string, PanelProvenance>,
  composition: Record<string, CompositionProtection> = {},
): LocalPresentationRecovery {
  if (live.status !== 'valid') return { version: LOCAL_PRESENTATION_VERSION, facts: {}, unreadable: true }
  const facts = JSON.parse(JSON.stringify(withoutStaleEntries(live.state, panels))) as PresentationRestorationState
  const present = new Set(panels.map((panel) => panel.panelId))
  const keep = (classes: Record<string, PanelProvenance>) => Object.fromEntries(Object.entries(classes).filter(([panelId, entry]) => present.has(panelId) && Object.keys(entry).length > 0))
  const recovery: LocalPresentationRecovery = { version: LOCAL_PRESENTATION_VERSION, facts }
  const kept = keep(provenance)
  if (Object.keys(kept).length) recovery.provenance = JSON.parse(JSON.stringify(kept)) as Record<string, PanelProvenance>
  const protectedRects = keep(composition)
  if (Object.keys(protectedRects).length) recovery.composition = JSON.parse(JSON.stringify(protectedRects)) as Record<string, CompositionProtection>
  return recovery
}

export interface HydratedRecovery {
  facts: PresentationRestorationState
  provenance: Record<string, PanelProvenance>
  composition: Record<string, CompositionProtection>
  /** Panels whose facts could not be used against the opened document; their temporary presentation is not restored. */
  dropped: string[]
  /** The capture itself was marked unreadable. */
  unreadable: boolean
}

/**
 * Checks captured recovery against the document actually opened. A panel
 * whose entries do not fit (missing, wrong type, a rectangle it cannot have,
 * a focus entry while not focused...) loses all its entries: one invalid
 * layer of a chain makes the rest of that panel's chain uninterpretable.
 * Other panels' valid facts are kept. Nothing is invented.
 */
export function validateRecoveryForPanels(recovery: LocalPresentationRecovery, panels: readonly RestorablePanel[]): HydratedRecovery {
  let facts = withoutStaleEntries(recovery.facts, panels)
  const dropped = new Set<string>()
  for (let pass = 0; pass < 4; pass += 1) {
    const problems = checkRestorationState(facts, panels)
    const bad = problems.flatMap((problem) => ('panelId' in problem ? [problem.panelId] : []))
    if (!bad.length) break
    bad.forEach((panelId) => dropped.add(panelId))
    facts = withoutPanels(facts, bad)
  }
  const present = new Set(panels.map((panel) => panel.panelId))
  const usable = ([panelId]: [string, unknown]) => present.has(panelId) && !dropped.has(panelId)
  const provenance = Object.fromEntries(Object.entries(recovery.provenance ?? {}).filter(usable))
  const composition = Object.fromEntries(Object.entries(recovery.composition ?? {}).filter(usable))
  return { facts, provenance, composition, dropped: [...dropped], unreadable: recovery.unreadable === true }
}

/**
 * The composition a received board's Music panels arrive in, protected from
 * the app refitting it on its own (Policy B): each Music panel's current
 * rectangle -- even one also marked as set by hand: that mark only stops the
 * app's fitting, while protection is also what keeps playing music from
 * reshaping it (SpotifyPanel's return from Spotify) -- and the rectangles
 * its focus view and full screen give back, unless already marked as set by
 * hand (for those, the mark does all protection does), and except panels whose received facts could not be used (`dropped`): an
 * incomplete chain is not dressed up as a composition. Derived from the
 * imported document and its checked recovery, never from the sender's
 * measurements. Pure.
 */
export function protectReceivedComposition(document: TLStoreSnapshot, checked: Pick<HydratedRecovery, 'facts' | 'provenance' | 'dropped'>): Record<string, CompositionProtection> {
  const out: Record<string, CompositionProtection> = {}
  const dropped = new Set(checked.dropped)
  for (const panel of restorablePanelsOfDocument(document)) {
    if (panel.type !== 'spotify' || dropped.has(panel.panelId)) continue
    const entry: CompositionProtection = {}
    const inFullScreen = checked.facts.fullScreen?.panelId === panel.panelId
    // Full screen's rectangle fills the recipient's window and is kept filling
    // it: never a size to hold. The rectangles remembered beneath it are.
    if (!inFullScreen) entry.current = { x: panel.x, y: panel.y, w: panel.w, h: panel.h, rotation: panel.rotation }
    // A remembered rectangle is protected whether or not it was also set by
    // hand: the two say different things, and both are kept, so the one given
    // back is still the person's size and still not reshaped by playing music.
    if (checked.facts.focus?.[panel.panelId]) entry.focusRestore = true
    if (inFullScreen) entry.fullScreenRestore = true
    if (Object.keys(entry).length) out[panel.panelId] = entry
  }
  return out
}

// ------------------------------------------------------------ portable form

/** How exactly one panel could be given back its ordinary presentation. */
export type OrdinaryResolution =
  /** Already ordinary, or every temporary treatment undone from remembered rectangles. */
  | 'exact'
  /** Some treatments undone; the one beneath could not be (focus memory missing): best available geometry kept. */
  | 'partial'
  /** A temporary presentation with nothing remembered: current geometry kept. */
  | 'missing'
  /** The facts could not be read: current geometry kept. */
  | 'invalid'

export interface PortableProjection {
  /** The same document with every panel in its ordinary presentation. A new object; the input is not changed. */
  document: TLStoreSnapshot
  /** True when every panel resolved exactly. */
  exact: boolean
  /** Panels that did not resolve exactly, and how far they got. */
  incomplete: Record<string, Exclude<OrdinaryResolution, 'exact'>>
}

const isPanelRecord = (record: unknown): record is PanelShape =>
  isRecord(record) && record.typeName === 'shape' && record.type === PANEL_SHAPE_TYPE && isRecord(record.props)

/** The panels of a saved document, as restoration sees them. Reads only. */
export function restorablePanelsOfDocument(document: TLStoreSnapshot): RestorablePanel[] {
  return Object.values(document.store).filter(isPanelRecord).map((shape) => restorablePanelFromShape(shape))
}

/**
 * A board's ordinary content from a saved document and the recovery saved
 * with it, for transfer (export, duplication; later a server or Drive copy).
 * Every temporary treatment is undone with the app's own resolver
 * (resolveOrdinaryGeometry: full screen, then focus view, then a collapsed
 * search with the larger-height rule); focus view is turned off on every
 * panel, including focus views that never changed the size. Nothing local
 * (facts, provenance) is in the result. Where a remembered rectangle is
 * missing, the best available geometry is kept and the panel is reported.
 * Pure: the inputs are not changed.
 */
export function projectOrdinaryDocument(document: TLStoreSnapshot, recovery: StoredRecoveryRead): PortableProjection {
  const shapes = Object.values(document.store).filter(isPanelRecord)
  const panels = shapes.map((shape) => restorablePanelFromShape(shape))
  const usable = recovery.status === 'valid' && !recovery.recovery.unreadable
  const facts = usable ? validateRecoveryForPanels(recovery.recovery, panels).facts : {}
  const store: TLStoreSnapshot['store'] = { ...document.store }
  const incomplete: PortableProjection['incomplete'] = {}

  for (const shape of shapes) {
    const panel = restorablePanelFromShape(shape)
    const temporary = panel.focusView || facts.fullScreen?.panelId === panel.panelId || !!facts.searchCollapse?.[panel.panelId]
    let rect: RestoreRect = { x: panel.x, y: panel.y, w: panel.w, h: panel.h, rotation: panel.rotation }
    let outcome: OrdinaryResolution = 'exact'
    if (!usable) {
      // Without readable facts nothing remembered can be trusted; a focus
      // flag is still removed below.
      if (temporary) outcome = recovery.status === 'absent' ? 'missing' : 'invalid'
    } else {
      const resolved = resolveOrdinaryGeometry(facts, panel)
      if (resolved.status === 'resolved') rect = resolved.rect
      else if (resolved.status === 'missing') {
        if (resolved.partial) rect = resolved.partial.rect
        outcome = resolved.partial ? 'partial' : 'missing'
      }
    }
    if (outcome !== 'exact') incomplete[panel.panelId] = outcome
    const next: PanelShape = { ...shape, x: rect.x, y: rect.y, rotation: rect.rotation, props: { ...shape.props, w: rect.w, h: rect.h, focusView: false } }
    if (!deepEqual(next, shape)) store[shape.id] = next
  }
  return { document: { ...document, store }, exact: Object.keys(incomplete).length === 0, incomplete }
}

// ------------------------------------------------------- shared presentation

/**
 * A board's presentation as it travels with a shared board (Stage 1, Step
 * 6B): the optional `presentation` field of an archive manifest, beside the
 * board's composed panels, which the manifest already carries as they are
 * (full-screen and focused rectangles included). It is a *transfer* value:
 * read once, when the board is received, and turned into the new board's
 * local recovery in the same transaction that creates it. Never an authority
 * over a board that is open.
 *
 * - `facts`: the restoration facts (what each temporary presentation gives
 *   back), keyed by the archive's own panel ids. Plain Canvas values.
 * - `sizing`: which of those sizes were set by hand -- the classification,
 *   not the sender's runtime tracking of it.
 * - `framing`: the part of the Canvas the sender could see, in Canvas units
 *   (the usable area below the toolbar), so the recipient's first view can
 *   show the same part of the board.
 *
 * Nothing device-local travels: no camera as such, viewport, toolbar or
 * player measurement, history, pending request or playback. Versioned on its
 * own; the archive format stays at version 3.
 */
export const PORTABLE_PRESENTATION_VERSION = 1

export interface PortableFraming {
  region: { x: number; y: number; w: number; h: number }
}

export interface PortablePresentation {
  version: typeof PORTABLE_PRESENTATION_VERSION
  facts: PresentationRestorationState
  sizing?: Record<string, PanelProvenance>
  framing?: PortableFraming
}

/** What was wrong with part of a received presentation; the rest is kept. */
export type PortableProblem =
  | { kind: 'panel'; panelId: string }
  | { kind: 'sizing'; panelId: string }
  | { kind: 'framing' }
  | { kind: 'unmapped'; panelId: string }

export type PortablePresentationRead =
  | { status: 'absent' }
  | { status: 'valid'; presentation: PortablePresentation; problems: PortableProblem[] }
  /** Not an object, or its structure cannot be read at all: ignored. */
  | { status: 'malformed' }
  /** Written by a newer version: ignored, as an older app would. */
  | { status: 'unsupported-version'; version: unknown }

/**
 * Archive panel ids are already checked (`isSafeId`) where panels are read;
 * keys here are checked again because they name properties of plain
 * objects: the same pattern, and never a name objects inherit.
 */
const SAFE_ID = /^[A-Za-z0-9_-]{1,120}$/
const RESERVED_KEYS = new Set(['__proto__', 'constructor', 'prototype', 'toString', 'valueOf', 'hasOwnProperty'])
const isSafeKey = (value: unknown): value is string => typeof value === 'string' && SAFE_ID.test(value) && !RESERVED_KEYS.has(value)

/**
 * The bound on a framing region. The region is the sender's usable viewport
 * in Canvas units: its width is the viewport's CSS width divided by the
 * camera zoom, and the app's smallest zoom is 0.1 (tldraw's first zoom
 * step), so even a 10,000-pixel window gives 100,000 units. Positions are
 * where the camera was; panels can be anywhere, so they are bounded only
 * generously, to keep the arithmetic finite and meaningful.
 */
const MAX_FRAMING_SIZE = 1_000_000
const MAX_FRAMING_POSITION = 10_000_000

function parseRestoreRect(value: unknown): RestoreRect | null {
  const rect = parseRect(value)
  return rect && rect.w > 0 && rect.h > 0 ? rect : null
}

function parseFraming(value: unknown): PortableFraming | null {
  if (!isRecord(value) || Object.keys(value).some((key) => key !== 'region') || !isRecord(value.region)) return null
  const { x, y, w, h } = value.region
  if (Object.keys(value.region).length !== 4) return null
  if (![x, y, w, h].every((n) => typeof n === 'number' && Number.isFinite(n))) return null
  if ((w as number) <= 0 || (h as number) <= 0 || (w as number) > MAX_FRAMING_SIZE || (h as number) > MAX_FRAMING_SIZE) return null
  if (Math.abs(x as number) > MAX_FRAMING_POSITION || Math.abs(y as number) > MAX_FRAMING_POSITION) return null
  return { region: { x: x as number, y: y as number, w: w as number, h: h as number } }
}

function parseSizingEntry(value: unknown): PanelProvenance | null {
  if (!isRecord(value)) return null
  const out: PanelProvenance = {}
  for (const [key, flag] of Object.entries(value)) {
    if (key === 'current') {
      const rect = parseRestoreRect(flag)
      if (!rect) return null
      out.current = rect
    } else if ((key === 'focusRestore' || key === 'fullScreenRestore') && flag === true) out[key] = true
    else return null
  }
  return Object.keys(out).length ? out : null
}

/**
 * Reads a received `presentation` value. Untrusted input: never repaired,
 * never trusted for more than it says. A panel with one unreadable entry
 * loses every entry it has (a restoration chain is only meaningful whole);
 * other panels keep theirs. Unreadable sizing for a panel drops that
 * classification only; an unreadable framing drops the framing only. Whether
 * the facts fit the board they arrive with is checked later, against the
 * imported document (`remapPortablePresentation`, then
 * `validateRecoveryForPanels`). Pure: the input is not changed.
 */
export function parsePortablePresentation(value: unknown): PortablePresentationRead {
  if (value === undefined) return { status: 'absent' }
  if (!isRecord(value)) return { status: 'malformed' }
  if (value.version !== PORTABLE_PRESENTATION_VERSION) {
    return typeof value.version === 'number' && Number.isFinite(value.version) && value.version > PORTABLE_PRESENTATION_VERSION
      ? { status: 'unsupported-version', version: value.version }
      : { status: 'malformed' }
  }
  if (Object.keys(value).some((key) => !['version', 'facts', 'sizing', 'framing'].includes(key))) return { status: 'malformed' }
  if (!isRecord(value.facts) || Object.keys(value.facts).some((key) => !['fullScreen', 'focus', 'searchCollapse'].includes(key))) return { status: 'malformed' }
  const problems: PortableProblem[] = []
  const bad = new Set<string>()
  const raw = value.facts

  let fullScreen: PresentationRestorationState['fullScreen']
  if (raw.fullScreen !== undefined) {
    const entry = raw.fullScreen
    const panelId = isRecord(entry) ? entry.panelId : undefined
    const restore = isRecord(entry) && Object.keys(entry).length === 2 ? parseRestoreRect(entry.restore) : null
    if (!isSafeKey(panelId)) return { status: 'malformed' }
    if (restore) fullScreen = { panelId, restore }
    else bad.add(panelId)
  }
  const focus: Record<string, { restore: RestoreRect }> = {}
  if (raw.focus !== undefined) {
    if (!isRecord(raw.focus)) return { status: 'malformed' }
    for (const [panelId, entry] of Object.entries(raw.focus)) {
      if (!isSafeKey(panelId)) return { status: 'malformed' }
      const restore = isRecord(entry) && Object.keys(entry).length === 1 ? parseRestoreRect(entry.restore) : null
      if (restore) focus[panelId] = { restore }
      else bad.add(panelId)
    }
  }
  const searchCollapse: Record<string, { restoreHeight: number }> = {}
  if (raw.searchCollapse !== undefined) {
    if (!isRecord(raw.searchCollapse)) return { status: 'malformed' }
    for (const [panelId, entry] of Object.entries(raw.searchCollapse)) {
      if (!isSafeKey(panelId)) return { status: 'malformed' }
      const height = isRecord(entry) && Object.keys(entry).length === 1 ? entry.restoreHeight : undefined
      if (typeof height === 'number' && Number.isFinite(height) && height > 0) searchCollapse[panelId] = { restoreHeight: height }
      else bad.add(panelId)
    }
  }
  for (const panelId of bad) problems.push({ kind: 'panel', panelId })

  let facts: PresentationRestorationState = {}
  if (fullScreen) facts.fullScreen = fullScreen
  if (Object.keys(focus).length) facts.focus = focus
  if (Object.keys(searchCollapse).length) facts.searchCollapse = searchCollapse
  facts = withoutPanels(facts, bad)
  // The same strict reading the app gives its own facts, as a last check.
  if (parseRestorationState(facts).status !== 'valid') return { status: 'malformed' }

  const presentation: PortablePresentation = { version: PORTABLE_PRESENTATION_VERSION, facts }
  if (value.sizing !== undefined) {
    if (!isRecord(value.sizing)) problems.push({ kind: 'sizing', panelId: '*' })
    else {
      const sizing: Record<string, PanelProvenance> = {}
      for (const [panelId, entry] of Object.entries(value.sizing)) {
        if (!isSafeKey(panelId)) { problems.push({ kind: 'sizing', panelId: '*' }); continue }
        const parsed = parseSizingEntry(entry)
        if (parsed && !bad.has(panelId)) sizing[panelId] = parsed
        else if (!parsed) problems.push({ kind: 'sizing', panelId })
      }
      if (Object.keys(sizing).length) presentation.sizing = sizing
    }
  }
  if (value.framing !== undefined) {
    const framing = parseFraming(value.framing)
    if (framing) presentation.framing = framing
    else problems.push({ kind: 'framing' })
  }
  return { status: 'valid', presentation, problems }
}

export interface RemappedPresentation {
  /** The recovery for the new board: facts and sizing under the new panel ids. Not yet checked against its document. */
  recovery: LocalPresentationRecovery
  framing?: PortableFraming
  /** Source panels with information but no destination (left out of the import): that information was dropped. */
  unmapped: string[]
}

/**
 * Puts a received presentation under the panel ids the importer gave the
 * new board (`panelIdMap`, source id -> new id; storage.ts
 * importBoardContentAtomic). An entry whose source panel has no destination
 * is dropped, never moved to another panel. For a board reopened under its
 * own ids (a future server copy), the map is the identity. Pure.
 */
export function remapPortablePresentation(presentation: PortablePresentation, panelIdMap: ReadonlyMap<string, string>): RemappedPresentation {
  const unmapped = new Set<string>()
  const to = (panelId: string) => {
    const id = panelIdMap.get(panelId)
    if (!id) unmapped.add(panelId)
    return id
  }
  const facts: PresentationRestorationState = {}
  const { fullScreen, focus, searchCollapse } = presentation.facts
  if (fullScreen) {
    const id = to(fullScreen.panelId)
    if (id) facts.fullScreen = { panelId: id, restore: { ...fullScreen.restore } }
  }
  const remapEntries = <T,>(entries: Record<string, T> | undefined, copy: (entry: T) => T) => {
    const out: Record<string, T> = {}
    for (const [panelId, entry] of Object.entries(entries ?? {})) {
      const id = to(panelId)
      if (id) out[id] = copy(entry)
    }
    return Object.keys(out).length ? out : undefined
  }
  const remappedFocus = remapEntries(focus, (entry) => ({ restore: { ...entry.restore } }))
  if (remappedFocus) facts.focus = remappedFocus
  const remappedCollapse = remapEntries(searchCollapse, (entry) => ({ restoreHeight: entry.restoreHeight }))
  if (remappedCollapse) facts.searchCollapse = remappedCollapse
  const sizing = remapEntries(presentation.sizing, (entry) => JSON.parse(JSON.stringify(entry)) as PanelProvenance)
  const recovery: LocalPresentationRecovery = { version: LOCAL_PRESENTATION_VERSION, facts }
  if (sizing) recovery.provenance = sizing
  return {
    recovery,
    ...(presentation.framing ? { framing: { region: { ...presentation.framing.region } } } : {}),
    unmapped: [...unmapped],
  }
}

export interface SharedPresentationCapture {
  /** Absent when the board's own recovery could not be read (unsupported, malformed, unreadable). */
  presentation?: PortablePresentation
  /** Panels whose temporary presentation cannot be undone from what the board remembers (or could not be read): shared as they look, with nothing to undo it. */
  incomplete: string[]
  /** The board's own recovery could not be read (a newer version's, or damaged): nothing of its presentation is shared. */
  unreadable?: true
}

/**
 * The portable presentation of a saved board, for sharing it as composed:
 * the facts and sizing saved with this very document (Step 5), checked
 * against it, plus the sender's framing. Facts that do not fit their panels
 * are left out (never repaired); panels left in a temporary presentation
 * with nothing to undo it are reported. A board whose recovery cannot be
 * read gets no presentation at all: it is shared as saved. Pure.
 */
export function captureSharedPresentation(document: TLStoreSnapshot, stored: StoredRecoveryRead, framing?: PortableFraming): SharedPresentationCapture {
  const panels = restorablePanelsOfDocument(document)
  if (stored.status !== 'valid' || stored.recovery.unreadable) {
    // What would need undoing, with nothing readable to undo it.
    return { incomplete: Object.keys(projectOrdinaryDocument(document, stored).incomplete), unreadable: true }
  }
  const checked = validateRecoveryForPanels(stored.recovery, panels)
  const presentation: PortablePresentation = { version: PORTABLE_PRESENTATION_VERSION, facts: JSON.parse(JSON.stringify(checked.facts)) as PresentationRestorationState }
  if (Object.keys(checked.provenance).length) presentation.sizing = JSON.parse(JSON.stringify(checked.provenance)) as Record<string, PanelProvenance>
  if (framing) presentation.framing = { region: { ...framing.region } }
  const projection = projectOrdinaryDocument(document, { status: 'valid', recovery: { version: LOCAL_PRESENTATION_VERSION, facts: checked.facts } })
  const incomplete = new Set([...checked.dropped, ...Object.keys(projection.incomplete)])
  return { presentation, incomplete: [...incomplete] }
}
