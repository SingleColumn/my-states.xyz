import './test/setup'
import { describe, expect, it } from 'vitest'
import type { IndexKey, TLShapeId } from 'tldraw'
import { planArrangement } from './arrangement'
import { getAvailableLayoutPresets, getLayoutPreset, getLayoutPresets, type LayoutPresetDefinition } from './layoutCatalogue'
import { matchLayout, openPendingLayout, pendingCandidates, settlePendingLayout, type LayoutMatchingInputs } from './layoutMatching'
import { cardState, distinctLabels, layoutOutcomeMessage } from './LayoutPicker'
import type { CommandPanel } from './presentationCommands'
import type { PresentationRestorationState } from './presentationRestoration'

const panel = (panelId: string, type: CommandPanel['type'], extra: Partial<CommandPanel> = {}): CommandPanel => ({
  panelId, type, focusView: false, x: 0, y: 0, w: 460, h: 720, rotation: 0, visible: true, locked: false, ancestorLocked: false,
  shapeId: `shape:${panelId}` as TLShapeId, onPage: true, frontIndex: undefined as IndexKey | undefined, ...extra,
})
const hidden = { visible: false, locked: true }
const board = (panels: CommandPanel[], selected: string[] = [], state: PresentationRestorationState = {}): LayoutMatchingInputs =>
  ({ boardId: 'board-1', facts: { status: 'valid', state }, panels, selectedPanelIds: selected })
const three = getLayoutPreset('images-writing-music-classic-16-9')!
const two = getLayoutPreset('images-writing-balanced-16-9')!
const A = panel('A', 'slideshow'), B = panel('B', 'notes'), C = panel('C', 'spotify'), D = panel('D', 'notes')

