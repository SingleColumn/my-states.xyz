import './test/setup'
import { describe, expect, it } from 'vitest'
import type { IndexKey, TLShapeId } from 'tldraw'
import { planArrangement, validateArrangementDefinition, type ArrangementDefinition } from './arrangement'
import type { CommandInputs, CommandPanel } from './presentationCommands'
import type { PresentationRestorationState } from './presentationRestoration'

// The arrangement planner is pure: these check the one change an arrangement
// would publish, and that a refused one plans nothing. Fixtures only; the
// layouts here are not the catalogue (Stage 2B).

const panel = (panelId: string, type: CommandPanel['type'], rect: { x: number; y: number; w: number; h: number }, extra: Partial<CommandPanel> = {}): CommandPanel => ({
  panelId, type, focusView: false, ...rect, rotation: 0, visible: true, locked: false, ancestorLocked: false,
  shapeId: `shape:${panelId}` as TLShapeId, onPage: true, frontIndex: undefined as IndexKey | undefined, ...extra,
})
const hidden = { visible: false, locked: true }
const inputs = (panels: CommandPanel[], state: PresentationRestorationState = {}): CommandInputs => ({ facts: { status: 'valid', state }, panels })

const three: ArrangementDefinition = {
  id: 'test-three-panel-layout',
  reference: { w: 1600, h: 900 },
  slots: [
    { type: 'slideshow', x: 0, y: 0, w: 700, h: 900 },
    { type: 'notes', x: 720, y: 0, w: 880, h: 580 },
    { type: 'spotify', x: 720, y: 600, w: 880, h: 300 },
  ],
}
const two: ArrangementDefinition = {
  id: 'test-two-panel-layout',
  reference: { w: 1000, h: 1000 },
  slots: [
    { type: 'slideshow', x: 0, y: 0, w: 1000, h: 480 },
    { type: 'notes', x: 0, y: 500, w: 1000, h: 500 },
  ],
}

// The mandatory anchor fixture (specification §31).
const images = panel('images-1', 'slideshow', { x: -800, y: -300, w: 460, h: 500 }, hidden)
const writing = panel('notes-1', 'notes', { x: -220, y: -300, w: 460, h: 720 })
const music = panel('music-1', 'spotify', { x: 280, y: -300, w: 480, h: 700 })
const all = { slideshow: 'images-1', notes: 'notes-1', spotify: 'music-1' } as const
const rects = (result: ReturnType<typeof planArrangement>) => result.status === 'ready'
  ? Object.fromEntries(result.plan.changes.filter((c) => c.w !== undefined).map((c) => [c.panelId, [c.x, c.y, c.w, c.h]]))
  : result

