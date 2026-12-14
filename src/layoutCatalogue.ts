import { validateArrangementDefinition, type ArrangementDefinition, type ArrangementPanelType } from './arrangement'

/**
 * The Canvas layout preset catalogue (Stage 2B): static arrangement
 * definitions, consumed as they are by the arrangement operation (App.tsx
 * applyArrangement; arrangement.ts). Each entry is an `ArrangementDefinition`
 * -- the only geometry -- plus the metadata a picker needs to name it.
 *
 * Nothing here is board state. A definition id identifies a catalogue entry
 * and is never stored with a board, shared or enforced; once a layout is
 * applied the panel records are what the board keeps.
 *
 * Geometry is in canvas units. The reference rectangle is the outer bounds of
 * the complete composition (every slot present), authored independently for
 * each aspect ratio; it is not a frame on the board.
 *
 * STATUS: every entry is a DRAFT awaiting the owner's visual approval
 * (docs/stage-2B-preset-catalogue-and-geometry-authoring-report.md, section D).
 * Revised geometry comes from the development layout authoring tool
 * (Settings > Developer > Layout authoring) as JSON and replaces an entry here.
 */

export type LayoutFamily = 'images-writing-music' | 'images-writing' | 'images-music'
export type LayoutAspectRatio = '16:9' | '1:1'
export type LayoutStatus = 'draft' | 'approved'

/** Which variants each family has. */
export type LayoutFamilyVariant =
  | { readonly family: 'images-writing-music'; readonly variant: 'classic' | 'writing-led' }
  | { readonly family: 'images-writing'; readonly variant: 'balanced' | 'writing-led' }
  | { readonly family: 'images-music'; readonly variant: 'balanced' }
export type LayoutVariant = LayoutFamilyVariant['variant']

export type LayoutPresetDefinition = ArrangementDefinition & LayoutFamilyVariant & {
  readonly aspectRatio: LayoutAspectRatio
  /** 'draft' until the owner approves the geometry visually. */
  readonly status: LayoutStatus
}

/** The slot types each family has, exactly once each. */
export const LAYOUT_FAMILY_SLOT_TYPES: Readonly<Record<LayoutFamily, readonly ArrangementPanelType[]>> = Object.freeze({
  'images-writing-music': Object.freeze(['slideshow', 'notes', 'spotify'] as const),
  'images-writing': Object.freeze(['slideshow', 'notes'] as const),
  'images-music': Object.freeze(['slideshow', 'spotify'] as const),
})
export const LAYOUT_FAMILY_VARIANTS: Readonly<Record<LayoutFamily, readonly LayoutVariant[]>> = Object.freeze({
  'images-writing-music': Object.freeze(['classic', 'writing-led'] as const),
  'images-writing': Object.freeze(['balanced', 'writing-led'] as const),
  'images-music': Object.freeze(['balanced'] as const),
})
export const LAYOUT_ASPECT_RATIOS: Readonly<Record<LayoutAspectRatio, { readonly w: number; readonly h: number }>> = Object.freeze({
  '16:9': Object.freeze({ w: 16, h: 9 }),
  '1:1': Object.freeze({ w: 1, h: 1 }),
})

/**
 * The aspect ratios a variant is drawn for, where that is not all of them.
 * Every combination of family, variant and ratio is expected in the catalogue
 * unless it is listed here, so a variant meant for one ratio is a decision
 * written down, not a hole the check has been loosened to ignore.
 * Images + Writing Writing-led is square only: a tall, narrow Images panel is
 * for a picture made to be shared, and nobody asked for it widescreen.
 */
export const LAYOUT_VARIANT_RATIOS: Readonly<Partial<Record<`${LayoutFamily}/${LayoutVariant}`, readonly LayoutAspectRatio[]>>> = Object.freeze({
  'images-writing/writing-led': Object.freeze(['1:1'] as const),
})

/** The ratios a family's variant is expected in. */
export function supportedRatios(family: LayoutFamily, variant: LayoutVariant): readonly LayoutAspectRatio[] {
  return LAYOUT_VARIANT_RATIOS[`${family}/${variant}`] ?? (Object.keys(LAYOUT_ASPECT_RATIOS) as LayoutAspectRatio[])
}

/** The family a set of slot types is, if any (order does not matter). */
export function familyOfSlotTypes(types: readonly string[]): LayoutFamily | null {
  const key = [...types].sort().join(',')
  for (const [family, required] of Object.entries(LAYOUT_FAMILY_SLOT_TYPES)) if ([...required].sort().join(',') === key) return family as LayoutFamily
  return null
}

/**
 * How far a reference rectangle is from a declared ratio: 0 when exact (to
 * floating-point precision). Signed: positive when wider than the ratio.
 */
