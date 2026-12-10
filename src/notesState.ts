import { useCallback, useEffect, useRef, useState } from 'react'
import type { Note, NoteDocument, Panel, Board } from './types'
import { applyRecoveredNote, boardExists, createNoteRecord, deleteNote as deleteStoredNote, getNote, getNotes, updateNoteRecord } from './storage'
import { createId } from './utils'
import { SaveQueue } from './saveQueue'
import type { SaveStatusStore } from './saveStatus'
import { acknowledgeSuperseded, acknowledgeWrite, adoptLineage, emptyLineage, hasUncapturedEdits, recordEdit, takeCapture, type NoteLineage } from './noteLineage'
import { captureDelay, classifyNoteWriteFailure, isPermanentNoteWriteFailure, retryDelay } from './noteSaveSchedule'
import { committedIdentity, createRevision, createToken } from './noteRevision'
import { markRecoveryState, recoverNotes, recoveryCopiesFor, removeRecoveryCopy, replaceRecoveryCopy, WRITER_ID, type NoteRecoveryRecord, type RecoveryCaptureEvent } from './noteRecovery'
import { recoveryNotices } from './noteRecoveryNotices'
import { canChangeCanvas, canvasPausedMessage } from './canvasSafety'
import { BoardOperation } from './boardOperation'
import type { NotesEditorHandle } from './panels/NotesEditor'
import { markdownHeadingForText, noteTitleFromMarkdown } from './noteTitle'
import type { PanelsState } from './AppState'

/** A note's starting title and Markdown, when it does not start empty. */
export interface NoteOpening {
  title: string
  content: string
}

export interface NotesState {
  notes: Note[]
  error: string | null
  /**
   * A write in the note's Markdown -- the command surface's form. It makes
   * the Markdown the truth again, dropping any document written beside it.
   */
  setActiveNoteContent(content: string, panelId: string): void
  /**
   * A write from the editor, which holds the note as a structured document.
   * Only the document is taken here: deriving its Markdown costs tens of
   * milliseconds on a long note, far too much to spend on every keystroke,
   * so it is left until something asks -- a save, an export, the editor
   * going away. See `registerEditor`.
   */
  setActiveNoteDocument(document: NoteDocument, panelId: string, noteId: string): void
  /**
   * The panel's mounted editor: what offers the note's Markdown on demand
   * and what a rename edits. Registering null (as the editor goes) settles
   * the note's Markdown one last time, since nothing can derive it
   * afterwards.
   */
  registerEditor(panelId: string, editor: NotesEditorHandle | null, noteId: string): void
  /**
   * Renames a note by rewriting its first line, which is what names it.
   * For the command surface; the editor's own reading of that line comes
   * back through `setActiveNoteTitle` instead.
   */
  renameNote(title: string, panelId: string): void
  /** The note's Markdown, brought up to date first. */
  getNoteMarkdown(panelId: string): string
  /**
   * The panel a note is open in, when that is not this one.
   *
   * A note is written by one panel at a time. Each editor takes the note as
   * it mounts and owns it from then on, so two panels on the same note each
   * hold their own copy of it and whichever is typed in last writes the
   * whole thing over the other -- silently, and with no way back. Rather
   * than make one document two panels can share, which is a different piece
   * of work altogether, the second panel does not open it.
   */
  noteOpenElsewhere(noteId: string, panelId: string): string | null
  setActiveNoteTitle(title: string, panelId: string, noteId: string): void
  /** A blank note, or one opened from a Markdown file the reader chose. */
  createNote(panelId: string, opening?: NoteOpening): Promise<void>
  selectNote(id: string, panelId: string): Promise<void>
  /**
   * `discarding` is the recovery captures the person was told this deletion
   * discards (P2F); only those, and this page's own, are removed. Without it,
   * the captures there are when the deletion starts.
   */
  deleteNote(id: string, panelId: string, discarding?: readonly string[]): Promise<void>
  flush(): Promise<void>
  /**
   * `flush`, then keeps unsaved writing that could not be saved as a recovery
   * copy, and rejects (changing nothing) when it cannot. For opening, creating
   * or importing another board, which would otherwise clear that writing.
   */
  flushBeforeLeavingBoard(): Promise<void>
}

