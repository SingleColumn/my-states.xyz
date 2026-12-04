import { ARRANGEMENT_PANEL_TYPES, participantProblem, type ArrangementAssignment, type ArrangementDefinition, type ArrangementPanelType } from './arrangement'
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
