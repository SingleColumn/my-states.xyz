import './test/setup'
import { describe, expect, it } from 'vitest'
import type { IndexKey, TLShapeId } from 'tldraw'
import { planArrangement, validateArrangementDefinition } from './arrangement'
import { aspectRatioDifference, getLayoutPreset, getLayoutPresets, getLayoutPresetsByFamily, LAYOUT_FAMILY_SLOT_TYPES, supportedRatios, validateLayoutCatalogue, validateLayoutPreset, type LayoutPresetDefinition } from './layoutCatalogue'
import { getPanelMinimumSize } from './panelLayout'
import type { CommandPanel } from './presentationCommands'

const catalogue = getLayoutPresets()

describe('the layout catalogue', () => {
  it('has exactly the eight approved entries and the draft Writing-led square, with stable unique ids', () => {
    expect(catalogue.map((entry) => `${entry.family}/${entry.variant}/${entry.aspectRatio}`).sort()).toEqual([
      'images-music/balanced/16:9', 'images-music/balanced/1:1',
      'images-writing-music/classic/16:9', 'images-writing-music/classic/1:1',
      'images-writing-music/writing-led/16:9', 'images-writing-music/writing-led/1:1',
      'images-writing/balanced/16:9', 'images-writing/balanced/1:1',
      'images-writing/writing-led/1:1',
    ])
    expect(catalogue.map((entry) => entry.id).sort()).toEqual([
      'images-music-balanced-1-1', 'images-music-balanced-16-9',
      'images-writing-balanced-1-1', 'images-writing-balanced-16-9',
      'images-writing-music-classic-1-1', 'images-writing-music-classic-16-9',
      'images-writing-music-writing-led-1-1', 'images-writing-music-writing-led-16-9',
      'images-writing-writing-led-1-1',
    ])
    expect(validateLayoutCatalogue(catalogue)).toEqual([])
  })

  it('the square layouts are drawn at most 900 units tall, so framed in an ordinary window the text in their panels stays close to its usual size', () => {
    // On-screen text size is the text's own size times the view's zoom, and the view
    // zooms out to fit the layout. In a 1440 x 900 window (usable height 830) a 900-tall
    // layout needs a zoom of about 0.92, where the default board is shown at about 0.96.
    for (const entry of catalogue.filter((candidate) => candidate.aspectRatio === '1:1')) {
      expect(entry.reference.h, entry.id).toBeLessThanOrEqual(900)
      expect(Math.min((1440 - 32) / entry.reference.w, 830 / entry.reference.h), entry.id).toBeGreaterThanOrEqual(0.9)
    }
  })

  it('every entry is a valid arrangement: inside its reference, no overlaps, every slot at least its panel minimum', () => {
    for (const entry of catalogue) {
      expect(validateArrangementDefinition(entry), entry.id).toBeNull()
      for (const slot of entry.slots) {
        const minimum = getPanelMinimumSize(slot.type, false)
        expect(slot.w >= minimum.w && slot.h >= minimum.h, `${entry.id} ${slot.type}`).toBe(true)
      }
    }
  })

  it('every entry has exactly its family\'s slot types, its reference is the composition\'s outer bounds, and the ratio is exact', () => {
    for (const entry of catalogue) {
      expect(entry.slots.map((slot) => slot.type).sort(), entry.id).toEqual([...LAYOUT_FAMILY_SLOT_TYPES[entry.family]].sort())
      expect(Math.min(...entry.slots.map((s) => s.x)), entry.id).toBe(0)
      expect(Math.min(...entry.slots.map((s) => s.y)), entry.id).toBe(0)
      expect(Math.max(...entry.slots.map((s) => s.x + s.w)), entry.id).toBe(entry.reference.w)
      expect(Math.max(...entry.slots.map((s) => s.y + s.h)), entry.id).toBe(entry.reference.h)
      if (entry.aspectRatio === '16:9') expect(entry.reference.w * 9, entry.id).toBe(entry.reference.h * 16)
      else expect(entry.reference.w, entry.id).toBe(entry.reference.h)
    }
  })

  it('each 1:1 variant is authored on its own, not a rescaled 16:9 one', () => {
    for (const square of catalogue.filter((entry) => entry.aspectRatio === '1:1')) {
      const wide = catalogue.find((entry) => entry.family === square.family && entry.variant === square.variant && entry.aspectRatio === '16:9')
      // A variant drawn only for squares has no widescreen twin to be a rescale of.
      if (!wide) { expect(supportedRatios(square.family, square.variant), square.id).toEqual(['1:1']); continue }
      const proportions = (entry: LayoutPresetDefinition) => entry.slots.map((slot) => [slot.type, slot.w / entry.reference.w, slot.h / entry.reference.h])
      // No slot keeps both of its relative proportions: not a uniform or per-axis rescale.
      const same = proportions(square).filter(([type, w, h]) => proportions(wide).some(([t, w2, h2]) => t === type && Math.abs((w as number) - (w2 as number)) < 1e-9 && Math.abs((h as number) - (h2 as number)) < 1e-9))
      expect(same, square.id).toEqual([])
    }
  })

  it('Writing-led gives Writing more of the composition than Classic, in both ratios', () => {
    for (const ratio of ['16:9', '1:1'] as const) {
      const share = (variant: string) => {
        const entry = catalogue.find((e) => e.family === 'images-writing-music' && e.variant === variant && e.aspectRatio === ratio)!
        const writing = entry.slots.find((s) => s.type === 'notes')!
        return (writing.w * writing.h) / (entry.reference.w * entry.reference.h)
      }
      expect(share('writing-led'), ratio).toBeGreaterThan(share('classic') + 0.1)
    }
  })

  it('is read-only data, found by id and by family', () => {
    expect(Object.isFrozen(catalogue)).toBe(true)
    for (const entry of catalogue) {
      expect(Object.isFrozen(entry) && Object.isFrozen(entry.reference) && Object.isFrozen(entry.slots) && entry.slots.every(Object.isFrozen), entry.id).toBe(true)
      // Approved by the owner on 2026-12-10 (R2A), the first eight as drawn; Writing-led square awaits review.
      expect(entry.status).toBe(entry.id === 'images-writing-writing-led-1-1' ? 'draft' : 'approved')
    }
    expect(getLayoutPreset('images-writing-balanced-1-1')?.family).toBe('images-writing')
    expect(getLayoutPreset('nope')).toBeUndefined()
    expect(getLayoutPresetsByFamily('images-writing-music').map((e) => e.id).sort()).toEqual(['images-writing-music-classic-1-1', 'images-writing-music-classic-16-9', 'images-writing-music-writing-led-1-1', 'images-writing-music-writing-led-16-9'])
  })

  it('Images + Writing Writing-led is square only, about 35:65, with Writing the wider panel', () => {
    const entry = getLayoutPreset('images-writing-writing-led-1-1')!
    expect(entry).toMatchObject({ family: 'images-writing', variant: 'writing-led', aspectRatio: '1:1', status: 'draft', reference: { w: 900, h: 900 } })
    expect(entry.slots).toEqual([
      { type: 'slideshow', x: 0, y: 0, w: 320, h: 900 },
      { type: 'notes', x: 335, y: 0, w: 565, h: 900 },
    ])
    // 320 is the Images panel's minimum width; the proposed 310 is not a valid panel.
    expect(getPanelMinimumSize('slideshow', false).w).toBe(320)
    expect(validateArrangementDefinition({ ...entry, slots: [{ ...entry.slots[0], w: 310 }, entry.slots[1]] })).not.toBeNull()
    expect(supportedRatios('images-writing', 'writing-led')).toEqual(['1:1'])
    expect(supportedRatios('images-writing', 'balanced')).toEqual(['16:9', '1:1'])
    // Asking for the widescreen twin is not a hole the validator skips: it is refused.
    expect(validateLayoutCatalogue([...catalogue, { ...entry, id: 'images-writing-writing-led-16-9', aspectRatio: '16:9', reference: { w: 1600, h: 900 } }]).some((p) => p.problem === 'unsupported-ratio')).toBe(true)
    // ...and the square one is required: dropping it is reported, not tolerated.
    expect(validateLayoutCatalogue(catalogue.filter((e) => e.id !== entry.id))).toEqual([{ id: 'images-writing-writing-led-1:1', problem: 'missing-entry' }])
  })

  it('catalogue validation reports what is wrong, and never repairs it', () => {
    const base = getLayoutPreset('images-writing-balanced-16-9')!
    const variant = (patch: Partial<LayoutPresetDefinition>) => validateLayoutPreset({ ...base, ...patch } as LayoutPresetDefinition)
    expect(variant({ variant: 'classic' } as never)).toBe('variant')
    expect(variant({ family: 'images-music' } as never)).toBe('slot-types')
    expect(variant({ aspectRatio: '4:3' } as never)).toBe('aspect-ratio')
    expect(variant({ reference: { w: 1700, h: 900 } })).toBe('reference-not-bounds')
    expect(variant({ reference: { w: 1600, h: 900 }, slots: [base.slots[0], { ...base.slots[1], w: 700 }] })).toBe('reference-not-bounds')
    expect(variant({ reference: { w: 1600, h: 1000 }, slots: [{ ...base.slots[0], h: 1000 }, { ...base.slots[1], h: 1000 }] })).toBe('aspect-ratio-mismatch')
    expect(variant({ slots: [{ ...base.slots[0], w: 200 }, base.slots[1]] })).toBe('arrangement:slot-below-minimum')
    expect(validateLayoutCatalogue([...catalogue, base])).toEqual(expect.arrayContaining([{ id: base.id, problem: 'duplicate-id' }, { id: base.id, problem: 'duplicate-combination' }]))
    expect(validateLayoutCatalogue(catalogue.slice(1))).toEqual([{ id: 'images-writing-music-classic-16:9', problem: 'missing-entry' }])
    expect(aspectRatioDifference({ w: 1600, h: 900 }, '16:9')).toBe(0)
    expect(aspectRatioDifference({ w: 1700, h: 900 }, '16:9')).toBeCloseTo(1700 / 1600 - 1, 9)
  })

  it('every entry can be planned with its full assignment, or with slots left empty, without changing the definition', () => {
    const panel = (panelId: string, type: CommandPanel['type'], x: number): CommandPanel => ({ panelId, type, focusView: false, x, y: -300, w: 460, h: 720, rotation: 0, visible: true, locked: false, ancestorLocked: false, shapeId: `shape:${panelId}` as TLShapeId, onPage: true, frontIndex: undefined as IndexKey | undefined })
    const panels = [panel('i', 'slideshow', -720), panel('n', 'notes', -220), panel('m', 'spotify', 280)]
    const ids: Record<string, string> = { slideshow: 'i', notes: 'n', spotify: 'm' }
    for (const entry of catalogue) {
      const before = JSON.stringify(entry)
      const full = Object.fromEntries(entry.slots.map((slot) => [slot.type, ids[slot.type]]))
      const result = planArrangement({ facts: { status: 'valid', state: {} }, panels }, full, entry)
      expect(result.status, entry.id).toBe('ready')
      if (result.status === 'ready') for (const slot of entry.slots) expect(result.plan.changes.find((c) => c.panelId === ids[slot.type]), entry.id).toMatchObject({ w: slot.w, h: slot.h })
      // One slot left empty: still ready, the definition untouched.
      const partial = { [entry.slots[0].type]: ids[entry.slots[0].type] }
      expect(planArrangement({ facts: { status: 'valid', state: {} }, panels }, partial, entry).status, entry.id).toBe('ready')
      expect(JSON.stringify(entry)).toBe(before)
    }
  })

  it('catalogue construction reads no window, zoom or screen', async () => {
    const source = (await import('node:fs')).readFileSync('src/layoutCatalogue.ts', 'utf8')
    expect(source).not.toMatch(/window\.|innerWidth|devicePixelRatio|getCamera|getViewport/)
  })
})