export function useNotesState(board: Board | null, panels: PanelsState, operation: BoardOperation, saveStatus: SaveStatusStore): NotesState {
  const [notes, setNotes] = useState<Note[]>([])
  const [error, setError] = useState<string | null>(null)
  // Notes report into the same status as the board, or the toolbar would say
  // "Saved" over a failed note. The notes work out their own state (P2):
  // writing waiting for its save is `pending` from the first edit, not only
  // once it reaches the queue, and an older write finishing never shows
  // "Saved" while newer writing is still unsaved.
  const [writes] = useState(() => {
    const source = saveStatus.source()
    const flags = { queueBusy: false, queueFailed: false, retryAttempt: 0, retryTimer: null as number | null }
    const refresh = () => {
      const states = [...notesPanelRuntimeStates.values()]
      const failed = flags.queueFailed || states.some((state) => state.rejected !== null && state.dirty)
      const pending = states.some((state) => state.activeNote !== null && state.dirty && state.rejected === null)
      source.set(failed ? 'failed' : pending ? 'pending' : flags.queueBusy ? 'saving' : 'saved')
    }
    return { flags, refresh }
  })
  const [saveQueue] = useState(() => new SaveQueue(
    (caught) => {
      writes.flags.queueFailed = true
      const failure = classifyNoteWriteFailure(caught)
      setError(failure === 'quota'
        ? 'This browser is out of space, so your latest writing has not been saved. Keep this tab open, free some space, and use Retry save.'
        : 'Could not save your note. Keep this tab open and try again.')
      // Bounded automatic retry: a few attempts at growing intervals, then it
      // waits for Retry save, a flush or the next edit (P2).
      if (writes.flags.retryTimer !== null) window.clearTimeout(writes.flags.retryTimer)
      writes.flags.retryAttempt += 1
      const delay = retryDelay(writes.flags.retryAttempt)
      writes.flags.retryTimer = delay === null ? null : window.setTimeout(() => {
        writes.flags.retryTimer = null
        void saveQueue.flush().catch(() => {})
      }, delay)
      writes.refresh()
    },
    (busy) => { writes.flags.queueBusy = busy; writes.refresh() },
  ))
  const panelsRef = useRef(panels)
  panelsRef.current = panels
  // Which board `notes` actually holds loaded notes for. A board switch
  // updates panels synchronously (tldraw's own store) but notes only once
  // this hook's async load effect below finishes, so between those two
  // points panelId can already name the new board while `notes` still
  // holds the old one's. Set only at the board load() actually replaces
  // `notes` with real data for `boardId` - never for the board a switch
  // is merely heading towards.
  const notesLoadedForRef = useRef('')
  const runNoteOperation = useCallback((work: () => Promise<void>) => {
    // Creating, opening or deleting a note records which note a panel shows,
    // and a stopped canvas (see canvasSafety.ts) cannot record it: the note
    // would be made but never shown. Writing in the open note carries on.
    if (!canChangeCanvas()) {
      setError(canvasPausedMessage())
      return Promise.reject(new Error(canvasPausedMessage()))
    }
    return operation.run(work).catch((caught) => {
      setError(caught instanceof Error ? caught.message : 'Could not finish the note operation. Your unsaved draft has been kept.')
      throw caught
    })
  }, [operation])

  /**
   * Brings the note's Markdown up to date with its document, if an editor
   * is there to derive it. Called before anything reads or stores the
   * Markdown, which is the only work the typing path defers.
   */
  const settleMarkdown = useCallback((panelId: string): Note | null => {
    const state = getNotesPanelRuntimeState(panelId)
    const current = state.activeNote
    if (!current) return null
    if (!state.markdownStale || !state.editor || state.editor.noteId !== current.id) return current
    const next: Note = { ...current, content: state.editor.handle.getMarkdown(), updatedAt: Date.now() }
    state.markdownStale = false
    state.activeNote = next
    setNotes((currentNotes) => currentNotes.map((note) => note.id === next.id ? next : note))
    return next
  }, [])

  const persistPanelNote = useCallback(async (panelId: string) => {
    const state = getNotesPanelRuntimeState(panelId)
    // The Markdown is derived here rather than on the typing path, so what
    // is written is always the note as it stands now.
    const note = settleMarkdown(panelId)
    if (note && note.id === state.noteId && hasUncapturedEdits(state)) {
      // An immutable capture, written as a fresh revision: the version a
      // recovery copy may later be applied over (noteLineage.ts).
      const revision = createRevision(note.content)
      const { generation } = takeCapture(state, revision)
      const snapshot: Note = { ...note, revision }
      const origin = { writerId: WRITER_ID, lineageId: state.lineageId, generation }
      // Each panel's draft needs its own acknowledgement, even when two
      // panels refer to the same note. Coalescing by note id loses one ack.
      saveQueue.enqueue(`${panelId}:${note.id}`, async () => {
        let outcome: Awaited<ReturnType<typeof updateNoteRecord>>
        try {
          // An update, never a creation: a note or board deleted elsewhere stays deleted.
          outcome = await updateNoteRecord(snapshot, origin)
        } catch (caught) {
          const failure = classifyNoteWriteFailure(caught)
          if (!isPermanentNoteWriteFailure(failure)) throw caught
          // Nothing can save this note any more; trying again cannot help. The
          // writing stays in the editor for the person to copy, and in a
          // recovery copy if the page is left (kept for retrieval, never applied).
          if (state.noteId === snapshot.id) {
            state.rejected = failure as NoteLineage['rejected']
            if (state.saveTimer !== null) { window.clearTimeout(state.saveTimer); state.saveTimer = null }
          }
          setError(caught instanceof Error ? caught.message : 'This note can no longer be saved.')
          writes.refresh()
          return
        }
        // Superseded: another page already put back later writing of this same
        // editing from its recovery copy (P2F). This older save is not written;
        // what is committed is this lineage's own newer writing.
        const { removeRecovery } = outcome.status === 'superseded'
          ? acknowledgeSuperseded(state, { noteId: snapshot.id, revision, committedRevision: committedIdentity(outcome.note), recoveredGeneration: outcome.note.recoveredFrom!.generation })
          : acknowledgeWrite(state, { noteId: snapshot.id, revision, generation })
        if (removeRecovery) removeRecoveryCopy(removeRecovery)
        writes.flags.queueFailed = false
        writes.flags.retryAttempt = 0
        if (writes.flags.retryTimer !== null) { window.clearTimeout(writes.flags.retryTimer); writes.flags.retryTimer = null }
        setError(null)
        writes.refresh()
      })
    }
    await saveQueue.flush()
  }, [saveQueue, settleMarkdown, writes])

  const flush = useCallback(async (panelId?: string) => {
    const panelIds = panelId
      ? [panelId]
      : [...notesPanelRuntimeStates.keys()]
    await Promise.all(panelIds.map(async (id) => {
      const state = getNotesPanelRuntimeState(id)
      if (state.saveTimer !== null) {
        window.clearTimeout(state.saveTimer)
        state.saveTimer = null
      }
      await persistPanelNote(id)
    }))
  }, [persistPanelNote])

  /**
   * Writes a recovery capture of every note with writing not yet confirmed
   * saved, synchronously, as the page is hidden or left (P2). Every Writing
   * panel's note is considered, whether or not its editor is mounted, and
   * whatever the queue holds for it: queued or in flight is not committed.
   * One capture failing never stops the others.
   *
   * Each capture is a new, immutable record under its own key (P2F). The
   * page's previous capture of the same note is removed only once the new one
   * is stored, so a refused write leaves the earlier capture in place.
   */
  const captureRecovery = useCallback((event: RecoveryCaptureEvent): number => {
    let failed = 0
    for (const [panelId, state] of notesPanelRuntimeStates) {
      if (!state.activeNote || !state.dirty || state.noteId !== state.activeNote.id) continue
      // Nothing new since this page's last capture: it stands, whatever event
      // it was taken at (recovery never depends on which).
      if (state.recovery && state.recovery.generation === state.generation) continue
      let note: Note | null
      try {
        note = settleMarkdown(panelId)
      } catch {
        failed++
        continue
      }
      if (!note) continue
      const record: NoteRecoveryRecord = {
        version: 2,
        captureId: createToken('capture'),
        writerId: WRITER_ID,
        lineageId: state.lineageId,
        boardId: note.boardId,
        noteId: note.id,
        baseRevision: state.committedRevision ?? '',
        pendingRevisions: [...state.pendingRevisions],
        generation: state.generation,
        capturedAt: Date.now(),
        capturedOn: event,
        title: note.title,
        markdown: note.content,
      }
      // The new capture replaces this page's previous one only once it is stored (noteRecovery.ts).
      const key = replaceRecoveryCopy(record, state.recovery?.key ?? null)
      if (key === null) { failed++; continue }
      state.recovery = { key, generation: state.generation }
    }
    // Only while the page is still here (hidden, not left) can it say so.
    if (failed && event === 'hidden') recoveryNotices.warn('Your latest writing could not be copied for recovery in this browser, so leaving the page now could lose it. It is still being saved normally.')
    return failed
  }, [settleMarkdown])

  /**
   * Keeps writing that could not be saved (refused for good, its note deleted
   * in another tab) as a recovery copy before the page replaces it, and stops
   * the change when the copy cannot be made, as when the browser's storage is
   * full or refuses it. Unlike leaving the page, a change of note or board can
   * be refused: the draft is then still in the editor, to copy out. Writing
   * that was saved is not dirty and is not captured.
   */
  const keepUnsavedWriting = useCallback(() => {
    if (captureRecovery('pagehide') > 0) {
      throw new Error('Your latest writing could not be kept for recovery in this browser, so nothing was changed. Copy it out of the note first, then try again.')
    }
  }, [captureRecovery])

  const flushBeforeLeavingBoard = useCallback(async () => {
    await flush()
    keepUnsavedWriting()
  }, [flush, keepUnsavedWriting])

  // The loading boundary is the board, once the canvas has restored it:
  // which note each Notes panel shows is read from the panels then.
  const loadKey = panels.isReady ? board?.id ?? '' : ''
  useEffect(() => {
    let cancelled = false
    const boardId = loadKey
    const notePanels = panelsRef.current.all.filter((panel): panel is Panel<'notes'> => panel.type === 'notes')

    async function load() {
      await flush()
      if (cancelled) return
      // The writing of a note whose saves were refused for good (deleted in
      // another tab) is still only in the editor: flush() ends without it
      // having been saved. Clearing the panels below would lose it, and a
      // capture is otherwise taken only as the page is hidden or left, which
      // opening another board is not. Take it now, as when leaving; it is
      // offered back as writing of a deleted note, never applied (P2).
      if (captureRecovery('pagehide') > 0) recoveryNotices.warn('Your latest writing could not be copied for recovery in this browser before the board changed, so it may be lost.')
      for (const state of notesPanelRuntimeStates.values()) {
        state.activeNote = null
        state.markdownStale = false
        if (state.saveTimer !== null) window.clearTimeout(state.saveTimer)
        state.saveTimer = null
        adoptLineage(state, null)
      }
      writes.refresh()
      setNotes([])
      if (!boardId) return
      // Writing left unsaved by an earlier visit is put back first, before
      // any note is opened for editing here (P2, noteRecovery.ts).
      await startupRecovery()
      if (cancelled) return
      const storedNotes = await getNotes(boardId)
      if (cancelled) return
      // A board with no notes yet (freshly created, or its last note just
      // removed) opens with a blank note already active, rather than
      // making the writer click through an empty state to start one.
      if (storedNotes.length === 0 && notePanels.length > 0) {
        const now = Date.now()
        // No name: a note is named by its first line, and nothing has been
        // written at the top of this one yet. Every list that shows it says
        // "Untitled note" in place of the empty name.
        const blank: Note = { id: createId('note'), boardId, title: '', content: '', createdAt: now, updatedAt: now, revision: createRevision('') }
        await createNoteRecord(blank)
        if (cancelled) return
        setNotes([blank])
        notesLoadedForRef.current = boardId
        for (const panel of notePanels) {
          adoptNote(getNotesPanelRuntimeState(panel.id), blank)
          panelsRef.current.updateConfig<'notes'>(panel.id, { activeNoteId: blank.id })
        }
        return
      }
      const openedNotes = await Promise.all(storedNotes.map(withNameAsFirstLine))
      if (cancelled) return
      setNotes(openedNotes)
      notesLoadedForRef.current = boardId
      for (const panel of notePanels) {
        const selected = openedNotes.find((note) => note.id === panel.config.activeNoteId) ?? openedNotes[0] ?? null
        adoptNote(getNotesPanelRuntimeState(panel.id), selected)
      }
    }
    void load().catch((caught) => setError(caught instanceof Error ? caught.message : 'Could not load your notes.'))

    return () => {
      cancelled = true
      void flush().catch(() => {})
    }
  }, [captureRecovery, flush, loadKey, writes])

  // The note a panel edits follows the panel's configuration: a Notes panel
  // that arrives after the load (undo of a delete, a copy, a command) or
  // whose active note changes under it (undo of a selection) picks up the
  // note the shape names. Unsaved typing is never displaced.
  const noteSignature = panels.all
    .filter((panel): panel is Panel<'notes'> => panel.type === 'notes')
    .map((panel) => `${panel.id}=${panel.config.activeNoteId ?? ''}`)
    .join('|')
  useEffect(() => {
    if (!loadKey) return
    for (const panel of panelsRef.current.all) {
      if (panel.type !== 'notes') continue
      const state = getNotesPanelRuntimeState(panel.id)
      const wanted = panel.config.activeNoteId
      if ((state.activeNote?.id ?? null) === wanted || state.dirty) continue
      adoptNote(state, notes.find((note) => note.id === wanted) ?? null)
    }
  }, [loadKey, noteSignature, notes])

  /**
   * An accepted edit. The save is captured 250 ms after the latest edit, and
   * never later than 2 s after the first edit not yet captured, however
   * continuously the person types (noteSaveSchedule.ts). One timer per panel.
   */
  const scheduleSave = useCallback((panelId: string) => {
    const state = getNotesPanelRuntimeState(panelId)
    const now = Date.now()
    const unsavedSince = recordEdit(state, now)
    // A failed write gets a fresh set of automatic retries from new writing.
    if (writes.flags.queueFailed) writes.flags.retryAttempt = 0
    writes.refresh()
    if (state.rejected !== null) return
    if (state.saveTimer !== null) window.clearTimeout(state.saveTimer)
    state.saveTimer = window.setTimeout(() => {
      state.saveTimer = null
      void persistPanelNote(panelId).catch(() => {})
    }, captureDelay(now, unsavedSince))
  }, [persistPanelNote, writes])

  /**
   * Which panel owns a note: the one that opened it first, which is the one
   * with the lowest id, since an id carries the board it was made in.
   *
   * Deliberately not the first in `panels.all`: that is stacking order, and
   * it changes when a panel is brought to the front -- expanding one to full
   * screen does exactly that -- so the note would change hands for reasons
   * that have nothing to do with the note.
   */
  const noteOpenElsewhere = useCallback((noteId: string, panelId: string) => {
    let owner: string | null = null
    for (const panel of panels.all) {
      if (panel.type !== 'notes' || panel.config.activeNoteId !== noteId) continue
      if (owner === null || panel.id < owner) owner = panel.id
    }
    return owner === null || owner === panelId ? null : owner
  }, [panels])

  const createNote = useCallback((panelId: string, opening?: NoteOpening) => runNoteOperation(async () => {
    if (!board) return
    await flush(panelId)
    // Writing refused for good would be lost by starting another note: keep it first, or stop.
    keepUnsavedWriting()
    const now = Date.now()
    const openingTitle = opening ? noteTitleFromMarkdown(opening.content) : ''
    const fallbackHeading = opening && !openingTitle ? markdownHeadingForText(opening.title) : ''
    const content = fallbackHeading ? `${fallbackHeading}\n\n${opening!.content}` : opening?.content ?? ''
    const note: Note = {
      id: createId('note'),
      boardId: board.id,
      // The first line names the note. A file that starts with a text line
      // uses it; otherwise its file name is written in as a heading so the
      // stored name and the writing never begin life in disagreement.
      title: openingTitle || opening?.title.trim() || '',
      // A note opened from a file starts as its Markdown and no document:
      // the same road an older note takes, which the editor already reads.
      content,
      createdAt: now,
      updatedAt: now,
      revision: createRevision(content),
    }
    await createNoteRecord(note)
    const state = getNotesPanelRuntimeState(panelId)
    adoptNote(state, note)
    setNotes((current) => [note, ...current])
    panels.updateConfig<'notes'>(panelId, { activeNoteId: note.id })
  }), [panels, board, flush, keepUnsavedWriting, runNoteOperation])

  const selectNote = useCallback((id: string, panelId: string) => {
    // notesLoadedForRef, not just membership: right after a board switch,
    // panelId can already belong to the new board while `notes` still
    // holds the old one's, and an old note's id would otherwise be found
    // "valid" and get written onto the new board's panel.
    if (notesLoadedForRef.current !== loadKey) return Promise.resolve()
    const next = notes.find((note) => note.id === id)
    if (!next) return Promise.resolve()
    // Returns the operation's own promise rather than firing it and
    // forgetting: a caller through the command surface (canvasApi.ts) needs
    // its await to mean the selection has actually landed, and its
    // rejection to actually reach the caller.
    // Refused rather than allowed and then repaired: opening it here would
    // put two editors on one note, and the one that loses is the one whose
    // writing goes.
    if (noteOpenElsewhere(id, panelId)) {
      setError('That note is open in another Writing panel. Close it there, or make a copy of it here.')
      return Promise.reject(new Error('That note is open in another Writing panel.'))
    }
    return runNoteOperation(async () => {
      await flush(panelId)
      // Writing refused for good would be lost by replacing it: keep it first, or stop.
      keepUnsavedWriting()
      // Read again as committed: `notes` can hold Markdown settled from the
      // editor but not yet saved, which is not the version to edit from.
      adoptNote(getNotesPanelRuntimeState(panelId), (await getNote(next.id)) ?? next)
      panels.updateConfig<'notes'>(panelId, { activeNoteId: next.id })
    })
  }, [flush, keepUnsavedWriting, loadKey, noteOpenElsewhere, notes, panels, runNoteOperation])

  const deleteNote = useCallback((id: string, panelId: string, discarding?: readonly string[]) => runNoteOperation(async () => {
    // deleteStoredNote deletes by id alone, with no board to scope it to.
    // A stale or foreign id (retained across a board switch, say) must
    // never reach it: it would permanently delete a note out of whichever
    // board actually owns it, leaving that board's own panels pointing
    // at a note that no longer exists - the same failure this function's
    // own redirect loop below exists to prevent, reached through a
    // different door. Mirrors the same check selectNote already makes -
    // gated on notesLoadedForRef too, not just membership in `notes`: a
    // panelId can already belong to a board just switched into while
    // `notes` still holds the one just left, and a foreign note's id would
    // otherwise be found "valid" in that stale array.
    if (notesLoadedForRef.current !== loadKey || !notes.some((note) => note.id === id)) return
    // The deletion's boundary (P2F): the captures known now, or those the person was told about.
    const covered = discarding ?? recoveryCopiesFor({ noteId: id }).map((copy) => copy.key)
    await flush(panelId)
    await deleteStoredNote(id)
    // A deliberate deletion discards the recovered writing it covered, and this
    // page's own captures of the note. A capture another tab makes afterwards
    // is kept, retrievable, and never recreates the note.
    for (const key of covered) removeRecoveryCopy(key)
    for (const copy of recoveryCopiesFor({ noteId: id })) {
      if (copy.record?.writerId === WRITER_ID) removeRecoveryCopy(copy.key)
      // Kept (R2A): offered under Recovered writing now, not only after the next start-up.
      else markRecoveryState(copy.key, 'deleted-note')
    }
    recoveryNotices.refreshConflicts()
    const nextNotes = notes.filter((note) => note.id !== id)
    setNotes(nextNotes)
    const fallback = nextNotes[0] ?? null
    // Every Notes panel that showed the deleted note follows it, not only
    // the one the delete came through: a second panel left pointing at a
    // vanished note is a dangling reference an export cannot come back
    // from on import (see the archive validation in boardArchive.ts).
    for (const panel of panels.all) {
      if (panel.type !== 'notes' || panel.config.activeNoteId !== id) continue
      const state = getNotesPanelRuntimeState(panel.id)
      if (state.saveTimer !== null) {
        window.clearTimeout(state.saveTimer)
        state.saveTimer = null
      }
      adoptNote(state, fallback)
      panels.updateConfig<'notes'>(panel.id, { activeNoteId: fallback?.id ?? null })
    }
    writes.refresh()
  }), [flush, loadKey, notes, panels, runNoteOperation, writes])

  const setActiveNoteContent = useCallback((content: string, panelId: string) => {
    const state = getNotesPanelRuntimeState(panelId)
    const current = state.activeNote
    if (!current) return
    const { document: _dropped, ...rest } = current
    const next: Note = { ...rest, title: noteTitleFromMarkdown(content), content, updatedAt: Date.now() }
    state.activeNote = next
    state.markdownStale = false
    setNotes((currentNotes) => currentNotes.map((note) => note.id === next.id ? next : note))
    scheduleSave(panelId)
    // Markdown commands are document producers too. Keep the mounted editor
    // on the same truth immediately; otherwise its next keystroke serialises
    // the old document back over the command's content.
    if (state.editor?.noteId === next.id) state.editor.handle.setMarkdown(content)
  }, [scheduleSave])

  const setActiveNoteDocument = useCallback((document: NoteDocument, panelId: string, noteId: string) => {
    const state = getNotesPanelRuntimeState(panelId)
    const current = state.activeNote
    if (!current || current.id !== noteId) return
    // Kept off React state: like the Markdown, the document is read from the
    // note only when an editor opens it, and settling writes both back.
    state.activeNote = { ...current, document }
    state.markdownStale = true
    scheduleSave(panelId)
  }, [scheduleSave])

  const registerEditor = useCallback((panelId: string, editor: NotesEditorHandle | null, noteId: string) => {
    const state = getNotesPanelRuntimeState(panelId)
    if (editor) {
      // An async mount can finish after the panel has moved on. It must not
      // become the handle for the newly active note or report into it.
      if (state.activeNote?.id !== noteId) return
      state.editor = { noteId, handle: editor }
      // A rename that arrived while this editor was still mounting. Applied
      // only if it named the note this editor actually holds.
      const waiting = state.pendingRename
      if (waiting && waiting.noteId === noteId) {
        state.pendingRename = null
        editor.setTitle(waiting.title)
      }
      return
    }
    // A stale editor's teardown must not withdraw the current editor.
    if (state.editor?.noteId === noteId) {
      settleMarkdown(panelId)
      state.editor = null
    }
  }, [settleMarkdown])

  /**
   * Renames a note through the command surface, by writing the new name into
   * the first line -- which is what names a note.
   *
   * Not `setActiveNoteTitle`: that is fed *by* the editor's reading of the
   * first line, so a name written there alone survives until the next
   * keystroke and no longer. Worse, a note reloaded before that keystroke
   * looks like one whose name is missing from its writing, and is given the
   * requested name a second time as a heading above what it already said.
   *
   * Does nothing when the panel has no editor mounted, which is to say when
   * it is not showing the note being renamed.
   */
  const renameNote = useCallback((title: string, panelId: string) => {
    const state = getNotesPanelRuntimeState(panelId)
    const open = state.activeNote
    if (!open) return
    // Only this note's own editor. A panel just pointed at another note
    // still has the outgoing note's editor standing for a board, and
    // renaming through that would write this name into the note being left.
    if (state.editor && state.editor.noteId === open.id) {
      state.editor.handle.setTitle(title)
      return
    }
    // The editor mounts a board after the note is opened, and a command can
    // land inside that board -- a script renaming a note it has just made,
    // whose await returned before any editor existed. The rename waits for
    // the editor instead of being dropped on the floor while the command
    // reports success. Tied to the note it was meant for, so a rename cannot
    // come down on a different note opened in the meantime.
    state.pendingRename = { noteId: open.id, title }
  }, [])

  const getNoteMarkdown = useCallback((panelId: string) => {
    return settleMarkdown(panelId)?.content ?? ''
  }, [settleMarkdown])

  const setActiveNoteTitle = useCallback((title: string, panelId: string, noteId: string) => {
    const state = getNotesPanelRuntimeState(panelId)
    const current = state.activeNote
    if (!current || current.id !== noteId) return
    const next = { ...current, title, updatedAt: Date.now() }
    state.activeNote = next
    setNotes((currentNotes) => currentNotes.map((note) => note.id === next.id ? next : note))
    scheduleSave(panelId)
  }, [scheduleSave])

  useEffect(() => {
    const whenHidden = () => { if (document.visibilityState === 'hidden') captureRecovery('hidden') }
    const whenLeaving = () => captureRecovery('pagehide')
    document.addEventListener('visibilitychange', whenHidden)
    window.addEventListener('pagehide', whenLeaving)
    return () => {
      document.removeEventListener('visibilitychange', whenHidden)
      window.removeEventListener('pagehide', whenLeaving)
    }
  }, [captureRecovery])

  return { notes, error, setActiveNoteContent, setActiveNoteDocument, registerEditor, renameNote, getNoteMarkdown, noteOpenElsewhere, setActiveNoteTitle, createNote, selectNote, deleteNote, flush, flushBeforeLeavingBoard }
}