describe('anchoring', () => {
  it('the mandatory fixture: shown matched panels anchor, the same slots are centred on them, every slot moves by the same offset', () => {
    const result = planArrangement(inputs([images, writing, music]), all, three)
    // Source: Writing and Music (shown), x -220..760, y -300..420, centre (270, 60).
    // Target: their slots, x 720..1600, y 0..900, centre (1160, 450). Offset (-890, -390).
    expect(result).toMatchObject({ status: 'ready', anchor: { panelIds: ['notes-1', 'music-1'], dx: -890, dy: -390 } })
    expect(rects(result)).toEqual({ 'images-1': [-890, -390, 700, 900], 'notes-1': [-170, -390, 880, 580], 'music-1': [-170, 210, 880, 300] })
    expect(result.status === 'ready' && result.plan).toMatchObject({
      name: 'arrange panels', options: { mode: 'arrangement' }, meta: {},
      arrangement: { participants: ['images-1', 'notes-1', 'music-1'], establishesComposition: ['music-1'] },
      changes: [
        { panelId: 'images-1', rotation: 0, focusView: false, visible: true },
        { panelId: 'notes-1', rotation: 0, focusView: false, visible: true },
        { panelId: 'music-1', rotation: 0, focusView: false, visible: true },
      ],
    })
  })

  it('every matched panel shown: all of them anchor', () => {
    const result = planArrangement(inputs([{ ...images, visible: true, locked: false }, writing, music]), all, three)
    // Source x -800..760, y -300..420: centre (-20, 60). Target 0..1600, 0..900: (800, 450).
    expect(result).toMatchObject({ status: 'ready', anchor: { panelIds: ['images-1', 'notes-1', 'music-1'], dx: -820, dy: -390 } })
  })

  it('every matched panel hidden: all of them anchor', () => {
    const result = planArrangement(inputs([images, { ...writing, ...hidden }, { ...music, ...hidden }]), all, three)
    expect(result).toMatchObject({ status: 'ready', anchor: { panelIds: ['images-1', 'notes-1', 'music-1'], dx: -820, dy: -390 } })
  })

  it('a single participant: its slot, centred on its own rectangle', () => {
    const result = planArrangement(inputs([writing]), { notes: 'notes-1' }, three)
    // Source centre (10, 60); slot centre (1160, 290).
    expect(result).toMatchObject({ status: 'ready', anchor: { dx: -1150, dy: -230 } })
    expect(rects(result)).toEqual({ 'notes-1': [-430, -230, 880, 580] })
  })

  it('a missing slot stays empty: the others keep their slots exactly, no reflow, nothing created', () => {
    const result = planArrangement(inputs([{ ...images, visible: true, locked: false }, writing]), { slideshow: 'images-1', notes: 'notes-1' }, three)
    expect(result.status).toBe('ready')
    const r = rects(result) as Record<string, number[]>
    expect(Object.keys(r)).toEqual(['images-1', 'notes-1'])
    expect([r['images-1'][2], r['images-1'][3], r['notes-1'][2], r['notes-1'][3]]).toEqual([700, 900, 880, 580])
    // Relative positions as authored: Writing 720 to the right of Images, same top.
    expect([r['notes-1'][0] - r['images-1'][0], r['notes-1'][1] - r['images-1'][1]]).toEqual([720, 0])
  })

  it('negative and fractional coordinates are carried exactly, with no rounding', () => {
    const odd = panel('notes-1', 'notes', { x: -1234.5, y: -0.25, w: 460.5, h: 720.25 })
    const result = planArrangement(inputs([odd]), { notes: 'notes-1' }, three)
    // Centre (-1004.25, 359.875) minus slot centre (1160, 290).
    expect(rects(result)).toEqual({ 'notes-1': [-1004.25 - 1160 + 720, 359.875 - 290, 880, 580] })
  })

  it('panels outside the arrangement, however large or far away, take no part in the anchor', () => {
    const huge = panel('notes-2', 'notes', { x: 50000, y: -90000, w: 4000, h: 3000 })
    const far = panel('video-1', 'video', { x: -70000, y: 20000, w: 460, h: 720 })
    const base = planArrangement(inputs([images, writing, music]), all, three)
    const withOthers = planArrangement(inputs([images, writing, music, huge, far]), all, three)
    expect(rects(withOthers)).toEqual(rects(base))
    expect(withOthers.status === 'ready' && withOthers.plan.changes.slice(3)).toEqual([{ panelId: 'notes-2', visible: false }, { panelId: 'video-1', visible: false }])
  })

  it('a full-screen participant anchors on the rectangle it would go back to, not the window', () => {
    const full = { ...writing, x: -737, y: -397, w: 1493, h: 897 }
    const result = planArrangement(inputs([images, full, music], { fullScreen: { panelId: 'notes-1', restore: { x: -220, y: -300, w: 460, h: 720, rotation: 0 } } }), all, three)
    expect(rects(result)).toEqual(rects(planArrangement(inputs([images, writing, music]), all, three)))
    expect(result.status === 'ready' && result.plan.meta).toEqual({})
  })

  it('Music in focus view over a put-away search anchors on its ordinary rectangle (the larger height rule)', () => {
    const focused = { ...music, w: 520, h: 163, focusView: true }
    const state = { focus: { 'music-1': { restore: { x: 280, y: -300, w: 480, h: 320, rotation: 0 } } }, searchCollapse: { 'music-1': { restoreHeight: 700 } } }
    const result = planArrangement(inputs([images, writing, focused], state), all, three)
    expect(rects(result)).toEqual(rects(planArrangement(inputs([images, writing, music]), all, three)))
    expect(result.status === 'ready' && result.plan.meta).toEqual({})
  })

  it('the same inputs give the same plan, and nothing passed in is changed', () => {
    const state = Object.freeze({ fullScreen: Object.freeze({ panelId: 'notes-1', restore: Object.freeze({ x: -220, y: -300, w: 460, h: 720, rotation: 0 }) }) })
    const frozen = Object.freeze({ facts: Object.freeze({ status: 'valid' as const, state }), panels: Object.freeze([images, { ...writing, w: 1493 }, music].map((p) => Object.freeze({ ...p }))) }) as unknown as CommandInputs
    const definition = Object.freeze({ ...three, slots: Object.freeze(three.slots.map((s) => Object.freeze({ ...s }))) }) as ArrangementDefinition
    const assignment = Object.freeze({ ...all })
    const before = JSON.stringify({ frozen, definition, assignment })
    const first = planArrangement(frozen, assignment, definition)
    const second = planArrangement(frozen, assignment, definition)
    expect(first).toEqual(second)
    expect(JSON.stringify({ frozen, definition, assignment })).toBe(before)
    // The assignment's key order does not matter.
    expect(planArrangement(frozen, { spotify: 'music-1', notes: 'notes-1', slideshow: 'images-1' }, definition)).toEqual(first)
  })
})

