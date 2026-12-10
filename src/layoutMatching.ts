import { ARRANGEMENT_PANEL_TYPES, participantProblem, planArrangement, type ArrangementAssignment, type ArrangementDefinition, type ArrangementPanelType } from './arrangement'
import type { CommandInputs, CommandPanel } from './presentationCommands'
import { withoutStaleEntries, type PresentationRestorationState } from './presentationRestoration'

/**
 * Layout matching (Stage 2C): which of the board's panels fills each slot of
 * a layout. Pure -- it reads a snapshot (the same one the presentation
 * commands read, plus the board, the selection and any choices the person
 * made) and returns an explicit assignment for applyArrangement, or what is
 * left to choose. It moves, shows, hides and saves nothing.
 *
 * For each slot, in this order:
 *   1. a choice the person made for it (never replaced by another panel if it
 *      is no longer usable: that is reported as an invalid choice);
 *   2. the one usable panel of the slot's type in the canvas selection;
 *   3. the one usable panel of the slot's type on the board;
 *   4. several usable panels: the person chooses;
 *   5. none: the slot stays empty.
 * Shown and hidden panels count the same: visibility never decides.
 */

export interface LayoutMatchingInputs extends CommandInputs {
  boardId: string | null
  /** Panel ids in the canvas selection. */
  selectedPanelIds: readonly string[]
}

/** Choices the person made, for the board they made them on. */
export interface LayoutChoices {
  boardId: string | null
  panels: Readonly<Partial<Record<ArrangementPanelType, string>>>
}

export type LayoutChoiceProblem = 'missing-panel' | 'wrong-panel-type' | 'other-board' | 'nested' | 'rotated' | 'locked' | 'inconsistent-visibility' | 'restore-unavailable'

export type SlotMatch =
  | { status: 'matched'; type: ArrangementPanelType; panelId: string; source: 'choice' | 'selection' | 'sole-candidate' }
  | { status: 'ambiguous'; type: ArrangementPanelType; candidates: readonly string[] }
  /** No usable panel of this type. `unusable` lists panels of the type that exist but cannot take part. */
  | { status: 'empty'; type: ArrangementPanelType; unusable: readonly string[] }
  | { status: 'invalid-choice'; type: ArrangementPanelType; panelId: string; reason: LayoutChoiceProblem }

export interface LayoutMatchingResult {
  /** One per slot, in the definition's order. */
  slots: readonly SlotMatch[]
  /** The matched slots only. */
  assignment: ArrangementAssignment
  /** A slot is ambiguous or its choice is no longer usable: the person must choose before applying. */
  requiresChoice: boolean
  /** At least one slot has, or could have, a panel. False: the layout is unavailable on this board. */
  hasParticipants: boolean
}

export function matchLayout(inputs: LayoutMatchingInputs, definition: ArrangementDefinition, choices?: LayoutChoices): LayoutMatchingResult {
  // Malformed facts: matching goes by the records alone; the planner refuses the whole arrangement.
  const state: PresentationRestorationState = inputs.facts.status === 'valid' ? withoutStaleEntries(inputs.facts.state, inputs.panels) : {}
  const selected = new Set(inputs.selectedPanelIds)
  const byId = new Map(inputs.panels.map((panel) => [panel.panelId, panel]))
  const usable = (panel: CommandPanel) => participantProblem(state, panel) === null

  const slots: SlotMatch[] = definition.slots.map((slot): SlotMatch => {
    const type = slot.type
    const chosen = choices?.panels[type]
    if (chosen !== undefined) {
      if (choices!.boardId !== inputs.boardId) return { status: 'invalid-choice', type, panelId: chosen, reason: 'other-board' }
      const panel = byId.get(chosen)
      if (!panel) return { status: 'invalid-choice', type, panelId: chosen, reason: 'missing-panel' }
      if (panel.type !== type) return { status: 'invalid-choice', type, panelId: chosen, reason: 'wrong-panel-type' }
      const problem = participantProblem(state, panel)
      if (problem) return { status: 'invalid-choice', type, panelId: chosen, reason: problem }
      return { status: 'matched', type, panelId: chosen, source: 'choice' }
    }
    const ofType = inputs.panels.filter((panel) => panel.type === type)
    const candidates = ofType.filter(usable)
    const inSelection = candidates.filter((panel) => selected.has(panel.panelId))
    if (inSelection.length === 1) return { status: 'matched', type, panelId: inSelection[0].panelId, source: 'selection' }
    if (candidates.length === 1) return { status: 'matched', type, panelId: candidates[0].panelId, source: 'sole-candidate' }
    if (candidates.length > 1) return { status: 'ambiguous', type, candidates: candidates.map((panel) => panel.panelId) }
    return { status: 'empty', type, unusable: ofType.map((panel) => panel.panelId) }
  })

  const assignment: Partial<Record<ArrangementPanelType, string>> = {}
  for (const match of slots) if (match.status === 'matched') assignment[match.type] = match.panelId
  return {
    slots,
    assignment,
    requiresChoice: slots.some((match) => match.status === 'ambiguous' || match.status === 'invalid-choice'),
    hasParticipants: slots.some((match) => match.status !== 'empty'),
  }
}