/**
 * Brings a note written when the title was a field of its own onto the
 * footing the writing panel now works on, where a note is named by its
 * first line: the name it was given is written in as a heading at the top,
 * so the note still answers to it and the writer still sees it.
 *
 * The stored document is dropped with it. That document was built from
 * content with no title line in it and is preferred over the Markdown on
 * load, so keeping it would mean the heading was written and then never
 * shown. With no document the editor reads the Markdown, and the first
 * edit writes a fresh document beside it.
 *
 * Idempotent: once the heading is there the first line already says the
 * name, and the note is handed back untouched on every later load.
 */
async function withNameAsFirstLine(note: Note): Promise<Note> {
  const stored = note.title.trim()
  // What the note will call itself the board it is opened. A first line
  // that starts a list or a quotation names nothing -- the editor puts an
  // empty line above it -- so the name is empty rather than that block's
  // words.
  const derived = noteTitleFromMarkdown(note.content)
  if (derived === stored) return note

  // The record is behind the writing rather than the other way about, so the
  // record is brought into line. That covers a note whose name was the
  // placeholder every unnamed note used to wear -- left alone, it would have
  // gone on saying "Untitled note" in the picker and in the name an export
  // saves under until some edit silently replaced it. A real stored name is
  // never discarded merely because the writing begins with a heading: that
  // is exactly how an older note with a separate title and a headed body was
  // represented, and preserving both is the safe migration.
  if (!stored || stored === 'Untitled note') {
    const adopted: Note = { ...note, title: derived, revision: createRevision(note.content) }
    return await updateIfStillThere(adopted, note)
  }

  const content = `${markdownHeadingForText(stored)}\n\n${note.content}`
  const named: Note = { ...note, content, document: undefined, revision: createRevision(content) }
  return await updateIfStillThere(named, note)
}

