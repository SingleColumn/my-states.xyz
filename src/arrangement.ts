import { checkPanelGeometry } from './panelLayout'
import type { CommandInputs, CommandPanel, CommandPlan } from './presentationCommands'
import type { PresentationChange } from './presentationPublication'
import {
  normaliseRestorationState,
  resolveOrdinaryGeometry,
  restorationMetaValue,
  withoutStaleEntries,
  type PresentationRestorationState,
  type RestoreRect,
} from './presentationRestoration'

/**
 * Canvas layout arrangements (Stage 2A): applying a layout definition to an
 * explicit choice of the board's panels, as one change.
 *
 * A definition is an input to that one change, never board state: nothing
 * about it is stored, shared or enforced afterwards. The panels' records are
 * what the board keeps; after an arrangement they are ordinary panels the
 * person can move, resize, hide or rearrange as they like.
 *
 * `planArrangement` is pure. It reads the same snapshot as the presentation
 * commands (`readCommandInputs`) and returns either one complete change --
 * every participant's new rectangle, every other panel hidden, every
 * temporary presentation resolved, the facts that remain -- or why the
 * arrangement cannot be made. Publishing it (App.tsx, applyArrangement) goes
 * through the same preparation, validation and publication as every command.
 */

/** The kinds of panel a layout can place: Images, Writing and Music. Others on the board are hidden by it. */
export const ARRANGEMENT_PANEL_TYPES = ['slideshow', 'notes', 'spotify'] as const
export type ArrangementPanelType = (typeof ARRANGEMENT_PANEL_TYPES)[number]

/**
 * One slot: a panel type and its rectangle in fixed canvas units, relative to
 * the definition's reference origin (0, 0). Never scaled: not to the window,
 * the zoom or the panels' current sizes.
 */
export interface ArrangementSlot {
  readonly type: ArrangementPanelType
  readonly x: number
  readonly y: number
  readonly w: number
  readonly h: number
}

/**
 * A layout definition. `reference` is the rectangle the slots are authored
 * in (0, 0, w, h); it is not a frame on the board. At most one slot per type:
 * the slot's type is its identity, so assignments are keyed by it.
 */
export interface ArrangementDefinition {
  readonly id: string
  readonly reference: { readonly w: number; readonly h: number }
  readonly slots: readonly ArrangementSlot[]
}

/**
 * Which existing panel fills which slot, by slot type, the result of matching
 * (Stage 2C). A slot left out stays empty; nothing is created for it.
 */
export type ArrangementAssignment = Readonly<Partial<Record<ArrangementPanelType, string>>>

export type ArrangementRejectionReason =
  /** The definition breaks a rule below (`detail` says which). */
  | 'invalid-definition'
  /** A slot the definition does not have, or one panel given two slots. */
  | 'invalid-assignment'
  /** No panel assigned to any slot: the arrangement is unavailable. */
  | 'no-participants'
  /** An assigned panel is not on this board's page. */
  | 'missing-panel'
  /** An assigned panel is not of its slot's type. */
  | 'wrong-panel-type'
  /** A participant inside a group, or a grouped panel that would need its rectangle changed. */
  | 'nested'
  /** A rotated participant, or a rotated panel that would need its rectangle changed. */
  | 'rotated'
  /** A shown panel locked on purpose, or a panel in a locked group, that this change would touch. */
  | 'locked'
  /** A hidden panel that is not locked: inconsistent, reported rather than repaired. */
  | 'inconsistent-visibility'
  /** The board's restoration facts are malformed. Reset panel layout clears them. */
  | 'invalid-restoration-state'
  /** A panel's ordinary rectangle cannot be recovered (focus view entered before a reload, say). */
  | 'restore-unavailable'
  /** A rectangle this change would write does not fit the panel. */
  | 'invalid-geometry'

export type ArrangementPlanResult =
  | {
      status: 'ready'
      plan: CommandPlan & { status: 'ready' }
      /** How the target was placed: the panels whose ordinary rectangles anchored it, and the offset applied to every slot. */
      anchor: { panelIds: readonly string[]; dx: number; dy: number }
    }
  | { status: 'refused'; reason: ArrangementRejectionReason; panelIds?: readonly string[]; detail?: string }