describe('matching panels to a layout', () => {
  it('example A: one of each, matched automatically', () => {
    expect(matchLayout(board([A, B, C]), three)).toEqual({
      slots: [
        { status: 'matched', type: 'slideshow', panelId: 'A', source: 'sole-candidate' },
        { status: 'matched', type: 'notes', panelId: 'B', source: 'sole-candidate' },
        { status: 'matched', type: 'spotify', panelId: 'C', source: 'sole-candidate' },
      ],
      assignment: { slideshow: 'A', notes: 'B', spotify: 'C' },
      requiresChoice: false,
      hasParticipants: true,
    })
  })

  it('example B: two Writing panels, one selected: the selected one', () => {
    expect(matchLayout(board([A, B, D, C], ['D']), three)).toMatchObject({ assignment: { slideshow: 'A', notes: 'D', spotify: 'C' }, requiresChoice: false })
    expect(matchLayout(board([A, B, D, C], ['D']), three).slots[1]).toEqual({ status: 'matched', type: 'notes', panelId: 'D', source: 'selection' })
  })

  it('example C: two Writing panels, neither selected (or both): the person chooses; the others still match', () => {
    for (const selected of [[], ['B', 'D'], ['A', 'C']]) {
      const result = matchLayout(board([A, B, D, C], selected), three)
      expect(result.slots[1]).toEqual({ status: 'ambiguous', type: 'notes', candidates: ['B', 'D'] })
      expect(result).toMatchObject({ assignment: { slideshow: 'A', spotify: 'C' }, requiresChoice: true, hasParticipants: true })
    }
  })

  it('example D: a hidden sole candidate matches like a shown one', () => {
    expect(matchLayout(board([A, { ...B, ...hidden }, C]), three)).toMatchObject({ assignment: { slideshow: 'A', notes: 'B', spotify: 'C' }, requiresChoice: false })
  })

  it('a shown and a hidden candidate: neither is preferred for being shown', () => {
    expect(matchLayout(board([A, B, { ...D, ...hidden }, C]), three).slots[1]).toEqual({ status: 'ambiguous', type: 'notes', candidates: ['B', 'D'] })
  })

  it('example E: no Music: its slot stays empty, nothing else changes', () => {
    expect(matchLayout(board([A, B]), three)).toMatchObject({
      slots: [{ status: 'matched' }, { status: 'matched' }, { status: 'empty', type: 'spotify', unusable: [] }],
      assignment: { slideshow: 'A', notes: 'B' }, requiresChoice: false, hasParticipants: true,
    })
    expect(matchLayout(board([B]), three)).toMatchObject({ assignment: { notes: 'B' }, hasParticipants: true })
  })

  it('example F: no panel of any layout type: unavailable', () => {
    expect(matchLayout(board([panel('V', 'video')]), two)).toMatchObject({ assignment: {}, requiresChoice: false, hasParticipants: false })
  })

  it('a choice wins over the selection; one that is no longer usable is reported, never replaced', () => {
    const choices = (notes: string, boardId = 'board-1') => ({ boardId, panels: { notes } })
    expect(matchLayout(board([A, B, D, C], ['D']), three, choices('B')).slots[1]).toEqual({ status: 'matched', type: 'notes', panelId: 'B', source: 'choice' })
    expect(matchLayout(board([A, D, C]), three, choices('B')).slots[1]).toEqual({ status: 'invalid-choice', type: 'notes', panelId: 'B', reason: 'missing-panel' })
    expect(matchLayout(board([A, { ...B, rotation: 0.2 }, D, C]), three, choices('B')).slots[1]).toMatchObject({ status: 'invalid-choice', reason: 'rotated' })
    expect(matchLayout(board([A, B, D, C]), three, choices('C')).slots[1]).toMatchObject({ status: 'invalid-choice', reason: 'wrong-panel-type' })
    expect(matchLayout(board([A, B, D, C]), three, choices('B', 'board-2')).slots[1]).toMatchObject({ status: 'invalid-choice', reason: 'other-board' })
    const stale = matchLayout(board([A, D, C]), three, choices('B'))
    expect(stale.requiresChoice).toBe(true)
    expect(stale.assignment).toEqual({ slideshow: 'A', spotify: 'C' })
  })

  it('panels that cannot take part are not candidates: grouped, rotated, locked while shown, focus memory missing', () => {
    const cases: Array<[CommandPanel, PresentationRestorationState?]> = [
      [{ ...D, onPage: false }],
      [{ ...D, rotation: 0.3 }],
      [{ ...D, locked: true }],
      [{ ...D, visible: false, locked: false }],
      [panel('D', 'spotify', { focusView: true, w: 520, h: 163 })],
    ]
    for (const [other, state] of cases) {
      const result = matchLayout(board([A, B, other, C].filter((p, i, all) => all.findIndex((q) => q.panelId === p.panelId) === i), [], state), three)
      const slot = result.slots.find((s) => s.type === other.type)!
      expect(slot.status, JSON.stringify(other)).toBe('matched')
    }
    // The only Music panel unusable: the slot is empty, and says which panel exists but cannot take part.
    expect(matchLayout(board([A, B, panel('M', 'spotify', { focusView: true, w: 520, h: 163 })]), three).slots[2]).toEqual({ status: 'empty', type: 'spotify', unusable: ['M'] })
    // A hidden panel locked by hiding is a candidate; a shown one locked on purpose is not.
    expect(matchLayout(board([A, { ...B, ...hidden }, C]), three).slots[1]).toMatchObject({ status: 'matched' })
    expect(matchLayout(board([A, { ...B, locked: true }, C]), three).slots[1]).toMatchObject({ status: 'empty', unusable: ['B'] })
  })

  it('temporary presentations the planner can resolve do not disqualify: full screen, focus with memory, put-away search', () => {
    const fullScreen = { fullScreen: { panelId: 'B', restore: { x: 0, y: 0, w: 460, h: 720, rotation: 0 } } }
    expect(matchLayout(board([A, { ...B, w: 1493, h: 897 }, C], [], fullScreen), three).requiresChoice).toBe(false)
    const focus = { focus: { C: { restore: { x: 0, y: 0, w: 460, h: 320, rotation: 0 } } }, searchCollapse: { C: { restoreHeight: 720 } } }
    expect(matchLayout(board([A, B, { ...C, focusView: true, w: 520, h: 163 }], [], focus), three).assignment).toEqual({ slideshow: 'A', notes: 'B', spotify: 'C' })
  })

  it('agrees with the planner: every panel matching calls usable is one the planner accepts', () => {
    const inputs = board([A, B, { ...D, ...hidden }, C], ['D'])
    const result = matchLayout(inputs, three)
    expect(planArrangement(inputs, result.assignment, three).status).toBe('ready')
  })

  it('is deterministic and changes nothing it is given', () => {
    const inputs = Object.freeze({ ...board([A, B, D, C], ['B']), panels: Object.freeze([A, B, D, C].map((p) => Object.freeze({ ...p }))) }) as LayoutMatchingInputs
    const before = JSON.stringify({ inputs, three })
    expect(matchLayout(inputs, three)).toEqual(matchLayout(inputs, three))
    expect(JSON.stringify({ inputs, three })).toBe(before)
  })
})