describe('restoration', () => {
  it('ordinary participants: their own rectangles; focus flags that do not resize are cleared too', () => {
    const focusedImages = { ...images, visible: true, locked: false, focusView: true }
    const result = planArrangement(inputs([focusedImages, { ...writing, focusView: true }, music]), all, three)
    expect(result.status === 'ready' && result.plan.changes.every((c) => c.focusView === false)).toBe(true)
  })

  it('Music focus view without its remembered rectangle refuses the arrangement; nothing is invented', () => {
    const focused = { ...music, w: 520, h: 163, focusView: true }
    expect(planArrangement(inputs([images, writing, focused]), all, three)).toEqual({ status: 'refused', reason: 'restore-unavailable', panelIds: ['music-1'] })
  })

  it('a put-away search alone: the height with the search, by the larger height rule', () => {
    const collapsed = { ...music, h: 320 }
    const result = planArrangement(inputs([images, writing, collapsed], { searchCollapse: { 'music-1': { restoreHeight: 700 } } }), all, three)
    expect(rects(result)).toEqual(rects(planArrangement(inputs([images, writing, music]), all, three)))
    // Made taller by hand after the search was put away: the taller height is the ordinary one.
    const taller = { ...music, h: 760 }
    const r2 = planArrangement(inputs([images, writing, taller], { searchCollapse: { 'music-1': { restoreHeight: 700 } } }), all, three)
    // Writing -300..420 and Music -300..460: centre y 80, minus the slots' 450.
    expect(r2).toMatchObject({ status: 'ready', anchor: { dy: -370 } })
  })

  it('malformed facts refuse; dormant entries for panels no longer on the board are dropped in the same change', () => {
    expect(planArrangement({ facts: { status: 'invalid', problems: [] }, panels: [images, writing, music] }, all, three)).toEqual({ status: 'refused', reason: 'invalid-restoration-state' })
    const dormant = { focus: { 'gone-1': { restore: { x: 0, y: 0, w: 460, h: 720, rotation: 0 } } } }
    const result = planArrangement(inputs([images, writing, music], dormant), all, three)
    expect(result.status === 'ready' && result.plan.meta).toEqual({})
  })

  it('a full-screen panel outside the arrangement goes back to its rectangle, then hides', () => {
    const other = panel('notes-2', 'notes', { x: -737, y: -397, w: 1493, h: 897 })
    const state = { fullScreen: { panelId: 'notes-2', restore: { x: 900, y: 100, w: 460, h: 720, rotation: 0 } } }
    const result = planArrangement(inputs([images, writing, music, other], state), all, three)
    expect(result.status === 'ready' && result.plan.changes.find((c) => c.panelId === 'notes-2')).toEqual({ panelId: 'notes-2', visible: false, x: 900, y: 100, w: 460, h: 720, rotation: 0 })
    expect(result.status === 'ready' && result.plan.meta).toEqual({})
  })

  it('Music outside the arrangement, focused over a put-away search, goes back to its ordinary rectangle, then hides', () => {
    const otherMusic = panel('music-2', 'spotify', { x: 2000, y: 0, w: 520, h: 163 }, { focusView: true })
    const state = { focus: { 'music-2': { restore: { x: 2000, y: 0, w: 460, h: 320, rotation: 0 } } }, searchCollapse: { 'music-2': { restoreHeight: 720 } } }
    const result = planArrangement(inputs([images, writing, otherMusic], state), { slideshow: 'images-1', notes: 'notes-1' }, three)
    expect(result.status === 'ready' && result.plan.changes.find((c) => c.panelId === 'music-2')).toEqual({ panelId: 'music-2', visible: false, x: 2000, y: 0, w: 460, h: 720, rotation: 0, focusView: false })
    expect(result.status === 'ready' && result.plan.meta).toEqual({})
  })

  it('a panel outside the arrangement whose rectangle cannot be recovered refuses the whole arrangement', () => {
    const otherMusic = panel('music-2', 'spotify', { x: 2000, y: 0, w: 520, h: 163 }, { focusView: true })
    expect(planArrangement(inputs([images, writing, otherMusic]), { slideshow: 'images-1', notes: 'notes-1' }, three)).toEqual({ status: 'refused', reason: 'restore-unavailable', panelIds: ['music-2'] })
  })
})