/**
 * What applying an arrangement came to (App.tsx, applyArrangement): `ok` with
 * `reason` 'published' or 'unchanged' (already arranged: no step, no save);
 * otherwise why not -- a reason above with the panels concerned, or a
 * publication refusal ('busy' during a drag, 'read-only', 'canvas-unsafe',
 * 'stale', 'locked', 'nested', 'rotated', 'invalid-geometry', ...).
 */
export interface ArrangementOutcome {
  ok: boolean
  reason: string
  panelIds?: readonly string[]
  detail?: string
}

type DefinitionProblem = { reason: 'invalid-definition'; detail: string }

const finite = (...values: unknown[]) => values.every((value) => typeof value === 'number' && Number.isFinite(value))
const isArrangementType = (type: unknown): type is ArrangementPanelType => (ARRANGEMENT_PANEL_TYPES as readonly unknown[]).includes(type)

/**
 * The rules a definition must meet. These are rules for authoring a layout,
 * not constraints on the board it produces: slots inside the reference
 * rectangle, not overlapping, one per type, each at least the panel's
 * minimum size (no clamping, no repair).
 */
export function validateArrangementDefinition(definition: ArrangementDefinition): DefinitionProblem | null {
  const problem = (detail: string): DefinitionProblem => ({ reason: 'invalid-definition', detail })
  if (!definition || typeof definition.id !== 'string' || definition.id === '') return problem('id')
  const reference = definition.reference
  if (!reference || !finite(reference.w, reference.h) || reference.w <= 0 || reference.h <= 0) return problem('reference')
  if (!Array.isArray(definition.slots) || definition.slots.length === 0) return problem('no-slots')
  const seen = new Set<string>()
  for (const slot of definition.slots) {
    if (!isArrangementType(slot?.type)) return problem('slot-type')
    if (seen.has(slot.type)) return problem('duplicate-slot')
    seen.add(slot.type)
    if (!finite(slot.x, slot.y, slot.w, slot.h) || slot.w <= 0 || slot.h <= 0) return problem('slot-rectangle')
    if (slot.x < 0 || slot.y < 0 || slot.x + slot.w > reference.w || slot.y + slot.h > reference.h) return problem('slot-outside-reference')
    if (checkPanelGeometry(slot.type, false, slot)) return problem('slot-below-minimum')
  }
  const slots = definition.slots
  for (let i = 0; i < slots.length; i++) {
    for (let j = i + 1; j < slots.length; j++) {
      const a = slots[i], b = slots[j]
      if (a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h) return problem('slots-overlap')
    }
  }
  return null
}

/**
 * What stops a panel taking part in an arrangement, from its own record: in a
 * group, rotated, locked while shown (on purpose), in a locked group, or
 * hidden without the lock hiding gives it. Shared by the planner and layout
 * matching (layoutMatching.ts), so the two cannot disagree.
 */
export function participantRecordProblem(panel: CommandPanel): Extract<ArrangementRejectionReason, 'nested' | 'rotated' | 'locked' | 'inconsistent-visibility'> | null {
  if (!panel.onPage) return 'nested'
  if (panel.rotation !== 0) return 'rotated'
  if (panel.ancestorLocked || (panel.locked && panel.visible)) return 'locked'
  if (!panel.visible && panel.locked === false) return 'inconsistent-visibility'
  return null
}

/**
 * Everything that stops a panel taking part, given the board's facts: its
 * record (above), and whether its ordinary rectangle can be recovered and is
 * upright -- exactly what planArrangement checks for a participant.
 */
export function participantProblem(state: PresentationRestorationState, panel: CommandPanel): Extract<ArrangementRejectionReason, 'nested' | 'rotated' | 'locked' | 'inconsistent-visibility' | 'restore-unavailable'> | null {
  const record = participantRecordProblem(panel)
  if (record) return record
  const resolved = resolveOrdinaryGeometry(state, panel)
  if (resolved.status === 'missing' || resolved.status === 'full-screen-on-top') return 'restore-unavailable'
  if (resolved.status === 'resolved' && resolved.rect.rotation !== 0) return 'rotated'
  return null
}