export function aspectRatioDifference(reference: { w: number; h: number }, ratio: LayoutAspectRatio): number {
  const target = LAYOUT_ASPECT_RATIOS[ratio]
  const difference = (reference.w / reference.h) / (target.w / target.h) - 1
  return Math.abs(difference) < 1e-9 ? 0 : difference
}

const definition = (entry: LayoutPresetDefinition): LayoutPresetDefinition =>
  Object.freeze({ ...entry, reference: Object.freeze({ ...entry.reference }), slots: Object.freeze(entry.slots.map((slot) => Object.freeze({ ...slot }))) })

// Approved by the owner on 2026-12-10 (R2A), the first eight as drawn. A 20-unit gap between panels in the 16:9 layouts and 15 in the 1:1
// ones, which are drawn at 75% of their first size so that a square layout
// framed in an ordinary window needs about the zoom the default board does,
// and the text in its panels reads at close to its usual size (Stage 2D). Rationale and screenshots:
// the Stage 2B report, section D.
const CATALOGUE: readonly LayoutPresetDefinition[] = Object.freeze([
  definition({
    id: 'images-writing-music-classic-16-9', family: 'images-writing-music', variant: 'classic', aspectRatio: '16:9', status: 'approved',
    reference: { w: 1600, h: 900 },
    slots: [
      { type: 'slideshow', x: 0, y: 0, w: 760, h: 900 },
      { type: 'notes', x: 780, y: 0, w: 820, h: 540 },
      { type: 'spotify', x: 780, y: 560, w: 820, h: 340 },
    ],
  }),
  definition({
    id: 'images-writing-music-classic-1-1', family: 'images-writing-music', variant: 'classic', aspectRatio: '1:1', status: 'approved',
    reference: { w: 900, h: 900 },
    slots: [
      { type: 'slideshow', x: 0, y: 0, w: 900, h: 435 },
      { type: 'notes', x: 0, y: 450, w: 399, h: 450 },
      { type: 'spotify', x: 414, y: 450, w: 486, h: 450 },
    ],
  }),
  definition({
    id: 'images-writing-music-writing-led-16-9', family: 'images-writing-music', variant: 'writing-led', aspectRatio: '16:9', status: 'approved',
    reference: { w: 1760, h: 990 },
    slots: [
      { type: 'notes', x: 0, y: 0, w: 1020, h: 990 },
      { type: 'slideshow', x: 1040, y: 0, w: 720, h: 590 },
      { type: 'spotify', x: 1040, y: 610, w: 720, h: 380 },
    ],
  }),
  definition({
    id: 'images-writing-music-writing-led-1-1', family: 'images-writing-music', variant: 'writing-led', aspectRatio: '1:1', status: 'approved',
    reference: { w: 900, h: 900 },
    slots: [
      { type: 'notes', x: 0, y: 0, w: 399, h: 900 },
      { type: 'spotify', x: 414, y: 0, w: 486, h: 450 },
      { type: 'slideshow', x: 414, y: 465, w: 486, h: 435 },
    ],
  }),
  definition({
    id: 'images-writing-balanced-16-9', family: 'images-writing', variant: 'balanced', aspectRatio: '16:9', status: 'approved',
    reference: { w: 1600, h: 900 },
    slots: [
      { type: 'slideshow', x: 0, y: 0, w: 820, h: 900 },
      { type: 'notes', x: 840, y: 0, w: 760, h: 900 },
    ],
  }),
  definition({
    id: 'images-writing-balanced-1-1', family: 'images-writing', variant: 'balanced', aspectRatio: '1:1', status: 'approved',
    reference: { w: 825, h: 825 },
    slots: [
      { type: 'slideshow', x: 0, y: 0, w: 825, h: 465 },
      { type: 'notes', x: 0, y: 480, w: 825, h: 345 },
    ],
  }),
  // Writing about 65% of the width, for a passage too long for the balanced
  // arrangement. Images is 320 wide, the least the panel can be (its minimum),
  // so 320 : 565 is as close to 35 : 65 as is valid; the first proposal, 310,
  // is below the minimum. Left a draft until the owner has seen it.
  definition({
    id: 'images-writing-writing-led-1-1', family: 'images-writing', variant: 'writing-led', aspectRatio: '1:1', status: 'draft',
    reference: { w: 900, h: 900 },
    slots: [
      { type: 'slideshow', x: 0, y: 0, w: 320, h: 900 },
      { type: 'notes', x: 335, y: 0, w: 565, h: 900 },
    ],
  }),
  definition({
    id: 'images-music-balanced-16-9', family: 'images-music', variant: 'balanced', aspectRatio: '16:9', status: 'approved',
    reference: { w: 1600, h: 900 },
    slots: [
      { type: 'slideshow', x: 0, y: 0, w: 760, h: 900 },
      { type: 'spotify', x: 780, y: 270, w: 820, h: 360 },
    ],
  }),
  definition({
    id: 'images-music-balanced-1-1', family: 'images-music', variant: 'balanced', aspectRatio: '1:1', status: 'approved',
    reference: { w: 750, h: 750 },
    slots: [
      { type: 'slideshow', x: 0, y: 0, w: 750, h: 390 },
      { type: 'spotify', x: 0, y: 405, w: 750, h: 345 },
    ],
  }),
])

