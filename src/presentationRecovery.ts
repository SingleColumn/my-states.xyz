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

export interface LocalPresentationRecovery {
  version: typeof LOCAL_PRESENTATION_VERSION
  /** The valid restoration facts at capture, entries for absent panels removed. Empty means none active. */
  facts: PresentationRestorationState
  provenance?: Record<string, PanelProvenance>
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
  if (value.provenance !== undefined) {
    if (!isRecord(value.provenance)) return { status: 'malformed' }
    const provenance: Record<string, PanelProvenance> = {}
    for (const [panelId, entry] of Object.entries(value.provenance)) {
      if (panelId === '__proto__' || !isRecord(entry)) return { status: 'malformed' }
      const out: PanelProvenance = {}
      for (const [key, flag] of Object.entries(entry)) {
        if (key === 'current') {
          const rect = parseRect(flag)
          if (!rect) return { status: 'malformed' }
          out.current = rect
        } else if ((key === 'focusRestore' || key === 'fullScreenRestore') && flag === true) out[key] = true
        else return { status: 'malformed' }
      }
      provenance[panelId] = out
    }
    if (Object.keys(provenance).length) recovery.provenance = provenance
  }
  for (const key of Object.keys(value)) {
    if (!['version', 'facts', 'provenance', 'unreadable'].includes(key)) return { status: 'malformed' }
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
): LocalPresentationRecovery {
  if (live.status !== 'valid') return { version: LOCAL_PRESENTATION_VERSION, facts: {}, unreadable: true }
  const facts = JSON.parse(JSON.stringify(withoutStaleEntries(live.state, panels))) as PresentationRestorationState
  const present = new Set(panels.map((panel) => panel.panelId))
  const kept = Object.fromEntries(Object.entries(provenance).filter(([panelId, entry]) => present.has(panelId) && Object.keys(entry).length > 0))
  const recovery: LocalPresentationRecovery = { version: LOCAL_PRESENTATION_VERSION, facts }
  if (Object.keys(kept).length) recovery.provenance = JSON.parse(JSON.stringify(kept)) as Record<string, PanelProvenance>
  return recovery
}

export interface HydratedRecovery {
  facts: PresentationRestorationState
  provenance: Record<string, PanelProvenance>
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
  const provenance = Object.fromEntries(Object.entries(recovery.provenance ?? {}).filter(([panelId]) => present.has(panelId) && !dropped.has(panelId)))
  return { facts, provenance, dropped: [...dropped], unreadable: recovery.unreadable === true }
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
