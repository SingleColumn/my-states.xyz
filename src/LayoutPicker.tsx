import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ChevronDown, Image as ImageIcon, LayoutTemplate, Music, PenLine } from 'lucide-react'
import { planArrangement, type ArrangementAssignment, type ArrangementDefinition, type ArrangementOutcome, type ArrangementPanelType } from './arrangement'
import { LAYOUT_ASPECT_RATIOS, type LayoutAspectRatio, type LayoutFamily, type LayoutPresetDefinition } from './layoutCatalogue'
import { matchLayout, openPendingLayout, pendingCandidates, settlePendingLayout, type LayoutMatchingInputs, type LayoutMatchingResult, type PendingLayoutChange, type PendingLayoutChoice } from './layoutMatching'

/**
 * The Layouts control (Stage 2C): a compact picker of the catalogue's layouts
 * for the canvas. Choosing one matches the board's panels to its slots
 * (layoutMatching.ts) and, when nothing is left to choose, applies it at once
 * through the production arrangement operation -- one undo step, the camera
 * left alone. Several possible panels for a slot ask which; nothing on the
 * board changes until a layout is applied. The picker keeps nothing: what it
 * shows is worked out from the catalogue and the board each time.
 */

export interface LayoutPickerProps {
  /** The layouts a person can choose here (approved; drafts too in development). */
  available: readonly LayoutPresetDefinition[]
  /** The open board: the picker closes, and forgets its choices, when it changes. */
  boardId: string | null
  /** A fresh snapshot of the board, read at the moment it is needed. */
  readInputs(): LayoutMatchingInputs | null
  /** How to tell a panel apart in a choice: its own content, and whether it is shown. */
  describePanel(panelId: string): { label: string; visible: boolean }
  apply(definition: ArrangementDefinition, assignment: ArrangementAssignment): ArrangementOutcome
  disabled?: boolean
}

const FAMILIES: ReadonlyArray<{ family: LayoutFamily; title: string }> = [
  { family: 'images-writing-music', title: 'Images, Writing and Music' },
  { family: 'images-writing', title: 'Images and Writing' },
  { family: 'images-music', title: 'Images and Music' },
]
const VARIANT_NAMES: Record<string, string> = { classic: 'Classic', 'writing-led': 'Writing-led', balanced: 'Balanced' }
export const SLOT_NAMES: Record<ArrangementPanelType, string> = { slideshow: 'Images', notes: 'Writing', spotify: 'Music' }
const SLOT_ICONS = { slideshow: ImageIcon, notes: PenLine, spotify: Music } as const

/** What a person is told when a layout cannot be applied, for the reasons they can act on. */
export function layoutOutcomeMessage(reason: string): string {
  switch (reason) {
    case 'no-participants': return 'This board has no panels for this layout.'
    case 'restore-unavailable': return 'A panel\'s earlier size could not be found. Use "Restore panel to default size" on it, then try again.'
    case 'invalid-restoration-state': return 'This board\'s full-screen and focus view settings could not be read. Use "Reset panel layout", then try again.'
    case 'nested': return 'A panel inside a group cannot be arranged. Ungroup it first.'
    case 'rotated': return 'A rotated panel cannot be arranged. Straighten it first.'
    case 'locked': return 'A locked panel cannot be arranged. Unlock it first.'
    case 'inconsistent-visibility': return 'A hidden panel is in an unexpected state. Show it, then try again.'
    case 'busy': return 'Finish what you are doing on the canvas, then choose a layout.'
    case 'read-only': return 'Layouts cannot be applied while the board cannot be changed.'
    case 'canvas-unsafe': return 'The canvas is paused. Reload the page to continue.'
    case 'stale': case 'missing-panel': case 'board-changed': case 'page-changed': case 'editor-changed': return 'The board changed. Choose the layout again.'
    case 'invalid-geometry': return 'This layout does not fit one of the panels.'
    default: return 'This layout could not be applied. Your board was left as it is.'
  }
}