describe('which layouts a person can choose', () => {
  const catalogue = getLayoutPresets()
  it('development and production both offer every entry: the first eight approved by the owner (2026-12-10), the Writing-led square a draft in development only', () => {
    const drafts = catalogue.filter((entry) => entry.status === 'draft')
    expect(drafts.map((entry) => entry.id)).toEqual(['images-writing-writing-led-1-1'])
    expect(getAvailableLayoutPresets({ includeDrafts: true })).toEqual(catalogue)
    expect(getAvailableLayoutPresets({ includeDrafts: false })).toEqual(catalogue.filter((entry) => entry.status === 'approved'))
  })

  it('a mixed catalogue: production offers exactly the approved entries, any number per ratio', () => {
    const fixture: LayoutPresetDefinition[] = catalogue.map((entry, i) => ({ ...entry, status: i === 0 || i === 5 ? 'approved' : 'draft' }) as LayoutPresetDefinition)
    expect(getAvailableLayoutPresets({ includeDrafts: false }, fixture).map((e) => e.id)).toEqual([catalogue[0].id, catalogue[5].id])
    expect(getAvailableLayoutPresets({ includeDrafts: true }, fixture)).toHaveLength(9)
    // Not by ratio count: one ratio can have none.
    const onlySquare = catalogue.map((entry) => ({ ...entry, status: entry.aspectRatio === '1:1' ? 'approved' : 'draft' }) as LayoutPresetDefinition)
    expect(getAvailableLayoutPresets({ includeDrafts: false }, onlySquare).every((e) => e.aspectRatio === '1:1')).toBe(true)
  })
})

describe('how the picker presents a layout for a board', () => {
  it('ready, needs a choice, or unavailable with no panels', () => {
    expect(cardState(board([A, B, C]), three)).toMatchObject({ kind: 'ready' })
    expect(cardState(board([A, B, D, C]), three)).toMatchObject({ kind: 'choose' })
    expect(cardState(board([A, B]), three)).toMatchObject({ kind: 'ready', match: { slots: [{}, {}, { status: 'empty', unusable: [] }] } })
    expect(cardState(board([panel('V', 'video')]), three)).toMatchObject({ kind: 'unavailable', reason: 'no-participants' })
    expect(cardState(null, three)).toBeNull()
  })

  it('a slot empty only because its panel cannot take part is unavailable with the planner reason, never applied without it', () => {
    expect(cardState(board([A, { ...B, rotation: 0.2 }, C]), three)).toMatchObject({ kind: 'unavailable', reason: 'rotated' })
    expect(cardState(board([A, { ...B, locked: true }, C]), three)).toMatchObject({ kind: 'unavailable', reason: 'locked' })
    expect(cardState(board([{ ...A, onPage: false }]), two)).toMatchObject({ kind: 'unavailable', reason: 'nested' })
    expect(cardState(board([A, B, panel('M', 'spotify', { focusView: true, w: 520, h: 163 })]), three)).toMatchObject({ kind: 'unavailable', reason: 'restore-unavailable' })
    // A layout that does not use the unusable panel's type is unaffected.
    expect(cardState(board([A, { ...B, rotation: 0.2 }, C]), getLayoutPreset('images-music-balanced-16-9')!)).toMatchObject({ kind: 'ready' })
  })

  it('every reason has words for a person, and none of them is a code', () => {
    const reasons = ['no-participants', 'restore-unavailable', 'invalid-restoration-state', 'nested', 'rotated', 'locked', 'inconsistent-visibility', 'busy', 'read-only', 'canvas-unsafe', 'stale', 'missing-panel', 'invalid-geometry', 'not-applicable', 'something-new']
    for (const reason of reasons) {
      const message = layoutOutcomeMessage(reason)
      expect(message.length).toBeGreaterThan(10)
      expect(message).not.toMatch(/[a-z]+-[a-z]+/)
    }
  })
})