/** The supported slot types, in their usual order (for labels). */
export const LAYOUT_SLOT_ORDER: readonly ArrangementPanelType[] = ARRANGEMENT_PANEL_TYPES

/**
 * A choice in progress (Stage 2D): the chooser is open, and the board may
 * change underneath it. What the person saw when it opened is kept, so
 * completing the choice never quietly applies something else:
 *   - panels matched without asking are kept as they were identified, like
 *     choices: a second candidate appearing later does not make a settled
 *     slot ambiguous, and a matched panel that is gone is never replaced
 *     silently;
 *   - if anything identified is gone or can no longer take part, or a slot
 *     that was empty now has a panel, the proposal is refreshed from the
 *     board as it is and returned as changed, with what changed, for the
 *     person to check and apply again.
 * Held only while the chooser is open; never stored.
 */
export interface PendingLayoutChoice {
  boardId: string | null
  /** Identified without asking (selection or sole candidate), by slot type. */
  resolved: Readonly<Partial<Record<ArrangementPanelType, string>>>
  /** What the person has chosen so far. */
  chosen: Readonly<Partial<Record<ArrangementPanelType, string>>>
  /** The slots the person is asked about, in the definition's order. */
  asking: readonly ArrangementPanelType[]
}

export type PendingLayoutChange =
  /** An identified panel is gone or can no longer take part, and nothing takes its place. */
  | { type: ArrangementPanelType; kind: 'gone'; previous: string; wasChosen: boolean }
  /** An identified panel is gone; the only usable panel of the type now would be used instead. */
  | { type: ArrangementPanelType; kind: 'replaced'; previous: string; panelId: string; wasChosen: boolean }
  /** An identified panel is gone and several could take its place: the person chooses. */
  | { type: ArrangementPanelType; kind: 'choose-again'; previous: string; wasChosen: boolean }
  /** A slot that was empty now has a panel. */
  | { type: ArrangementPanelType; kind: 'added'; panelId: string }

export type PendingLayoutOutcome =
  | { status: 'ready'; assignment: ArrangementAssignment }
  /** Not every asked slot has a usable choice yet. */
  | { status: 'incomplete' }
  | { status: 'other-board' }
  | { status: 'changed'; pending: PendingLayoutChoice; changes: readonly PendingLayoutChange[]; blocked: string | null }

/** The pending choice when the chooser opens. */
export function openPendingLayout(inputs: LayoutMatchingInputs, definition: ArrangementDefinition): PendingLayoutChoice {
  const match = matchLayout(inputs, definition)
  const resolved: Partial<Record<ArrangementPanelType, string>> = {}
  for (const slot of match.slots) if (slot.status === 'matched') resolved[slot.type] = slot.panelId
  return { boardId: inputs.boardId, resolved, chosen: {}, asking: match.slots.filter((slot) => slot.status === 'ambiguous').map((slot) => slot.type) }
}