/** A schematic of a layout, drawn from its own slots at one scale: no stretching. */
function LayoutThumbnail({ definition, empty }: { definition: LayoutPresetDefinition; empty: ReadonlySet<ArrangementPanelType> }) {
  const { w, h } = definition.reference
  const stroke = Math.max(w, h) / 160
  return (
    <svg className="layout-thumb" viewBox={`0 0 ${w} ${h}`} aria-hidden="true" focusable="false">
      {definition.slots.map((slot) => {
        const Icon = SLOT_ICONS[slot.type]
        const size = Math.min(slot.w, slot.h) * 0.32
        const missing = empty.has(slot.type)
        return (
          <g key={slot.type} className={`layout-thumb-slot is-${slot.type}${missing ? ' is-empty' : ''}`}>
            <rect x={slot.x} y={slot.y} width={slot.w} height={slot.h} rx={stroke * 3} strokeWidth={stroke} strokeDasharray={missing ? `${stroke * 4} ${stroke * 3}` : undefined} />
            <Icon x={slot.x + (slot.w - size) / 2} y={slot.y + (slot.h - size) / 2} width={size} height={size} strokeWidth={2} />
          </g>
        )
      })}
    </svg>
  )
}

type CardState =
  | { kind: 'ready'; match: LayoutMatchingResult }
  | { kind: 'choose'; match: LayoutMatchingResult }
  | { kind: 'unavailable'; reason: string; match: LayoutMatchingResult }

export function cardState(inputs: LayoutMatchingInputs | null, definition: LayoutPresetDefinition): CardState | null {
  if (!inputs) return null
  const match = matchLayout(inputs, definition)
  // A slot left empty only because its panels cannot take part (rotated,
  // grouped, locked, a size lost) is not an empty slot: applying would hide
  // the very panel the person expects to see placed. Said instead, with the
  // planner's own reason for that panel, so the person can fix it.
  for (const slot of match.slots) {
    if (slot.status !== 'empty' || slot.unusable.length === 0) continue
    const trial = planArrangement(inputs, { ...match.assignment, [slot.type]: slot.unusable[0] }, definition)
    return { kind: 'unavailable', reason: trial.status === 'refused' ? trial.reason : 'not-applicable', match }
  }
  if (!match.hasParticipants) return { kind: 'unavailable', reason: 'no-participants', match }
  if (match.requiresChoice) return { kind: 'choose', match }
  // Predictable refusals (a rotated panel, a locked group, a lost size) shown before anything is tried.
  const plan = planArrangement(inputs, match.assignment, definition)
  if (plan.status === 'refused') return { kind: 'unavailable', reason: plan.reason, match }
  return { kind: 'ready', match }
}

function emptySlots(match: LayoutMatchingResult) {
  return new Set(match.slots.filter((slot) => slot.status === 'empty').map((slot) => slot.type))
}

function secondaryText(state: CardState) {
  if (state.kind === 'unavailable') return state.reason === 'no-participants' ? 'No panels for this layout' : layoutOutcomeMessage(state.reason)
  const empty = [...emptySlots(state.match)]
  if (state.kind === 'choose') {
    const ambiguous = state.match.slots.filter((slot) => slot.status === 'ambiguous').map((slot) => SLOT_NAMES[slot.type])
    return `Choose which ${ambiguous.join(' and ')} panel`
  }
  if (empty.length) return `${empty.map((type) => SLOT_NAMES[type]).join(' and ')} slot will be empty`
  return null
}

/** What changed under an open chooser, in a sentence or two. */
function changeNotice(changes: readonly PendingLayoutChange[], describePanel: LayoutPickerProps['describePanel']): string {
  const parts = changes.map((change) => {
    const name = SLOT_NAMES[change.type]
    const which = 'wasChosen' in change && change.wasChosen ? `The ${name} panel you chose` : `The ${name} panel`
    switch (change.kind) {
      case 'gone': return `${which} is no longer available, so the ${name} slot will be empty.`
      case 'replaced': return `${which} is no longer available. "${describePanel(change.panelId).label}" will be used instead.`
      case 'choose-again': return `${which} is no longer available. Choose ${name} again.`
      case 'added': return `${name}: "${describePanel(change.panelId).label}" will now be placed too.`
    }
  })
  return `The board changed. ${parts.join(' ')} Check, then apply again.`
}

/**
 * Labels that tell candidates apart. Two with the same words get a neutral
 * number in board order ("Untitled writing (2 of 2)"), never an internal id.
 */