describe('a choice in progress while the board changes (Stage 2D)', () => {
  const E = panel('E', 'slideshow'), F = panel('F', 'spotify')
  const opened = () => openPendingLayout(board([A, B, D, C]), three)

  it('opening keeps what was matched without asking, and asks only about the rest', () => {
    expect(opened()).toEqual({ boardId: 'board-1', resolved: { slideshow: 'A', spotify: 'C' }, chosen: {}, asking: ['notes'] })
    expect(settlePendingLayout(board([A, B, D, C]), three, opened())).toEqual({ status: 'incomplete' })
  })

  it('nothing changed: ready with exactly what was shown', () => {
    expect(settlePendingLayout(board([A, B, D, C]), three, { ...opened(), chosen: { notes: 'D' } })).toEqual({ status: 'ready', assignment: { slideshow: 'A', notes: 'D', spotify: 'C' } })
  })

  it('a matched panel removed: never substituted silently; the new proposal is returned as changed', () => {
    const outcome = settlePendingLayout(board([E, B, D, C]), three, { ...opened(), chosen: { notes: 'D' } })
    expect(outcome).toMatchObject({ status: 'changed', blocked: null, changes: [{ type: 'slideshow', kind: 'replaced', previous: 'A', panelId: 'E', wasChosen: false }] })
    if (outcome.status !== 'changed') throw new Error('expected changed')
    expect(outcome.pending).toEqual({ boardId: 'board-1', resolved: { slideshow: 'E', spotify: 'C' }, chosen: { notes: 'D' }, asking: ['notes'] })
    // Applied only when the person applies again.
    expect(settlePendingLayout(board([E, B, D, C]), three, outcome.pending)).toEqual({ status: 'ready', assignment: { slideshow: 'E', notes: 'D', spotify: 'C' } })
  })

  it('a matched panel that can no longer take part, with nothing else of its type: the layout is blocked with the reason', () => {
    expect(settlePendingLayout(board([{ ...A, rotation: 0.2 }, B, D, C]), three, { ...opened(), chosen: { notes: 'D' } }))
      .toMatchObject({ status: 'changed', blocked: 'rotated', changes: [{ type: 'slideshow', kind: 'gone', previous: 'A' }] })
    // Gone altogether: the slot becomes empty, said, not blocked.
    expect(settlePendingLayout(board([B, D, C]), three, { ...opened(), chosen: { notes: 'D' } }))
      .toMatchObject({ status: 'changed', blocked: null, changes: [{ type: 'slideshow', kind: 'gone', previous: 'A' }] })
  })

  it('a new second candidate does not make a settled slot ambiguous; the identified panel stays', () => {
    expect(settlePendingLayout(board([A, E, B, D, C, F]), three, { ...opened(), chosen: { notes: 'B' } })).toEqual({ status: 'ready', assignment: { slideshow: 'A', notes: 'B', spotify: 'C' } })
  })

  it('a chosen panel removed with several left: choose again; a slot that was empty gaining a panel is said', () => {
    const outcome = settlePendingLayout(board([A, B, panel('G', 'notes'), D, C].filter((p) => p.panelId !== 'D')), three, { ...opened(), chosen: { notes: 'D' } })
    expect(outcome).toMatchObject({ status: 'changed', changes: [{ type: 'notes', kind: 'choose-again', previous: 'D', wasChosen: true }] })
    if (outcome.status !== 'changed') throw new Error('expected changed')
    expect(outcome.pending.chosen).toEqual({})
    expect(outcome.pending.asking).toEqual(['notes'])
    const noMusic = openPendingLayout(board([A, B, D]), three)
    expect(noMusic.resolved).toEqual({ slideshow: 'A' })
    expect(settlePendingLayout(board([A, B, D, C]), three, { ...noMusic, chosen: { notes: 'B' } }))
      .toMatchObject({ status: 'changed', changes: [{ type: 'spotify', kind: 'added', panelId: 'C' }] })
  })

  it('two slots to choose, chosen independently; candidates exclude nothing identified; other board refused', () => {
    const inputs = board([A, E, B, D, C])
    const pending = openPendingLayout(inputs, three)
    expect(pending.asking).toEqual(['slideshow', 'notes'])
    expect(pendingCandidates(inputs, three, pending, 'slideshow')).toEqual(['A', 'E'])
    expect(pendingCandidates(inputs, three, pending, 'notes')).toEqual(['B', 'D'])
    expect(settlePendingLayout(inputs, three, { ...pending, chosen: { notes: 'D' } })).toEqual({ status: 'incomplete' })
    expect(settlePendingLayout(inputs, three, { ...pending, chosen: { slideshow: 'E', notes: 'D' } })).toEqual({ status: 'ready', assignment: { slideshow: 'E', notes: 'D', spotify: 'C' } })
    expect(settlePendingLayout({ ...inputs, boardId: 'board-2' }, three, { ...pending, chosen: { slideshow: 'E', notes: 'D' } })).toEqual({ status: 'other-board' })
  })

  it('labels that read the same are told apart by a neutral number, never an id', () => {
    expect(distinctLabels(['Untitled writing', 'Morning', 'Untitled writing'], 'Writing')).toEqual(['Untitled writing (1 of 2)', 'Morning', 'Untitled writing (2 of 2)'])
    expect(distinctLabels(['', ' '], 'Writing')).toEqual(['Writing (1 of 2)', 'Writing (2 of 2)'])
  })
})
