import { useMemo, useState, type CSSProperties } from 'react'
import { useValue, type Editor } from 'tldraw'
import type { ArrangementAssignment, ArrangementDefinition, ArrangementOutcome, ArrangementPanelType } from './arrangement'
import { validateArrangementDefinition } from './arrangement'
import { getLayoutPresets, LAYOUT_ASPECT_RATIOS, LAYOUT_FAMILY_VARIANTS, type LayoutAspectRatio, type LayoutVariant } from './layoutCatalogue'
import { extractArrangement, extractedDefinitionJson } from './layoutExtraction'
import { readCommandInputs } from './presentationCommands'

/**
 * Layout authoring (Stage 2B), DEVELOPMENT BUILDS ONLY: loaded lazily behind
 * `import.meta.env.DEV` (App.tsx), so it is not in a production bundle.
 *
 * Extract: the layout the selected panels compose, read from their records
 * (layoutExtraction.ts). Reading only: nothing on the board changes.
 * Apply: a catalogue draft or the extracted layout, applied to the selected
 * panels through the production arrangement operation (applyArrangement) --
 * which hides every other panel on the board, in one undo step.
 *
 * A floating panel, not a modal: panels can be selected on the canvas while
 * it is open.
 */

interface Props {
  editor: Editor
  applyArrangement(definition: ArrangementDefinition, assignment: ArrangementAssignment): ArrangementOutcome
  onClose(): void
}

const panelStyle: CSSProperties = {
  position: 'fixed', top: 72, right: 16, zIndex: 1000, width: 420, maxHeight: 'calc(100vh - 96px)', overflow: 'auto',
  padding: 16, borderRadius: 10, background: '#151515', color: '#eee', border: '1px solid #444', font: '13px/1.45 system-ui, sans-serif',
  boxShadow: '0 8px 28px rgba(0,0,0,.45)',
}
const sectionStyle: CSSProperties = { borderTop: '1px solid #333', marginTop: 12, paddingTop: 12 }
const buttonStyle: CSSProperties = { marginRight: 8, marginTop: 6, padding: '4px 10px', background: '#2a2a2a', color: '#eee', border: '1px solid #555', borderRadius: 6, cursor: 'pointer' }
const slotColours: Record<ArrangementPanelType, string> = { slideshow: '#4a7bd0', notes: '#c9a227', spotify: '#2f9e63' }
const slotNames: Record<ArrangementPanelType, string> = { slideshow: 'Images', notes: 'Writing', spotify: 'Music' }
const stop = (event: { stopPropagation(): void }) => event.stopPropagation()

/** A schematic of the slots, drawn from the same rectangles. Illustration only. */
function Preview({ reference, slots }: { reference: { w: number; h: number }; slots: readonly { type: ArrangementPanelType; x: number; y: number; w: number; h: number }[] }) {
  return (
    <svg role="img" aria-label="Layout preview" viewBox={`0 0 ${reference.w} ${reference.h}`} style={{ width: '100%', maxHeight: 220, background: '#0b0b0b', border: '1px dashed #555' }}>
      {slots.map((slot) => (
        <g key={slot.type}>
          <rect x={slot.x} y={slot.y} width={slot.w} height={slot.h} fill={slotColours[slot.type]} fillOpacity={0.55} stroke={slotColours[slot.type]} strokeWidth={Math.max(reference.w, reference.h) / 300} />
          <text x={slot.x + slot.w / 2} y={slot.y + slot.h / 2} fill="#fff" fontSize={Math.max(reference.w, reference.h) / 22} textAnchor="middle" dominantBaseline="middle">{slotNames[slot.type]}</text>
        </g>
      ))}
    </svg>
  )
}