type Rect = { x: number; y: number; w: number; h: number }
const rectOf = (panel: CommandPanel): RestoreRect => ({ x: panel.x, y: panel.y, w: panel.w, h: panel.h, rotation: panel.rotation })
const sameRect = (a: RestoreRect, b: RestoreRect) => a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h && a.rotation === b.rotation
const centreOf = (rects: readonly Rect[]) => {
  const minX = Math.min(...rects.map((r) => r.x))
  const minY = Math.min(...rects.map((r) => r.y))
  const maxX = Math.max(...rects.map((r) => r.x + r.w))
  const maxY = Math.max(...rects.map((r) => r.y + r.h))
  return { x: (minX + maxX) / 2, y: (minY + maxY) / 2 }
}
/** A panel the facts or its focus flag show in a temporary presentation. */
const isTemporary = (state: PresentationRestorationState, panel: CommandPanel) =>
  panel.focusView || state.fullScreen?.panelId === panel.panelId || !!state.focus?.[panel.panelId] || !!state.searchCollapse?.[panel.panelId]

/**
 * Applying `definition` with `assignment` to the board in `inputs`, as one
 * change. Pure: reads its arguments only, changes none of them.
 *
 * 1. Every assigned panel must be on the page, upright, of its slot's type
 *    and safely writable; a slot with no assignment stays empty.
 * 2. Each participant's ordinary rectangle is recovered with the restoration
 *    rules (resolveOrdinaryGeometry): full screen, then focus view, then a
 *    put-away search. A rectangle that cannot be recovered refuses the whole
 *    arrangement; nothing is invented.
 * 3. Anchor: the participants that are shown now (all of them when none is)
 *    keep the centre of their ordinary rectangles; the same participants'
 *    slots are centred there, and every slot moves by that same offset.
 *    Nothing else -- no other panel, no empty slot, the window or the camera
 *    -- takes part.
 * 4. Participants: their slot rectangle, upright, shown, out of focus view.
 *    Every other panel: hidden, after its own temporary presentation is
 *    resolved to its ordinary rectangle; one already hidden and ordinary is
 *    left exactly as it is.
 * 5. The facts that remain (temporary presentations resolved, dormant entries
 *    dropped) are written in the same change.
 */
