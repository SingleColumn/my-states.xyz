import { ARRANGEMENT_PANEL_TYPES, validateArrangementDefinition, type ArrangementPanelType, type ArrangementSlot } from './arrangement'
import { aspectRatioDifference, familyOfSlotTypes, LAYOUT_FAMILY_VARIANTS, type LayoutAspectRatio, type LayoutFamily, type LayoutVariant } from './layoutCatalogue'
import type { CommandPanel } from './presentationCommands'
import type { PresentationRestorationState } from './presentationRestoration'

/**
 * Layout authoring (Stage 2B): the arrangement definition a set of panels on
 * the canvas composes, read from their records. Pure: it reads its arguments
 * only and returns geometry and catalogue metadata -- no panel, board, note or
 * music identity, no content, camera or classification.
 *
 * Translation is taken out (the outer bounds start at 0, 0); nothing is
 * scaled or rounded. Used by the development layout authoring tool.
 */

export type ExtractionRejectionReason =
  /** Nothing selected. */
  | 'no-panels'
  /** A selected panel of a type no layout has (Video, say). */
  | 'unsupported-type'
  /** Two selected panels of one type: which one is meant is not guessed. */
  | 'duplicate-type'
  /** The selected types are not one of the layout families. */
  | 'unsupported-combination'
  /** The selected types are not the ones the chosen family has. */
  | 'family-mismatch'
  /** A variant the chosen family does not have. */
  | 'variant-mismatch'
  /** A grouped panel: its coordinates are its group's. */
  | 'nested'
  /** A rotated panel. */
  | 'rotated'
  /** A hidden panel. */
  | 'hidden'
  /** A panel in full screen, focus view or with its Music search put away: its rectangle is not its ordinary one. */
  | 'temporary-presentation'

export interface ExtractionOptions {
  /** The family the author means; when given, the selection must be exactly its types. */
  family?: LayoutFamily
  variant?: LayoutVariant
  aspectRatio?: LayoutAspectRatio
}

export type ExtractionResult =
  | {
      status: 'extracted'
      family: LayoutFamily
      variant: LayoutVariant | null
      aspectRatio: LayoutAspectRatio | null
      reference: { w: number; h: number }
      slots: ArrangementSlot[]
      /** Width over height of the reference. */
      measuredRatio: number
      /** Relative difference from the intended ratio (0 when exact), or null when no ratio was chosen. */
      ratioDifference: number | null
      /** Null when the geometry is a valid arrangement definition; otherwise the rule it breaks. */
      validation: string | null
      warnings: string[]
      /** Valid, with family, variant and ratio chosen, and the ratio exact: ready to go into the catalogue. */
      catalogueReady: boolean
    }
  | { status: 'rejected'; reason: ExtractionRejectionReason; panelIds?: string[] }

const isTemporary = (state: PresentationRestorationState, panel: CommandPanel) =>
  panel.focusView || state.fullScreen?.panelId === panel.panelId || !!state.focus?.[panel.panelId] || !!state.searchCollapse?.[panel.panelId]

/**
 * The definition `selected` composes. Each selected panel must be visible,
 * upright, on the page and in its ordinary presentation; one panel per type;
 * the types must be one of the families. Overlaps, sizes below a panel's
 * minimum and a ratio other than the intended one still extract, reported, so
 * a draft can be looked at and refined.
 */
export function extractArrangement(selected: readonly CommandPanel[], facts: PresentationRestorationState, options: ExtractionOptions = {}): ExtractionResult {
  if (selected.length === 0) return { status: 'rejected', reason: 'no-panels' }
  const unsupported = selected.filter((panel) => !(ARRANGEMENT_PANEL_TYPES as readonly string[]).includes(panel.type))
  if (unsupported.length) return { status: 'rejected', reason: 'unsupported-type', panelIds: unsupported.map((panel) => panel.panelId) }
  const byType = new Map<string, CommandPanel[]>()
  for (const panel of selected) byType.set(panel.type, [...(byType.get(panel.type) ?? []), panel])
  for (const panels of byType.values()) if (panels.length > 1) return { status: 'rejected', reason: 'duplicate-type', panelIds: panels.map((panel) => panel.panelId) }
  const family = familyOfSlotTypes([...byType.keys()])
  if (options.family && family !== options.family) return { status: 'rejected', reason: 'family-mismatch' }
  if (!family) return { status: 'rejected', reason: 'unsupported-combination' }
  if (options.variant && !LAYOUT_FAMILY_VARIANTS[family].includes(options.variant)) return { status: 'rejected', reason: 'variant-mismatch' }
  for (const panel of selected) {
    if (!panel.onPage) return { status: 'rejected', reason: 'nested', panelIds: [panel.panelId] }
    if (panel.rotation !== 0) return { status: 'rejected', reason: 'rotated', panelIds: [panel.panelId] }
    if (!panel.visible) return { status: 'rejected', reason: 'hidden', panelIds: [panel.panelId] }
    if (isTemporary(facts, panel)) return { status: 'rejected', reason: 'temporary-presentation', panelIds: [panel.panelId] }
  }

  const minX = Math.min(...selected.map((panel) => panel.x))
  const minY = Math.min(...selected.map((panel) => panel.y))
  const maxX = Math.max(...selected.map((panel) => panel.x + panel.w))
  const maxY = Math.max(...selected.map((panel) => panel.y + panel.h))
  const reference = { w: maxX - minX, h: maxY - minY }
  // In the arrangement types' order, whatever order the panels were selected in.
  const slots: ArrangementSlot[] = ARRANGEMENT_PANEL_TYPES.filter((type) => byType.has(type)).map((type) => {
    const panel = byType.get(type)![0]
    return { type: type as ArrangementPanelType, x: panel.x - minX, y: panel.y - minY, w: panel.w, h: panel.h }
  })

  const validationProblem = validateArrangementDefinition({ id: 'extracted', reference, slots })
  const validation = validationProblem ? validationProblem.detail : null
  const measuredRatio = reference.w / reference.h
  const ratioDifference = options.aspectRatio ? aspectRatioDifference(reference, options.aspectRatio) : null
  const warnings: string[] = []
  if (validation) warnings.push(`Not a valid layout yet: ${validation}.`)
  if (!options.variant) warnings.push('Choose the variant this layout is for.')
  if (!options.aspectRatio) warnings.push('Choose the aspect ratio this layout is for.')
  else if (ratioDifference !== 0) warnings.push(`The composition is ${(Math.abs(ratioDifference!) * 100).toFixed(2)}% ${ratioDifference! > 0 ? 'wider' : 'taller'} than ${options.aspectRatio}.`)
  return {
    status: 'extracted',
    family,
    variant: options.variant ?? null,
    aspectRatio: options.aspectRatio ?? null,
    reference,
    slots,
    measuredRatio,
    ratioDifference,
    validation,
    warnings,
    catalogueReady: !validation && !!options.variant && ratioDifference === 0,
  }
}

/**
 * The catalogue entry an extraction stands for, as JSON for the catalogue
 * file: geometry and catalogue metadata only, marked draft.
 */
export function extractedDefinitionJson(result: Extract<ExtractionResult, { status: 'extracted' }>): string {
  const variant = result.variant ?? 'unspecified'
  const ratio = result.aspectRatio ?? 'unspecified'
  return JSON.stringify({
    id: `${result.family}-${variant}-${ratio.replace(':', '-')}`,
    family: result.family,
    variant,
    aspectRatio: ratio,
    status: 'draft',
    reference: result.reference,
    slots: result.slots,
  }, null, 2)
}