export default function LayoutAuthoringDialog({ editor, applyArrangement, onClose }: Props) {
  const [variant, setVariant] = useState<LayoutVariant | ''>('')
  const [aspectRatio, setAspectRatio] = useState<LayoutAspectRatio | ''>('')
  const [draftId, setDraftId] = useState(getLayoutPresets()[0].id)
  const [notice, setNotice] = useState<string | null>(null)
  // A layout kept to apply later (an extraction, or JSON pasted in): the panels can then be moved before applying it.
  const [kept, setKept] = useState('')

  // Reads only: the selection and the records, as they are now.
  const selectedIds = useValue('layout authoring selection', () => editor.getSelectedShapeIds(), [editor])
  const inputs = useValue('layout authoring records', () => readCommandInputs(editor), [editor])
  const selected = useMemo(() => inputs.panels.filter((panel) => selectedIds.includes(panel.shapeId)), [inputs, selectedIds])
  const facts = inputs.facts.status === 'valid' ? inputs.facts.state : {}
  const extraction = useMemo(
    () => extractArrangement(selected, facts, { variant: variant || undefined, aspectRatio: aspectRatio || undefined }),
    [selected, facts, variant, aspectRatio],
  )
  const json = extraction.status === 'extracted' ? extractedDefinitionJson(extraction) : null
  const familyVariants = extraction.status === 'extracted' ? LAYOUT_FAMILY_VARIANTS[extraction.family] : []

  // The explicit assignment the selection makes for a definition: one selected panel per slot type, never a guess.
  const assignmentFor = (definition: ArrangementDefinition): ArrangementAssignment | string => {
    const assignment: Partial<Record<ArrangementPanelType, string>> = {}
    for (const slot of definition.slots) {
      const matches = selected.filter((panel) => panel.type === slot.type)
      if (matches.length > 1) return `More than one ${slotNames[slot.type]} panel is selected: select one.`
      if (matches.length === 1) assignment[slot.type] = matches[0].panelId
    }
    if (Object.keys(assignment).length === 0) return 'Select the panels to arrange first.'
    return assignment
  }
  const apply = (definition: ArrangementDefinition) => {
    const assignment = assignmentFor(definition)
    if (typeof assignment === 'string') { setNotice(assignment); return }
    const outcome = applyArrangement(definition, assignment)
    setNotice(outcome.ok ? `Applied (${outcome.reason}). One undo takes it back.` : `Not applied: ${outcome.reason}${outcome.detail ? ` (${outcome.detail})` : ''}${outcome.panelIds ? ` — ${outcome.panelIds.join(', ')}` : ''}.`)
  }
  // A separate camera operation, for looking at the result: never part of an arrangement.
  const fitView = () => {
    const bounds = editor.getSelectionPageBounds()
    if (bounds) editor.zoomToBounds(bounds, { inset: 48 })
  }
  const copy = async () => {
    if (!json) return
    await navigator.clipboard?.writeText(json).then(() => setNotice('Copied the layout JSON.'), () => setNotice('Copy failed: select the JSON and copy it.'))
  }
  const download = () => {
    if (!json || extraction.status !== 'extracted') return
    const url = URL.createObjectURL(new Blob([json], { type: 'application/json' }))
    const link = document.createElement('a')
    link.href = url
    link.download = `${JSON.parse(json).id}.layout.json`
    link.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }

  const draft = getLayoutPresets().find((entry) => entry.id === draftId)!
  return (
    <section role="dialog" aria-label="Layout authoring" style={panelStyle} onPointerDown={stop} onMouseDown={stop} onClick={stop} onKeyDown={stop} onWheel={stop}>
      <header style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <strong>Layout authoring (development)</strong>
        <button type="button" style={buttonStyle} aria-label="Close layout authoring" onClick={onClose}>Close</button>
      </header>
      <p style={{ color: '#aaa', margin: '6px 0 0' }}>Select the panels of one layout on the canvas: one Images, Writing and/or Music panel, shown, upright, ungrouped, and not in full screen, focus view or with Music's search put away.</p>

      <div style={sectionStyle}>
        <strong>Extract from the selection</strong>
        <p data-testid="layout-selected">Selected: {selected.length ? selected.map((panel) => slotNames[panel.type as ArrangementPanelType] ?? panel.type).join(', ') : 'nothing'}</p>
        {extraction.status === 'rejected' ? (
          <p role="status" data-testid="layout-extraction-problem" style={{ color: '#f2a65a' }}>Cannot extract: {extraction.reason}{extraction.panelIds ? ` (${extraction.panelIds.length} panel${extraction.panelIds.length > 1 ? 's' : ''})` : ''}.</p>
        ) : (
          <>
            <p>Family: <strong data-testid="layout-family">{extraction.family}</strong></p>
            <label>Variant{' '}
              <select aria-label="Variant" value={variant} onChange={(event) => setVariant(event.target.value as LayoutVariant | '')}>
                <option value="">choose…</option>
                {familyVariants.map((v) => <option key={v} value={v}>{v}</option>)}
              </select>
            </label>{' '}
            <label>Aspect ratio{' '}
              <select aria-label="Aspect ratio" value={aspectRatio} onChange={(event) => setAspectRatio(event.target.value as LayoutAspectRatio | '')}>
                <option value="">choose…</option>
                {Object.keys(LAYOUT_ASPECT_RATIOS).map((r) => <option key={r} value={r}>{r}</option>)}
              </select>
            </label>
            <p data-testid="layout-reference">Reference: {extraction.reference.w} × {extraction.reference.h} (ratio {extraction.measuredRatio.toFixed(4)}{extraction.ratioDifference !== null ? `, ${extraction.ratioDifference === 0 ? 'exactly' : `${(extraction.ratioDifference * 100).toFixed(2)}% from`} ${extraction.aspectRatio}` : ''})</p>
            <ul style={{ paddingLeft: 18, margin: '4px 0' }}>
              {extraction.slots.map((slot) => <li key={slot.type}>{slotNames[slot.type]}: x {slot.x}, y {slot.y}, w {slot.w}, h {slot.h}</li>)}
            </ul>
            <p data-testid="layout-validation">Validation: {extraction.validation ?? 'valid'}{extraction.catalogueReady ? ' — ready for the catalogue' : ''}</p>
            {extraction.warnings.map((warning) => <p key={warning} style={{ color: '#f2a65a', margin: '2px 0' }}>{warning}</p>)}
            <Preview reference={extraction.reference} slots={extraction.slots} />
            <textarea aria-label="Layout JSON" readOnly value={json ?? ''} rows={10} style={{ width: '100%', marginTop: 8, background: '#0b0b0b', color: '#ddd', font: '12px monospace' }} />
            <button type="button" style={buttonStyle} onClick={() => void copy()}>Copy JSON</button>
            <button type="button" style={buttonStyle} onClick={download}>Download JSON</button>
            <button type="button" style={buttonStyle} onClick={() => { setKept(json ?? ''); setNotice('Kept: move the panels if you like, then apply it below.') }}>Keep to apply</button>
          </>
        )}
      </div>

      <div style={sectionStyle}>
        <strong>Apply a kept or pasted layout</strong>
        <textarea aria-label="Layout to apply" value={kept} onChange={(event) => setKept(event.target.value)} rows={5} placeholder="Keep an extraction above, or paste layout JSON" style={{ width: '100%', background: '#0b0b0b', color: '#ddd', font: '12px monospace' }} />
        <button type="button" style={buttonStyle} disabled={!kept.trim()} onClick={() => {
          let definition: ArrangementDefinition
          try { definition = JSON.parse(kept) } catch { setNotice('That is not JSON.'); return }
          const problem = validateArrangementDefinition(definition)
          if (problem) { setNotice(`Not a valid layout: ${problem.detail}.`); return }
          apply(definition)
        }}>Apply kept layout to selection</button>
      </div>

      <div style={sectionStyle}>
        <strong>Apply a catalogue draft</strong>
        <p style={{ color: '#f2a65a', margin: '4px 0' }}>Applying arranges the selected panels and hides every other panel on this board, as one undo step. Use a disposable board.</p>
        <select aria-label="Catalogue draft" value={draftId} onChange={(event) => setDraftId(event.target.value)} style={{ width: '100%' }}>
          {getLayoutPresets().map((entry) => <option key={entry.id} value={entry.id}>{entry.id} ({entry.status})</option>)}
        </select>
        <Preview reference={draft.reference} slots={draft.slots} />
        <button type="button" style={buttonStyle} onClick={() => apply(draft)}>Apply draft to selection</button>
        <button type="button" style={buttonStyle} onClick={fitView}>Fit view to selection (camera only)</button>
      </div>
      {notice ? <p role="status" data-testid="layout-notice" style={{ marginTop: 10 }}>{notice}</p> : null}
    </section>
  )
}
