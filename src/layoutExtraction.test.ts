import './test/setup'
import { describe, expect, it } from 'vitest'
import type { IndexKey, TLShapeId } from 'tldraw'
import { extractArrangement, extractedDefinitionJson } from './layoutExtraction'
import type { CommandPanel } from './presentationCommands'

const panel = (panelId: string, type: CommandPanel['type'], rect: { x: number; y: number; w: number; h: number }, extra: Partial<CommandPanel> = {}): CommandPanel => ({
  panelId, type, focusView: false, ...rect, rotation: 0, visible: true, locked: false, ancestorLocked: false,
  shapeId: `shape:${panelId}` as TLShapeId, onPage: true, frontIndex: undefined as IndexKey | undefined, ...extra,
})
// The specification's fixture (§27): the Stage 2A arrangement on the canvas.
const images = panel('images-1', 'slideshow', { x: -890, y: -390, w: 700, h: 900 })
const writing = panel('notes-1', 'notes', { x: -170, y: -390, w: 880, h: 580 })
const music = panel('music-1', 'spotify', { x: -170, y: 210, w: 880, h: 300 })

describe('extracting a layout from the canvas', () => {
  it('the fixture: outer bounds from 0, 0, every rectangle exact', () => {
    const result = extractArrangement([images, writing, music], {}, { variant: 'classic', aspectRatio: '16:9' })
    expect(result).toEqual({
      status: 'extracted', family: 'images-writing-music', variant: 'classic', aspectRatio: '16:9',
      reference: { w: 1600, h: 900 },
      slots: [
        { type: 'slideshow', x: 0, y: 0, w: 700, h: 900 },
        { type: 'notes', x: 720, y: 0, w: 880, h: 580 },
        { type: 'spotify', x: 720, y: 600, w: 880, h: 300 },
      ],
      measuredRatio: 1600 / 900, ratioDifference: 0, validation: null, warnings: [], catalogueReady: true,
    })
  })

  it('does not depend on where the panels are, or the order they were selected in; fractional values are kept', () => {
    const moved = [images, writing, music].map((p) => ({ ...p, x: p.x + 12345.5, y: p.y - 777.25 }))
    const a = extractArrangement([images, writing, music], {}, { variant: 'classic', aspectRatio: '16:9' })
    expect(extractArrangement([moved[2], moved[0], moved[1]], {}, { variant: 'classic', aspectRatio: '16:9' })).toEqual(a)
    const fractional = extractArrangement([panel('i', 'slideshow', { x: -0.5, y: 0.25, w: 400.75, h: 600.5 }), panel('n', 'notes', { x: 420.5, y: 0.25, w: 400, h: 600.5 })], {})
    expect(fractional).toMatchObject({ family: 'images-writing', reference: { w: 821, h: 600.5 }, slots: [{ x: 0, y: 0, w: 400.75 }, { x: 421, y: 0, w: 400 }] })
  })

  it('two-panel families, from their types', () => {
    expect(extractArrangement([writing, images], {})).toMatchObject({ status: 'extracted', family: 'images-writing', variant: null, aspectRatio: null, catalogueReady: false })
    expect(extractArrangement([music, images], {})).toMatchObject({ status: 'extracted', family: 'images-music' })
  })

  it('refuses selections that do not say one layout: duplicates, missing or unsupported types, a family that does not match', () => {
    expect(extractArrangement([], {})).toEqual({ status: 'rejected', reason: 'no-panels' })
    expect(extractArrangement([images, writing, panel('notes-2', 'notes', { x: 0, y: 0, w: 460, h: 720 })], {})).toEqual({ status: 'rejected', reason: 'duplicate-type', panelIds: ['notes-1', 'notes-2'] })
    expect(extractArrangement([images, panel('video-1', 'video', { x: 0, y: 0, w: 460, h: 720 })], {})).toEqual({ status: 'rejected', reason: 'unsupported-type', panelIds: ['video-1'] })
    expect(extractArrangement([writing, music], {})).toEqual({ status: 'rejected', reason: 'unsupported-combination' })
    expect(extractArrangement([images], {})).toEqual({ status: 'rejected', reason: 'unsupported-combination' })
    expect(extractArrangement([images, writing], {}, { family: 'images-writing-music' })).toEqual({ status: 'rejected', reason: 'family-mismatch' })
    expect(extractArrangement([images, writing], {}, { variant: 'classic' })).toEqual({ status: 'rejected', reason: 'variant-mismatch' })
  })

  it('refuses grouped, rotated, hidden panels and temporary presentations, without resolving them', () => {
    expect(extractArrangement([images, { ...writing, onPage: false }], {})).toMatchObject({ reason: 'nested', panelIds: ['notes-1'] })
    expect(extractArrangement([images, { ...writing, rotation: 0.2 }], {})).toMatchObject({ reason: 'rotated' })
    expect(extractArrangement([images, { ...writing, visible: false, locked: true }], {})).toMatchObject({ reason: 'hidden' })
    expect(extractArrangement([images, { ...writing, focusView: true }], {})).toMatchObject({ reason: 'temporary-presentation', panelIds: ['notes-1'] })
    expect(extractArrangement([images, writing], { fullScreen: { panelId: 'images-1', restore: { x: 0, y: 0, w: 460, h: 720, rotation: 0 } } })).toMatchObject({ reason: 'temporary-presentation', panelIds: ['images-1'] })
    expect(extractArrangement([images, music], { searchCollapse: { 'music-1': { restoreHeight: 720 } } })).toMatchObject({ reason: 'temporary-presentation', panelIds: ['music-1'] })
  })

  it('a draft that overlaps, is too small or has another ratio still extracts, reported and not ready for the catalogue', () => {
    const overlapping = extractArrangement([images, { ...writing, x: -400 }], {}, { variant: 'balanced', aspectRatio: '16:9' })
    expect(overlapping).toMatchObject({ status: 'extracted', validation: 'slots-overlap', catalogueReady: false })
    const small = extractArrangement([images, { ...writing, w: 200 }], {}, { variant: 'balanced', aspectRatio: '16:9' })
    expect(small).toMatchObject({ validation: 'slot-below-minimum', catalogueReady: false })
    const square = extractArrangement([images, writing, music], {}, { variant: 'classic', aspectRatio: '1:1' })
    expect(square).toMatchObject({ validation: null, catalogueReady: false })
    expect(square.status === 'extracted' && square.ratioDifference).toBeCloseTo(1600 / 900 - 1, 9)
    expect(square.status === 'extracted' && square.warnings).toEqual(['The composition is 77.78% wider than 1:1.'])
  })

  it('changes nothing it is given, and its JSON holds geometry and catalogue metadata only', () => {
    const inputs = Object.freeze([images, writing, music].map((p) => Object.freeze({ ...p })))
    const facts = Object.freeze({})
    const before = JSON.stringify(inputs)
    const result = extractArrangement(inputs, facts, { variant: 'classic', aspectRatio: '16:9' })
    expect(JSON.stringify(inputs)).toBe(before)
    if (result.status !== 'extracted') throw new Error('expected extraction')
    const json = JSON.parse(extractedDefinitionJson(result))
    expect(json).toEqual({ id: 'images-writing-music-classic-16-9', family: 'images-writing-music', variant: 'classic', aspectRatio: '16:9', status: 'draft', reference: { w: 1600, h: 900 }, slots: result.slots })
    expect(JSON.stringify(json)).not.toMatch(/images-1|notes-1|music-1|shape:/)
  })
})