export function getLayoutPresets(): readonly LayoutPresetDefinition[] {
  return CATALOGUE
}

export function getLayoutPreset(id: string): LayoutPresetDefinition | undefined {
  return CATALOGUE.find((entry) => entry.id === id)
}

export function getLayoutPresetsByFamily(family: LayoutFamily): readonly LayoutPresetDefinition[] {
  return CATALOGUE.filter((entry) => entry.family === family)
}

/**
 * The layouts a person can choose (Stage 2C). Approved entries always;
 * drafts only where `includeDrafts` -- development builds, so the owner can
 * try them through the real picker. A production build passes false and
 * never offers a draft. Availability, not access control: the arrangement
 * operation itself does not look at status.
 */
export function getAvailableLayoutPresets(options: { includeDrafts: boolean }, catalogue: readonly LayoutPresetDefinition[] = CATALOGUE): readonly LayoutPresetDefinition[] {
  return catalogue.filter((entry) => entry.status === 'approved' || (options.includeDrafts && entry.status === 'draft'))
}

export type LayoutCatalogueProblem = { id: string; problem: string }

/**
 * Checks one catalogue entry: the arrangement rules (validateArrangementDefinition:
 * finite, positive, inside the reference, not overlapping, panel minimums),
 * then the catalogue's own: a known family and variant, exactly the family's
 * slot types, and a reference that is the composition's outer bounds and has
 * the declared ratio exactly.
 */
export function validateLayoutPreset(entry: LayoutPresetDefinition): string | null {
  const arrangement = validateArrangementDefinition(entry)
  if (arrangement) return `arrangement:${arrangement.detail}`
  const variants = LAYOUT_FAMILY_VARIANTS[entry.family as LayoutFamily]
  if (!variants) return 'family'
  if (!variants.includes(entry.variant)) return 'variant'
  if (!LAYOUT_ASPECT_RATIOS[entry.aspectRatio as LayoutAspectRatio]) return 'aspect-ratio'
  if (entry.status !== 'draft' && entry.status !== 'approved') return 'status'
  const required = [...LAYOUT_FAMILY_SLOT_TYPES[entry.family]].sort().join(',')
  if (entry.slots.map((slot) => slot.type).sort().join(',') !== required) return 'slot-types'
  const maxX = Math.max(...entry.slots.map((slot) => slot.x + slot.w))
  const maxY = Math.max(...entry.slots.map((slot) => slot.y + slot.h))
  const minX = Math.min(...entry.slots.map((slot) => slot.x))
  const minY = Math.min(...entry.slots.map((slot) => slot.y))
  if (minX !== 0 || minY !== 0 || maxX !== entry.reference.w || maxY !== entry.reference.h) return 'reference-not-bounds'
  if (aspectRatioDifference(entry.reference, entry.aspectRatio) !== 0) return 'aspect-ratio-mismatch'
  return null
}

/** The whole catalogue: each entry valid, ids unique, and exactly one entry per family, variant and supported ratio, and none for an unsupported one. */
export function validateLayoutCatalogue(entries: readonly LayoutPresetDefinition[]): LayoutCatalogueProblem[] {
  const problems: LayoutCatalogueProblem[] = []
  const ids = new Set<string>()
  const combinations = new Set<string>()
  for (const entry of entries) {
    const problem = validateLayoutPreset(entry)
    if (problem) problems.push({ id: entry.id, problem })
    if (ids.has(entry.id)) problems.push({ id: entry.id, problem: 'duplicate-id' })
    ids.add(entry.id)
    const combination = `${entry.family}/${entry.variant}/${entry.aspectRatio}`
    if (combinations.has(combination)) problems.push({ id: entry.id, problem: 'duplicate-combination' })
    combinations.add(combination)
    if (!supportedRatios(entry.family, entry.variant).includes(entry.aspectRatio)) problems.push({ id: entry.id, problem: 'unsupported-ratio' })
  }
  for (const [family, variants] of Object.entries(LAYOUT_FAMILY_VARIANTS)) {
    for (const variant of variants) {
      for (const ratio of supportedRatios(family as LayoutFamily, variant)) {
        if (!combinations.has(`${family}/${variant}/${ratio}`)) problems.push({ id: `${family}-${variant}-${ratio}`, problem: 'missing-entry' })
      }
    }
  }
  return problems
}
