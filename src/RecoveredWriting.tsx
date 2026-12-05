import { useEffect, useState, useSyncExternalStore } from 'react'
import { LifeBuoy } from 'lucide-react'
import { useAppState } from './AppState'
import { removeRecoveryCopy, unresolvedRecoveryCopies, type RecoveryConflictReason, type StoredRecovery } from './noteRecovery'
import { recoveryNotices } from './noteRecoveryNotices'

/**
 * Recovered writing, for the person (P2): a short notice when unsaved writing
 * was put back, and, while any copy could not be applied safely, a toolbar
 * button that opens the kept copies to read, copy, download or discard. The
 * saved note is never replaced from here, and nothing is merged.
 */

const REASONS: Record<RecoveryConflictReason, string> = {
  changed: 'The note was saved with different writing after this copy was made, so the saved note was kept.',
  competing: 'More than one tab left unsaved writing in this note, so none of it was put back automatically.',
  'deleted-note': 'The note has been deleted, so this writing was not put back.',
  'deleted-board': 'The board has been deleted, so this writing was not put back.',
  unreadable: 'This copy could not be read, so it was not put back.',
}

const fileName = (title: string, readable: boolean) => `${(title.trim() || 'Recovered writing').replace(/[\\/:*?"<>|]+/g, ' ').slice(0, 80)}${readable ? '.md' : '.txt'}`

function download(text: string, name: string) {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/markdown;charset=utf-8' }))
  const link = document.createElement('a')
  link.href = url
  link.download = name
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export function RecoveredWriting() {
  const notices = useSyncExternalStore(recoveryNotices.subscribe, recoveryNotices.get)
  const [open, setOpen] = useState(false)

  // The notice that writing was put back says so once, then goes.
  useEffect(() => {
    if (!notices.recovered) return
    const timer = window.setTimeout(() => recoveryNotices.dismissRecovered(), 8000)
    return () => window.clearTimeout(timer)
  }, [notices.recovered])

  return (
    <>
      {notices.unresolved > 0 ? (
        <button type="button" className="app-chrome-control recovered-writing-button" onClick={() => { recoveryNotices.dismissConflictNotice(); setOpen(true) }}
          title="Writing kept from an earlier visit that could not be put back automatically">
          <LifeBuoy size={14} aria-hidden="true" />
          <span>Recovered writing</span>
        </button>
      ) : null}
      {notices.recovered > 0 ? (
        <div className="callback-toast recovered-writing-toast" role="status">
          Your recent writing has been recovered.
          <button type="button" className="recovered-writing-toast-close" aria-label="Dismiss" onClick={() => recoveryNotices.dismissRecovered()}>×</button>
        </div>
      ) : null}
      {notices.newConflict && !open && !notices.recovered ? (
        <div className="callback-toast recovered-writing-toast" role="status">
          Unsaved writing was recovered, but its note has changed since, so it was kept separately.
          <button type="button" onClick={() => { recoveryNotices.dismissConflictNotice(); setOpen(true) }}>View</button>
          <button type="button" className="recovered-writing-toast-close" aria-label="Dismiss" onClick={() => recoveryNotices.dismissConflictNotice()}>×</button>
        </div>
      ) : null}
      {notices.warning ? (
        <div className="callback-toast recovered-writing-toast" role="alert">
          {notices.warning}
          <button type="button" className="recovered-writing-toast-close" aria-label="Dismiss" onClick={() => recoveryNotices.dismissWarning()}>×</button>
        </div>
      ) : null}
      {open ? <RecoveredWritingDialog onClose={() => setOpen(false)} /> : null}
    </>
  )
}

function RecoveredWritingDialog({ onClose }: { onClose(): void }) {
  const { boards } = useAppState()
  const [copies, setCopies] = useState<StoredRecovery[]>(() => unresolvedRecoveryCopies())
  const [copied, setCopied] = useState<string | null>(null)
  const refresh = () => { setCopies(unresolvedRecoveryCopies()); recoveryNotices.refreshConflicts() }

  useEffect(() => {
    const close = (event: KeyboardEvent) => { if (event.key === 'Escape') { event.stopPropagation(); onClose() } }
    document.addEventListener('keydown', close, true)
    return () => document.removeEventListener('keydown', close, true)
  }, [onClose])

  return (
    <div className="help-about-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose() }}>
      <section className="help-about-dialog recovered-writing-dialog" role="dialog" aria-modal="true" aria-labelledby="recovered-writing-title">
        <div className="recovered-writing-head">
          <h2 id="recovered-writing-title">Recovered writing</h2>
          <button className="help-about-close" type="button" aria-label="Close recovered writing" onClick={onClose}>×</button>
        </div>
        <p className="recovered-writing-intro">Writing left unsaved in an earlier visit that could not be put back into its note. Your saved notes have not been changed. Copy or download what you need, then discard the copy.</p>
        {copies.length === 0 ? <p>Nothing is waiting here.</p> : null}
        {copies.map((copy) => {
          const record = copy.record
          const title = record?.title.trim() || 'Untitled note'
          const board = record ? boards.boards.find((summary) => summary.id === record.boardId)?.name : undefined
          const text = record ? record.markdown : copy.raw
          return (
            <article key={copy.key} className="recovered-writing-item" aria-label={`Recovered writing: ${title}`}>
              <h3>{title}</h3>
              <p className="recovered-writing-meta">
                {board ? `On the board "${board}". ` : ''}
                {record ? `Kept ${new Date(record.capturedAt).toLocaleString()}. ` : ''}
                {REASONS[record?.conflict?.reason ?? 'unreadable']}
              </p>
              <textarea readOnly value={text} aria-label={`Recovered text of ${title}`} rows={6} />
              <div className="recovered-writing-actions">
                <button type="button" className="app-chrome-control" onClick={() => {
                  void navigator.clipboard?.writeText(text).then(() => setCopied(copy.key), () => setCopied(null))
                }}>{copied === copy.key ? 'Copied' : 'Copy text'}</button>
                <button type="button" className="app-chrome-control" onClick={() => download(text, fileName(title, Boolean(record)))}>Download</button>
                <button type="button" className="app-chrome-control" onClick={() => {
                  if (!window.confirm(`Discard the recovered writing for "${title}"? This copy cannot be brought back.`)) return
                  removeRecoveryCopy(copy.key)
                  refresh()
                }}>Discard</button>
              </div>
            </article>
          )
        })}
      </section>
    </div>
  )
}