/** A migration write that finds the note gone (deleted in another tab) leaves it gone. */
async function updateIfStillThere(next: Note, previous: Note): Promise<Note> {
  try {
    await updateNoteRecord(next)
    return next
  } catch (caught) {
    if (isPermanentNoteWriteFailure(classifyNoteWriteFailure(caught))) return previous
    throw caught
  }
}

/** Opens a note in a panel's runtime state, starting a fresh editing lineage for it. */
function adoptNote(state: NotesPanelRuntimeState, note: Note | null) {
  if (state.saveTimer !== null) window.clearTimeout(state.saveTimer)
  state.saveTimer = null
  state.activeNote = note
  adoptLineage(state, note)
}

/**
 * Applies what earlier visits left unsaved, once per page, before notes are
 * opened. Conflicts are kept for the person (RecoveredWriting.tsx).
 */
let startupRecoveryRun: Promise<void> | null = null
function startupRecovery(): Promise<void> {
  startupRecoveryRun ??= recoverNotes({ storage: window.localStorage, boardExists, getNote, applyRecoveredNote })
    .then((result) => {
      if (result.applied.length) recoveryNotices.announceRecovered(result.applied.length)
      if (result.failed) recoveryNotices.announceRestoreFailed()
      recoveryNotices.refreshConflicts(result.conflicts > 0 || result.failed > 0)
    })
    .catch(() => { recoveryNotices.refreshConflicts(true) })
  return startupRecoveryRun
}

interface NotesPanelRuntimeState extends NoteLineage {
  activeNote: Note | null
  saveTimer: number | null
  /** The note's `content` is behind its `document` and must be derived again. */
  markdownStale: boolean
  /**
   * The panel's mounted editor and the note it holds. The note matters: for
   * a board after the panel is pointed at a different note, the editor
   * still standing here is the one for the note being left.
   */
  editor: { noteId: string, handle: NotesEditorHandle } | null
  /** A rename that arrived before the editor mounted, and the note it named. */
  pendingRename: { noteId: string; title: string } | null
}

const notesPanelRuntimeStates = new Map<string, NotesPanelRuntimeState>()

export function getNotesPanelRuntimeState(panelId: string): NotesPanelRuntimeState {
  const existing = notesPanelRuntimeStates.get(panelId)
  if (existing) return existing
  const created: NotesPanelRuntimeState = { ...emptyLineage(), activeNote: null, saveTimer: null, markdownStale: false, editor: null, pendingRename: null }
  notesPanelRuntimeStates.set(panelId, created)
  return created
}