export function planArrangement(inputs: CommandInputs, assignment: ArrangementAssignment, definition: ArrangementDefinition): ArrangementPlanResult {
  const refused = (reason: ArrangementRejectionReason, panelIds?: readonly string[], detail?: string): ArrangementPlanResult =>
    ({ status: 'refused', reason, ...(panelIds ? { panelIds } : {}), ...(detail ? { detail } : {}) })

  const definitionProblem = validateArrangementDefinition(definition)
  if (definitionProblem) return refused('invalid-definition', undefined, definitionProblem.detail)

  // The assignment: known slots only, one slot per panel, at least one panel.
  const slotByType = new Map(definition.slots.map((slot) => [slot.type, slot]))
  const assigned: Array<{ slot: ArrangementSlot; panelId: string }> = []
  const usedPanels = new Set<string>()
  for (const [type, panelId] of Object.entries(assignment ?? {})) {
    if (panelId === undefined) continue
    const slot = slotByType.get(type as ArrangementPanelType)
    if (!slot || typeof panelId !== 'string') return refused('invalid-assignment', typeof panelId === 'string' ? [panelId] : undefined, 'unknown-slot')
    if (usedPanels.has(panelId)) return refused('invalid-assignment', [panelId], 'duplicate-panel')
    usedPanels.add(panelId)
    assigned.push({ slot, panelId })
  }
  if (assigned.length === 0) return refused('no-participants')
  // The definition's slot order, so the plan does not depend on how the assignment was written.
  assigned.sort((a, b) => definition.slots.indexOf(a.slot) - definition.slots.indexOf(b.slot))

  const panelById = new Map(inputs.panels.map((panel) => [panel.panelId, panel]))
  for (const { slot, panelId } of assigned) {
    const panel = panelById.get(panelId)
    if (!panel) return refused('missing-panel', [panelId])
    if (panel.type !== slot.type) return refused('wrong-panel-type', [panelId])
    const problem = participantRecordProblem(panel)
    if (problem) return refused(problem, [panelId])
  }

  if (inputs.facts.status !== 'valid') return refused('invalid-restoration-state')
  let state = withoutStaleEntries(inputs.facts.state, inputs.panels)

  // Participants: ordinary rectangles, through every temporary presentation.
  const ordinary = new Map<string, RestoreRect>()
  for (const { panelId } of assigned) {
    const panel = panelById.get(panelId)!
    const resolved = resolveOrdinaryGeometry(state, panel)
    if (resolved.status === 'missing' || resolved.status === 'full-screen-on-top') return refused('restore-unavailable', [panelId])
    const rect = resolved.status === 'resolved' ? resolved.rect : rectOf(panel)
    if (resolved.status === 'resolved') state = resolved.state
    // Its ordinary rectangle is the one it goes back to: a rotated one cannot be arranged.
    if (rect.rotation !== 0) return refused('rotated', [panelId])
    ordinary.set(panelId, rect)
  }

  // Anchor on the participants shown now, or on all of them when none is.
  const shown = assigned.filter(({ panelId }) => panelById.get(panelId)!.visible)
  const anchorSet = shown.length > 0 ? shown : assigned
  const source = centreOf(anchorSet.map(({ panelId }) => ordinary.get(panelId)!))
  const target = centreOf(anchorSet.map(({ slot }) => slot))
  const dx = source.x - target.x
  const dy = source.y - target.y

  const changes: PresentationChange[] = assigned.map(({ slot, panelId }) => ({
    panelId,
    x: slot.x + dx,
    y: slot.y + dy,
    w: slot.w,
    h: slot.h,
    rotation: 0,
    focusView: false,
    visible: true,
  }))
  for (const change of changes) {
    const type = panelById.get(change.panelId)!.type
    if (checkPanelGeometry(type, false, { x: change.x!, y: change.y!, w: change.w!, h: change.h! })) return refused('invalid-geometry', [change.panelId])
  }

  // Every other panel: hidden, at its ordinary rectangle.
  for (const panel of inputs.panels) {
    if (usedPanels.has(panel.panelId)) continue
    const temporary = isTemporary(state, panel)
    if (!temporary && !panel.visible) continue // already hidden and ordinary: left exactly as it is
    if (!panel.visible && panel.locked === false) return refused('inconsistent-visibility', [panel.panelId])
    if (panel.ancestorLocked || (panel.locked && panel.visible)) return refused('locked', [panel.panelId])
    const change: PresentationChange = { panelId: panel.panelId, visible: false }
    if (temporary) {
      const resolved = resolveOrdinaryGeometry(state, panel)
      if (resolved.status === 'missing' || resolved.status === 'full-screen-on-top') return refused('restore-unavailable', [panel.panelId])
      if (resolved.status === 'resolved') {
        state = resolved.state
        if (!sameRect(resolved.rect, rectOf(panel))) {
          // Giving back a rectangle means writing coordinates: not for a grouped or rotated panel.
          if (!panel.onPage) return refused('nested', [panel.panelId])
          if (resolved.rect.rotation !== 0 || panel.rotation !== 0) return refused('rotated', [panel.panelId])
          Object.assign(change, { x: resolved.rect.x, y: resolved.rect.y, w: resolved.rect.w, h: resolved.rect.h, rotation: resolved.rect.rotation })
        }
      }
      if (panel.focusView) {
        // A grouped panel's focus flag is presentation the publication does not let a grouped write change.
        if (!panel.onPage) return refused('nested', [panel.panelId])
        change.focusView = false
      }
    }
    changes.push(change)
  }

  const musicParticipants = assigned.filter(({ slot }) => slot.type === 'spotify').map(({ panelId }) => panelId)
  return {
    status: 'ready',
    plan: {
      status: 'ready',
      name: 'arrange panels',
      changes,
      meta: restorationMetaValue(normaliseRestorationState(state)),
      options: { mode: 'arrangement' },
      arrangement: { participants: assigned.map(({ panelId }) => panelId), establishesComposition: musicParticipants },
    },
    anchor: { panelIds: anchorSet.map(({ panelId }) => panelId), dx, dy },
  }
}