describe('visibility and eligibility', () => {
  it('a hidden participant is shown; another panel of the same type and other types are hidden; one already hidden is left alone', () => {
    const extraNotes = panel('notes-2', 'notes', { x: 1000, y: 0, w: 460, h: 720 })
    const video = panel('video-1', 'video', { x: 1500, y: 0, w: 460, h: 720 })
    const alreadyHidden = panel('images-2', 'slideshow', { x: 3000, y: 0, w: 460, h: 720 }, hidden)
    const result = planArrangement(inputs([images, writing, music, extraNotes, video, alreadyHidden]), all, three)
    expect(result.status).toBe('ready')
    const changes = result.status === 'ready' ? result.plan.changes : []
    expect(changes.find((c) => c.panelId === 'images-1')).toMatchObject({ visible: true })
    expect(changes.filter((c) => c.visible === false)).toEqual([{ panelId: 'notes-2', visible: false }, { panelId: 'video-1', visible: false }])
    expect(changes.find((c) => c.panelId === 'images-2')).toBeUndefined()
  })

  it('a grouped panel outside the arrangement is hidden with its group coordinates untouched; a rotated one keeps its rotation', () => {
    const grouped = panel('notes-2', 'notes', { x: 10, y: 20, w: 460, h: 720 }, { onPage: false })
    const tilted = panel('video-1', 'video', { x: 10, y: 20, w: 460, h: 720 }, { rotation: 0.3 })
    const result = planArrangement(inputs([images, writing, music, grouped, tilted]), all, three)
    expect(result.status === 'ready' && result.plan.changes.slice(3)).toEqual([{ panelId: 'notes-2', visible: false }, { panelId: 'video-1', visible: false }])
  })

  it('refuses a panel in a locked group, a shown locked panel, a grouped focused one, and a hidden unlocked one, outside the arrangement too', () => {
    const lockedGroup = panel('notes-2', 'notes', { x: 0, y: 0, w: 460, h: 720 }, { onPage: false, ancestorLocked: true })
    expect(planArrangement(inputs([images, writing, music, lockedGroup]), all, three)).toEqual({ status: 'refused', reason: 'locked', panelIds: ['notes-2'] })
    const lockedShown = panel('notes-2', 'notes', { x: 0, y: 0, w: 460, h: 720 }, { locked: true })
    expect(planArrangement(inputs([images, writing, music, lockedShown]), all, three)).toMatchObject({ reason: 'locked', panelIds: ['notes-2'] })
    const groupedFocus = panel('notes-2', 'notes', { x: 0, y: 0, w: 460, h: 720 }, { onPage: false, focusView: true })
    expect(planArrangement(inputs([images, writing, music, groupedFocus]), all, three)).toMatchObject({ reason: 'nested', panelIds: ['notes-2'] })
    const inconsistent = panel('notes-2', 'notes', { x: 0, y: 0, w: 460, h: 720 }, { visible: false, locked: false, focusView: true })
    expect(planArrangement(inputs([images, writing, music, inconsistent]), all, three)).toMatchObject({ reason: 'inconsistent-visibility' })
  })

  it('a grouped or rotated panel that would need its rectangle given back refuses the arrangement', () => {
    const groupedFull = panel('notes-2', 'notes', { x: 0, y: 0, w: 1493, h: 897 }, { onPage: false })
    const state = { fullScreen: { panelId: 'notes-2', restore: { x: 5, y: 5, w: 460, h: 720, rotation: 0 } } }
    expect(planArrangement(inputs([images, writing, music, groupedFull], state), all, three)).toMatchObject({ reason: 'nested', panelIds: ['notes-2'] })
    const rotatedFull = panel('notes-2', 'notes', { x: 0, y: 0, w: 1493, h: 897 }, { rotation: 0.2 })
    expect(planArrangement(inputs([images, writing, music, rotatedFull], { fullScreen: { panelId: 'notes-2', restore: { x: 5, y: 5, w: 460, h: 720, rotation: 0.2 } } }), all, three)).toMatchObject({ reason: 'rotated', panelIds: ['notes-2'] })
  })

  it('refuses grouped, rotated and locked participants', () => {
    expect(planArrangement(inputs([images, { ...writing, onPage: false }, music]), all, three)).toMatchObject({ reason: 'nested', panelIds: ['notes-1'] })
    expect(planArrangement(inputs([images, { ...writing, rotation: 0.1 }, music]), all, three)).toMatchObject({ reason: 'rotated', panelIds: ['notes-1'] })
    expect(planArrangement(inputs([images, { ...writing, locked: true }, music]), all, three)).toMatchObject({ reason: 'locked', panelIds: ['notes-1'] })
  })
})