/** The candidates the chooser offers for an asked slot, from the board as it is, with the other identified panels kept. */
export function pendingCandidates(inputs: LayoutMatchingInputs, definition: ArrangementDefinition, pending: PendingLayoutChoice, type: ArrangementPanelType): readonly string[] {
  const slot = matchLayout(inputs, definition, { boardId: pending.boardId, panels: pending.resolved }).slots.find((candidate) => candidate.type === type)
  if (!slot) return []
  if (slot.status === 'ambiguous') return slot.candidates
  if (slot.status === 'matched') return [slot.panelId]
  return []
}

/**
 * Completing a pending choice. Ready only when everything identified is
 * still usable and nothing new would be placed; otherwise the refreshed
 * proposal and what changed. Pure: reads a snapshot and returns.
 */
export function settlePendingLayout(inputs: LayoutMatchingInputs, definition: ArrangementDefinition, pending: PendingLayoutChoice): PendingLayoutOutcome {
  if (inputs.boardId !== pending.boardId) return { status: 'other-board' }
  if (pending.asking.some((type) => !pending.chosen[type])) return { status: 'incomplete' }
  const identified = { ...pending.resolved, ...pending.chosen }
  const match = matchLayout(inputs, definition, { boardId: pending.boardId, panels: identified })
  const invalid = new Set(match.slots.filter((slot) => slot.status === 'invalid-choice').map((slot) => slot.type))
  const added = match.slots.filter((slot): slot is Extract<SlotMatch, { status: 'matched' }> => slot.status === 'matched' && identified[slot.type] === undefined)
  if (invalid.size === 0 && added.length === 0) return { status: 'ready', assignment: match.assignment }

  // Refreshed from the board as it is: what is still identified stays; the rest is matched afresh.
  const keep = <T extends Partial<Record<ArrangementPanelType, string>>>(record: T) =>
    Object.fromEntries(Object.entries(record).filter(([type]) => !invalid.has(type as ArrangementPanelType))) as Partial<Record<ArrangementPanelType, string>>
  const resolved = keep(pending.resolved)
  const chosen = keep(pending.chosen)
  const refreshed = matchLayout(inputs, definition, { boardId: pending.boardId, panels: { ...resolved, ...chosen } })
  const changes: PendingLayoutChange[] = []
  const asking: ArrangementPanelType[] = []
  let blocked: string | null = null
  for (const slot of refreshed.slots) {
    const previous = identified[slot.type]
    const wasChosen = pending.chosen[slot.type] !== undefined
    if (slot.status === 'matched' && slot.source !== 'choice') {
      resolved[slot.type] = slot.panelId
      if (previous !== undefined) changes.push({ type: slot.type, kind: 'replaced', previous, panelId: slot.panelId, wasChosen })
      else changes.push({ type: slot.type, kind: 'added', panelId: slot.panelId })
    } else if (slot.status === 'ambiguous') {
      asking.push(slot.type)
      if (previous !== undefined) changes.push({ type: slot.type, kind: 'choose-again', previous, wasChosen })
    } else if (slot.status === 'empty' && previous !== undefined) {
      changes.push({ type: slot.type, kind: 'gone', previous, wasChosen })
      // The type is still on the board but cannot take part: applying would hide it.
      if (slot.unusable.length && !blocked) {
        const trial = planArrangement(inputs, { ...refreshed.assignment, [slot.type]: slot.unusable[0] }, definition)
        blocked = trial.status === 'refused' ? trial.reason : 'not-applicable'
      }
    }
    if (slot.status === 'matched' && slot.source === 'choice' && chosen[slot.type] !== undefined) asking.push(slot.type)
  }
  const order = definition.slots.map((slot) => slot.type)
  asking.sort((a, b) => order.indexOf(a) - order.indexOf(b))
  return { status: 'changed', pending: { boardId: pending.boardId, resolved, chosen, asking }, changes, blocked }
}