export function distinctLabels(labels: readonly string[], fallback: string): string[] {
  const named = labels.map((label) => label.trim() || fallback)
  return named.map((label, index) => {
    const same = named.filter((other) => other === label)
    if (same.length < 2) return label
    const position = named.slice(0, index + 1).filter((other) => other === label).length
    return `${label} (${position} of ${same.length})`
  })
}

// The ratio last shown, kept while the page is open so trying several square
// layouts in a row does not mean choosing 1:1 each time. A viewing preference,
// not board state: held here rather than in the component so it also survives
// the control leaving and returning (Editor mode, then Canvas), and kept
// nowhere on disk, so a reload starts at 16:9 again.
let lastRatio: LayoutAspectRatio = '16:9'

export function LayoutPicker({ available, boardId, readInputs, describePanel, apply, disabled = false }: LayoutPickerProps) {
  const [isOpen, setIsOpen] = useState(false)
  const [ratio, setRatioState] = useState<LayoutAspectRatio>(lastRatio)
  const setRatio = (next: LayoutAspectRatio) => { lastRatio = next; setRatioState(next) }
  // A layout waiting for the person to choose panels, with what they have chosen so far.
  // A layout waiting for the person to choose panels (layoutMatching.ts PendingLayoutChoice): held only while the chooser is open.
  const [choosing, setChoosing] = useState<{ definition: LayoutPresetDefinition; pending: PendingLayoutChoice } | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  // The pending layout can no longer be applied (a panel it needs cannot take part); only Cancel remains.
  const [blocked, setBlocked] = useState(false)
  const [tick, setTick] = useState(0)
  const rootRef = useRef<HTMLDivElement | null>(null)
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const panelRef = useRef<HTMLDivElement | null>(null)

  const ratios = useMemo(() => (Object.keys(LAYOUT_ASPECT_RATIOS) as LayoutAspectRatio[]).filter((r) => available.some((entry) => entry.aspectRatio === r)), [available])
  const shownRatio = ratios.includes(ratio) ? ratio : ratios[0]

  const close = (restoreFocus = true) => {
    setIsOpen(false)
    setChoosing(null)
    setBlocked(false)
    setNotice(null)
    if (restoreFocus) triggerRef.current?.focus()
  }

  // Another board: nothing chosen for the last one carries over, and nothing is applied to this one.
  useEffect(() => { setIsOpen(false); setChoosing(null); setNotice(null) }, [boardId])
  useEffect(() => { if (disabled) { setIsOpen(false); setChoosing(null) } }, [disabled])

  // Kept inside the window: on a narrow window the control sits near the
  // right edge, and a popover opening rightwards would be cut off.
  // Measured on opening, on each chooser change and whenever the window is
  // resized while open, so a narrowed and widened window never leaves it cut off.
  const [shift, setShift] = useState(0)
  const [windowSize, setWindowSize] = useState(0)
  useEffect(() => {
    if (!isOpen) return
    const onResize = () => setWindowSize((n) => n + 1)
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [isOpen])
  useLayoutEffect(() => {
    if (!isOpen) { setShift(0); return }
    const panel = panelRef.current
    if (!panel) return
    const margin = 12
    const rect = panel.getBoundingClientRect()
    const left = rect.left - shift
    setShift(Math.min(0, window.innerWidth - margin - (left + rect.width)))
  }, [isOpen, choosing, windowSize]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!isOpen) return
    panelRef.current?.querySelector<HTMLElement>('[data-autofocus], button:not(:disabled)')?.focus()
    function closeOutside(event: PointerEvent) {
      if (event.target instanceof Node && !rootRef.current?.contains(event.target)) { setIsOpen(false); setChoosing(null); setNotice(null) }
    }
    // Capture, so Escape closes the picker and reaches nothing on the canvas.
    function closeOnEscape(event: KeyboardEvent) {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      if (choosing) { setChoosing(null); setNotice(null); setBlocked(false); return }
      close()
    }
    document.addEventListener('pointerdown', closeOutside, true)
    document.addEventListener('keydown', closeOnEscape, true)
    return () => {
      document.removeEventListener('pointerdown', closeOutside, true)
      document.removeEventListener('keydown', closeOnEscape, true)
    }
  }, [isOpen, choosing])

  // Worked out while the picker is open, from the board as it is (refreshed on each open and choice).
  const inputs = useMemo(() => (isOpen ? readInputs() : null), [isOpen, tick, readInputs]) // eslint-disable-line react-hooks/exhaustive-deps
  if (available.length === 0) return null

  const finish = (outcome: ArrangementOutcome) => {
    if (outcome.ok) { close(false); return }
    // These are already said by the app's own warning (canvas paused, change
    // contained): the picker steps aside rather than say it twice.
    if (outcome.reason === 'canvas-unsafe' || outcome.reason === 'contained' || outcome.reason === 'unsafe') { close(false); return }
    setNotice(layoutOutcomeMessage(outcome.reason))
    setTick((n) => n + 1)
  }

  const choose = (definition: LayoutPresetDefinition) => {
    setNotice(null)
    const fresh = readInputs()
    if (!fresh) return
    // Assessed again from the board as it is now, not as the card was drawn.
    const state = cardState(fresh, definition)!
    if (state.kind === 'unavailable') { setNotice(layoutOutcomeMessage(state.reason)); setTick((n) => n + 1); return }
    if (state.kind === 'choose') { setChoosing({ definition, pending: openPendingLayout(fresh, definition) }); setTick((n) => n + 1); return }
    finish(apply(definition, state.match.assignment))
  }

  const applyChoices = () => {
    if (!choosing) return
    const fresh = readInputs()
    if (!fresh) return
    // Checked against the board as it is now. Anything changed since the
    // chooser opened is said, and the person applies again: a different
    // assignment is never applied straight away.
    const outcome = settlePendingLayout(fresh, choosing.definition, choosing.pending)
    if (outcome.status === 'incomplete') return
    if (outcome.status === 'other-board') { close(false); return }
    if (outcome.status === 'changed') {
      setChoosing({ ...choosing, pending: outcome.pending })
      setNotice(outcome.blocked ? layoutOutcomeMessage(outcome.blocked) : changeNotice(outcome.changes, describePanel))
      setBlocked(outcome.blocked !== null)
      setTick((n) => n + 1)
      return
    }
    finish(apply(choosing.definition, outcome.assignment))
  }

  // The slots to choose, with their candidates from the board as it is now.
  const asking = choosing && inputs
    ? choosing.pending.asking.map((type) => ({ type, candidates: pendingCandidates(inputs, choosing.definition, choosing.pending, type) }))
    : []
  const allChosen = asking.every(({ type, candidates }) => {
    const chosen = choosing?.pending.chosen[type]
    return chosen !== undefined && candidates.includes(chosen)
  })
  // The rest of the layout, said once so the person knows what Apply will do.
  const included = choosing
    ? choosing.definition.slots.filter((slot) => !choosing.pending.asking.includes(slot.type)).map((slot) => {
      const panelId = choosing.pending.resolved[slot.type]
      return panelId ? `${SLOT_NAMES[slot.type]}: ${describePanel(panelId).label}` : `${SLOT_NAMES[slot.type]}: empty`
    })
    : []

  return (
    <div ref={rootRef} className="layout-picker-root" onClick={(event) => event.stopPropagation()}
      onMouseDown={(event) => event.stopPropagation()} onPointerDown={(event) => event.stopPropagation()}>
      <button ref={triggerRef} type="button" className="app-chrome-control app-chrome-layouts-control"
        aria-label="Layouts" title="Arrange the panels in a layout" aria-haspopup="dialog" aria-expanded={isOpen}
        disabled={disabled} onClick={() => (isOpen ? close() : (setIsOpen(true), setTick((n) => n + 1)))}>
        <LayoutTemplate size={16} aria-hidden="true" />
        <span className="app-chrome-layouts-label">Layouts</span>
        <ChevronDown className="app-chrome-panel-add-chevron" size={14} aria-hidden="true" />
      </button>
      {isOpen ? (
        <div ref={panelRef} className="layout-picker" style={shift ? { left: shift } : undefined} role="dialog" aria-label={choosing ? 'Choose panels for the layout' : 'Layouts'}>
          {choosing ? (
            <div className="layout-chooser">
              <p className="layout-picker-title">{VARIANT_NAMES[choosing.definition.variant]} · {choosing.definition.aspectRatio}</p>
              {asking.map(({ type, candidates }, slotIndex) => {
                const labels = distinctLabels(candidates.map((panelId) => describePanel(panelId).label), SLOT_NAMES[type])
                return (
                  <fieldset key={type} className="layout-chooser-slot">
                    <legend>Choose {SLOT_NAMES[type]}</legend>
                    {candidates.map((panelId, index) => (
                      <label key={panelId} className="layout-chooser-option">
                        <input type="radio" name={`layout-choice-${type}`} value={panelId} {...(slotIndex === 0 && index === 0 ? { 'data-autofocus': true } : {})}
                          checked={choosing.pending.chosen[type] === panelId}
                          onChange={() => { setBlocked(false); setChoosing({ ...choosing, pending: { ...choosing.pending, chosen: { ...choosing.pending.chosen, [type]: panelId } } }) }} />
                        <span className="layout-chooser-label">{labels[index]}</span>
                        <span className="layout-chooser-visibility">{describePanel(panelId).visible ? 'Shown' : 'Hidden'}</span>
                      </label>
                    ))}
                  </fieldset>
                )
              })}
              {included.length ? <p className="layout-chooser-included">{included.join(' · ')}</p> : null}
              {notice ? <p className="layout-picker-notice" role="status">{notice}</p> : null}
              <div className="layout-chooser-actions">
                <button type="button" className="app-chrome-control" onClick={() => { setChoosing(null); setNotice(null); setBlocked(false) }}>Cancel</button>
                <button type="button" className="app-chrome-control layout-chooser-apply" disabled={!allChosen || blocked} onClick={applyChoices}>Apply layout</button>
              </div>
            </div>
          ) : (
            <>
              <div className="layout-picker-head">
                <p className="layout-picker-title" id="layout-picker-title">Layouts</p>
                {ratios.length > 1 ? (
                  <div className="layout-ratio" role="radiogroup" aria-label="Aspect ratio">
                    {ratios.map((r) => (
                      <button key={r} type="button" role="radio" aria-checked={shownRatio === r} className="layout-ratio-option"
                        {...(shownRatio === r ? { 'data-autofocus': true } : {})}
                        onClick={() => setRatio(r)}>{r}</button>
                    ))}
                  </div>
                ) : null}
              </div>
              {FAMILIES.map(({ family, title }) => {
                const entries = available.filter((entry) => entry.family === family && entry.aspectRatio === shownRatio)
                if (!entries.length) return null
                return (
                  <section key={family} className="layout-family" aria-label={title}>
                    <h3 className="layout-family-title">{title}</h3>
                    <div className="layout-cards">
                      {entries.map((entry) => {
                        const state = cardState(inputs, entry)
                        const detail = state ? secondaryText(state) : null
                        const unavailable = state?.kind === 'unavailable'
                        const name = `${VARIANT_NAMES[entry.variant]} layout, ${title}, ${entry.aspectRatio}${entry.status === 'draft' ? ', draft' : ''}${detail ? `. ${detail}` : ''}`
                        return (
                          <button key={entry.id} type="button" className={`layout-card${unavailable ? ' is-unavailable' : ''}`} aria-label={name}
                            aria-disabled={unavailable || undefined} title={detail ?? undefined}
                            onClick={() => { if (!unavailable) choose(entry) }}>
                            <LayoutThumbnail definition={entry} empty={state ? emptySlots(state.match) : new Set()} />
                            <span className="layout-card-name">
                              {VARIANT_NAMES[entry.variant]}
                              {entry.status === 'draft' ? <span className="layout-card-draft">Draft</span> : null}
                            </span>
                            {detail ? <span className="layout-card-detail">{detail}</span> : null}
                          </button>
                        )
                      })}
                    </div>
                  </section>
                )
              })}
              {notice ? <p className="layout-picker-notice" role="status">{notice}</p> : null}
              <p className="layout-picker-footnote">Other panels are hidden, not deleted. Undo restores the previous arrangement.</p>
            </>
          )}
        </div>
      ) : null}
    </div>
  )
}