describe('definitions and assignments', () => {
  it('valid two- and three-slot definitions', () => {
    expect(validateArrangementDefinition(three)).toBeNull()
    expect(validateArrangementDefinition(two)).toBeNull()
    expect(planArrangement(inputs([{ ...images, visible: true, locked: false }, writing]), { slideshow: 'images-1', notes: 'notes-1' }, two).status).toBe('ready')
  })

  it('refuses malformed definitions, never clamping or repairing them', () => {
    const bad = (patch: Partial<ArrangementDefinition>) => validateArrangementDefinition({ ...three, ...patch })
    expect(bad({ reference: { w: 0, h: 900 } })).toEqual({ reason: 'invalid-definition', detail: 'reference' })
    expect(bad({ reference: { w: Number.NaN, h: 900 } })).toMatchObject({ detail: 'reference' })
    expect(bad({ slots: [] })).toMatchObject({ detail: 'no-slots' })
    expect(bad({ slots: [{ type: 'video' as never, x: 0, y: 0, w: 460, h: 720 }] })).toMatchObject({ detail: 'slot-type' })
    expect(bad({ slots: [three.slots[0], three.slots[0]] })).toMatchObject({ detail: 'duplicate-slot' })
    expect(bad({ slots: [{ ...three.slots[0], x: Number.POSITIVE_INFINITY }] })).toMatchObject({ detail: 'slot-rectangle' })
    expect(bad({ slots: [{ ...three.slots[0], w: -10 }] })).toMatchObject({ detail: 'slot-rectangle' })
    expect(bad({ slots: [{ ...three.slots[0], x: 1000 }] })).toMatchObject({ detail: 'slot-outside-reference' })
    expect(bad({ slots: [{ ...three.slots[0], w: 200 }] })).toMatchObject({ detail: 'slot-below-minimum' })
    expect(bad({ slots: [three.slots[0], { ...three.slots[1], x: 600 }] })).toMatchObject({ detail: 'slots-overlap' })
    expect(bad({ id: '' })).toMatchObject({ detail: 'id' })
    expect(planArrangement(inputs([images, writing, music]), all, { ...three, slots: [{ ...three.slots[0], w: 200 }] })).toEqual({ status: 'refused', reason: 'invalid-definition', detail: 'slot-below-minimum' })
  })

  it('refuses assignments that are not usable; an unassigned slot is fine', () => {
    expect(planArrangement(inputs([images, writing, music]), {}, three)).toEqual({ status: 'refused', reason: 'no-participants' })
    expect(planArrangement(inputs([images, writing, music]), { notes: 'notes-1', slideshow: 'notes-1' }, three)).toMatchObject({ reason: 'invalid-assignment', detail: 'duplicate-panel' })
    expect(planArrangement(inputs([images, writing, music]), { spotify: 'music-1' }, two)).toMatchObject({ reason: 'invalid-assignment', detail: 'unknown-slot' })
    expect(planArrangement(inputs([images, writing, music]), { notes: 'music-1' }, three)).toEqual({ status: 'refused', reason: 'wrong-panel-type', panelIds: ['music-1'] })
    // An assigned panel that is not there is an error, not an empty slot; no other Writing panel stands in.
    expect(planArrangement(inputs([images, writing, music]), { notes: 'notes-9' }, three)).toEqual({ status: 'refused', reason: 'missing-panel', panelIds: ['notes-9'] })
  })
})
