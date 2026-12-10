import { createContext, type ReactNode, useContext, useMemo, useRef, useState } from 'react'
import { useValue, type Editor, type TLStoreSnapshot } from 'tldraw'
import type {
  CanvasCamera,
  Panel,
  PanelConfigs,
  PanelType,
  Board,
  BoardSummary,
} from './types'
import { downloadBoardArchive, duplicateBoard as duplicateStoredBoard, exportBoardArchive, importBoardArchive, importSharedBoardArchive } from './boardArchive'
import { getSharedBoardId } from './storage'
import { useAppearanceState, type AppearanceState } from './appearanceState'
import { nextDuplicateName } from './utils'
import { withRestoreWriteAccess } from './canvasRestore'
import { assertBoardsCanChange } from './canvasSafety'
import { getPanelDefinition } from './panelRegistry'
import {
  createPanelShape,
  getPanel as getPanelFromEditor,
  listPanels,
  setPanelFocusView as writePanelFocusView,
  setPanelVisible as writePanelVisible,
  updatePanelConfig as writePanelConfig,
  type PanelWriteOptions,
} from './panelStore'
import { useBoardState } from './boardState'
import type { SaveStatusStore } from './saveStatus'
import { getNotesPanelRuntimeState, useNotesState, type NotesState } from './notesState'
import { getSlideshowPanelRuntimeState, useSlideshowState, type SlideshowState } from './slideshowState'
import { useSpotifyState, type SpotifyState } from './spotifyState'

import { shareAsComposed } from './shareActivation'
import { recoveryCopiesFor, removeRecoveryCopy, WRITER_ID } from './noteRecovery'
import { recoveryNotices } from './noteRecoveryNotices'

/** Said to the person receiving a board when part of how it was presented could not be carried over. */
const PARTIAL_SHARED_PRESENTATION_NOTICE = 'Some of the way this board was shown could not be carried over, so a panel may need "Restore panel to default size". Everything on the board is here.'

/** Said when a copy or file could not undo every temporary panel size exactly. */
const INCOMPLETE_ORDINARY_NOTICE = 'A panel was shown full screen, in focus view or with its search put away, and its usual size could not be worked out. It keeps its current size in the copy; use "Restore panel to default size" there if it looks wrong.'

export type { NoteOpening } from './notesState'

interface BoardsState {
  isReady: boolean
  boards: BoardSummary[]
  activeBoard: Board | null
  error: string | null
  /** Whether the open board's changes have reached storage. Subscribe to it; it is not React state. */
  saveStatus: SaveStatusStore
  create(name: string): Promise<void>
  open(boardId: string): Promise<void>
  rename(name: string): Promise<void>
  /** Pins a theme to the active board; null returns it to the global theme. */
  setTheme(themeId: string | null): Promise<void>
  /**
   * `discarding` is the recovery captures the person was told this deletion
   * discards (P2F); only those, and this page's own, are removed. Without it,
   * the captures there are when the deletion starts.
   */
  remove(boardId: string, discarding?: readonly string[]): Promise<void>
  /** A copy of the active board, named "<name> (copy)" or the next free number, opened once made. Never asks: the name is chosen to already be free. */
  /** Resolves to a notice when a panel could not be given back its ordinary size in the copy, or null. */
  duplicate(): Promise<string | null>
  /**
   * Saves the open board as a file. An Images panel showing an online
   * collection takes along the one picture it is showing, unless
   * `wholeCollections` asks for every picture in it.
   */
  /** Resolves to a notice when a panel could not be given back its ordinary size in the file, or null. */
  exportActive(options?: { wholeCollections?: boolean }): Promise<string | null>
  /**
   * The open board as a share archive, as composed (Step 6B). `onIncomplete`
   * is called when a panel is shared in a presentation it cannot be taken
   * out of exactly (nothing remembered to undo it).
   */
  prepareShareArchive(onIncomplete?: () => void): Promise<Blob>
  /** Resolves to a notice when some of the board's presentation could not be carried over, or null. */
  importShared(file: File, shareId: string): Promise<string | null>
  registerCanvasFraming(framing: import('./boardState').CanvasFraming): () => void
  /**
   * Resolves to a notice worth showing (a theme that came with the archive
   * was renamed), or null. `name`, when given, overrides the archive's own
   * name -- used to resolve a collision with an existing board's name in
   * the same step as the import, rather than importing under the colliding
   * name and asking for a separate rename afterward.
   */
  importFile(file: File, name?: string): Promise<string | null>
  /** The canvas has changed; this is the whole of what a board persists about it. */
  /**
   * Queues a captured board document. False when it was not queued (the board
   * is no longer the open one). `onCommitted` runs once its transaction has
   * committed; `onRejected` if it can never be saved (the board is gone or
   * newer), in which case it is not retried (P3B).
   */
  updateDocument(boardId: string, document: TLStoreSnapshot, camera: CanvasCamera, localPresentation?: import('./presentationRecovery').LocalPresentationRecovery, onCommitted?: () => void, onRejected?: () => void): boolean
  /** Last successfully read/written board, including its document. React's activeBoard is not updated on every document save. */
  getActiveBoardRecord(): Board | null
  registerCanvasFlush(flush: () => void | Promise<void>): () => void
  registerCanvasPause(pause: (paused: boolean) => void): () => void
  registerCanvasRestore(prepare: (board: Board) => (() => void)): () => void
  isOperationPending(): boolean
  flush(): Promise<void>
}

/**
 * The panels on the canvas, read from and written to tldraw's store. The
 * store is the record of truth; this is the app's view of it and the one
 * place panel configuration is written from outside the canvas.
 */
export interface PanelsState {
  /** Every panel in stacking order, hidden ones included. Empty until the canvas is ready. */
  all: Panel[]
  /** True once the editor is attached and the active board has been restored into it. */
  isReady: boolean
  get(panelId: string): Panel | undefined
  updateConfig<Type extends PanelType>(panelId: string, patch: Partial<PanelConfigs[Type]>, options?: PanelWriteOptions): void
  setVisible(panelId: string, visible: boolean): void
  setFocusView(panelId: string, focusView: boolean): void
  /** Adds a panel of a kind at its default place. Null when the kind is a singleton that already exists, or the canvas is not ready. */
  add(type: PanelType): Panel | null
  /** Wired by the canvas: the editor to read and write through, and the board it has restored. */
  attachEditor(editor: Editor | null): void
  markRestored(boardId: string | null): void
}

export interface AppStateValue {
  boards: BoardsState
  panels: PanelsState
  notes: NotesState
  slideshow: SlideshowState
  spotify: SpotifyState
  appearance: AppearanceState
}

const AppStateContext = createContext<AppStateValue | null>(null)

export function AppStateProvider({ children }: { children: ReactNode }) {
  const boardCore = useBoardState()
  const panels = usePanelsState(boardCore.activeBoard?.id ?? null)
  const notes = useNotesState(boardCore.activeBoard, panels, boardCore.operation, boardCore.saveStatus)
  const slideshow = useSlideshowState(boardCore.activeBoard, panels)
  const spotify = useSpotifyState(boardCore.activeBoard, panels)
  const appearance = useAppearanceState(boardCore.activeBoard)
  // Read when an export starts, not when the menu is built, so it sees the
  // picture showing at that moment without rebuilding `boards` on every slide.
  const slideshowRef = useRef(slideshow)
  slideshowRef.current = slideshow
  const panelsRef = useRef(panels)
  panelsRef.current = panels

  const boards = useMemo<BoardsState>(
    () => ({
      isReady: boardCore.isReady,
      boards: boardCore.boards,
      activeBoard: boardCore.activeBoard,
      error: boardCore.error ?? notes.error,
      saveStatus: boardCore.saveStatus,
      create: (name) => boardCore.operation.run(async () => {
        await notes.flushBeforeLeavingBoard()
        await boardCore.flush()
        await boardCore.create(name)
      }),
      open: (boardId) => boardCore.operation.run(async () => {
        await notes.flushBeforeLeavingBoard()
        await boardCore.flush()
        await boardCore.open(boardId)
      }),
      rename: (name) => boardCore.operation.run(() => boardCore.rename(name)),
      setTheme: (themeId) => boardCore.operation.run(() => boardCore.setTheme(themeId)),
      remove: (boardId, discarding) => boardCore.operation.run(async () => {
        // The deletion's boundary (P2F): the captures known now, or those the person was told about.
        const covered = discarding ?? recoveryCopiesFor({ boardId }).map((copy) => copy.key)
        await notes.flush()
        await boardCore.flush()
        await boardCore.remove(boardId)
        // A deliberate deletion discards the recovered writing it covered, and
        // this page's own captures for the board. A capture another tab makes
        // afterwards is kept, retrievable, and never recreates anything.
        for (const key of covered) removeRecoveryCopy(key)
        for (const copy of recoveryCopiesFor({ boardId })) if (copy.record?.writerId === WRITER_ID) removeRecoveryCopy(copy.key)
        recoveryNotices.refreshConflicts()
      }),
      duplicate: () => boardCore.operation.run(async () => {
        assertBoardsCanChange()
        const current = boardCore.activeBoard
        if (!current) throw new Error('No board is open.')
        await notes.flushBeforeLeavingBoard()
        await boardCore.flush()
        // Changes refused for good are not in the stored board: do not package it as the latest (R1).
        boardCore.assertNoRefusedChanges()
        const name = nextDuplicateName(current.name, boardCore.boards.map((summary) => summary.name))
        // The copy is a board of its own, in ordinary presentation: no full
        // screen, focus view or put-away search carried over without what
        // undoes them (Step 5, portable content).
        let incomplete = false
        const duplicated = await duplicateStoredBoard(current.id, name, { presentation: 'ordinary', onIncomplete: () => { incomplete = true } })
        await boardCore.refreshSummaries()
        await boardCore.open(duplicated.id)
        return incomplete ? INCOMPLETE_ORDINARY_NOTICE : null
      }),
      exportActive: (options) => boardCore.operation.run(async () => {
        await notes.flush()
        if (!boardCore.activeBoard) throw new Error('No board is open.')
        await boardCore.flush()
        // Changes refused for good are not in the stored board: do not package it as the latest (R1).
        boardCore.assertNoRefusedChanges()
        let incomplete = false
        const blob = await exportBoardArchive(boardCore.activeBoard.id, {
          presentation: 'ordinary',
          onIncomplete: () => { incomplete = true },
          curated: options?.wholeCollections
            ? { scope: 'all' }
            : { scope: 'visible', visibleItemIds: shownCuratedItemIds(slideshowRef.current, panelsRef.current.all) },
        })
        downloadBoardArchive(blob, boardCore.activeBoard.name)
        return incomplete ? INCOMPLETE_ORDINARY_NOTICE : null
      }),
      prepareShareArchive: (onIncomplete) => boardCore.operation.run(async () => {
        await notes.flush()
        if (!boardCore.activeBoard) throw new Error('No board is open.')
        await boardCore.flush()
        // Changes refused for good are not in the stored board: do not package it as the latest (R1).
        boardCore.assertNoRefusedChanges()
        // Shared as composed: the document and the recovery saved with it,
        // read from one stored record after the flush, and the region of the
        // Canvas the sender sees, worked out from that record's own camera.
        // Nothing on the open board is changed to make the copy.
        return exportBoardArchive(boardCore.activeBoard.id, {
          curated: { scope: 'visible', visibleItemIds: shownCuratedItemIds(slideshowRef.current, panelsRef.current.all) },
          // As composed once approved (shareActivation.ts); until then, as saved.
          ...(shareAsComposed() ? {
            presentation: 'composition' as const,
            framing: (camera: Board['camera']) => boardCore.canvasFraming()?.regionFor(camera) ?? null,
            onIncomplete: () => onIncomplete?.(),
          } : {}),
        })
      }),
      importShared: (file, shareId) => boardCore.operation.run(async () => {
        assertBoardsCanChange()
        await notes.flushBeforeLeavingBoard()
        await boardCore.flush()
        let boardId = await getSharedBoardId(shareId)
        let notice: string | null = null
        if (!boardId) {
          try {
            // The first view is worked out here, for this window, and saved
            // with the new board: used once, then the person's own camera.
            const imported = await importSharedBoardArchive(file, shareId, {
              initialCamera: (framing) => boardCore.canvasFraming()?.cameraFor(framing) ?? null,
            })
            boardId = imported.board.id
            if (imported.presentation === 'partial') notice = PARTIAL_SHARED_PRESENTATION_NOTICE
            if (imported.theme) await appearance.refreshLibrary()
          } catch (error) {
            // A different tab may have committed the unique share mapping first.
            boardId = await getSharedBoardId(shareId)
            if (!boardId) throw error
          }
        }
        await boardCore.refreshSummaries()
        await boardCore.open(boardId)
        return notice
      }),
      registerCanvasFraming: boardCore.registerCanvasFraming,
      importFile: (file, name) => boardCore.operation.run(async () => {
        assertBoardsCanChange()
        await notes.flushBeforeLeavingBoard()
        await boardCore.flush()
        const imported = await importBoardArchive(file)
        // The archive may have installed a theme; the library is read from
        // storage, so tell it. The picker likewise lists summaries; without
        // this the imported board is open but absent from the list until
        // the next create or delete.
        if (imported.theme) await appearance.refreshLibrary()
        await boardCore.refreshSummaries()
        await boardCore.open(imported.board.id)
        // A caller resolving a name collision renames within this same
        // operation, so the picker never shows the colliding name at all,
        // not even for the instant between two separate actions.
        if (name !== undefined && name !== imported.board.name) {
          await boardCore.rename(name)
          await boardCore.refreshSummaries()
        }
        return imported.theme?.outcome === 'renamed'
          ? `The theme "${imported.theme.name}" that came with this board was added under a new id because one with the same id was already installed.`
          : null
      }),
      updateDocument: boardCore.updateDocument,
      getActiveBoardRecord: boardCore.getActiveBoardRecord,
      registerCanvasFlush: boardCore.registerCanvasFlush,
      registerCanvasPause: (pause) => boardCore.operation.registerPause(pause),
      registerCanvasRestore: boardCore.registerCanvasRestore,
      isOperationPending: () => boardCore.operation.isBusy,
      flush: async () => {
        // Start both now: a lifecycle event must not wait for notes before
        // taking the canvas snapshot (the page may be leaving).
        await Promise.all([notes.flush(), boardCore.flush()])
      },
    }),
    [notes, boardCore, appearance],
  )

  const value = useMemo(() => ({ boards, panels, notes, slideshow, spotify, appearance }), [boards, panels, notes, slideshow, spotify, appearance])

  return <AppStateContext.Provider value={value}>{children}</AppStateContext.Provider>
}

export function useAppState() {
  const value = useContext(AppStateContext)
  if (!value) throw new Error('useAppState must be used inside AppStateProvider')
  return value
}

/**
 * The online-collection image each Images panel is showing right now, by panel
 * id (online collections, and stored pictures that may come from an imported
 * collection). The slideshow's live position is read, because while a show
 * plays it is not saved to the panel. A panel whose pictures are not loaded is
 * left out and the export falls back to the position saved on the panel.
 */
function shownCuratedItemIds(slideshow: SlideshowState, panels: Panel[]): Record<string, string> {
  const shown: Record<string, string> = {}
  for (const panel of panels) {
    if (panel.type !== 'slideshow') continue
    const { imageSource } = panel.config
    if (imageSource.type !== 'curated' && imageSource.type !== 'session-assets') continue
    const image = slideshow.imagesFor(panel.id)[slideshow.currentIndexFor(panel.id)]
    if (!image) continue
    // Online pictures are listed as `curated-<id>` (see createImageItemsFromCuratedCollection);
    // stored pictures keep their own id.
    shown[panel.id] = imageSource.type === 'curated' ? image.id.replace(/^curated-/, '') : image.id
  }
  return shown
}

function usePanelsState(activeBoardId: string | null): PanelsState {
  const [editor, setEditor] = useState<Editor | null>(null)
  const [restoredBoardId, setRestoredBoardId] = useState<string | null>(null)
  const isReady = editor !== null && restoredBoardId !== null && restoredBoardId === activeBoardId

  // Re-runs whenever a panel shape changes in the store. A drag changes a
  // shape's x/y but keeps its props object, and the view is cached on the
  // props, so a drag hands out the same Panel objects as before.
  const all = useValue('panels', () => (editor && isReady ? listPanels(editor) : []), [editor, isReady])

  return useMemo<PanelsState>(() => ({
    all,
    isReady,
    get: (panelId) => (editor ? getPanelFromEditor(editor, panelId) : undefined),
    // Readonly pauses tldraw's user tools, not a trusted app operation that
    // is completing while input is held (for example selecting a note).
    updateConfig: (panelId, patch, options) => { if (editor) withRestoreWriteAccess(editor, () => { writePanelConfig(editor, panelId, patch, options) }) },
    setVisible: (panelId, visible) => { if (editor) writePanelVisible(editor, panelId, visible) },
    setFocusView: (panelId, focusView) => { if (editor) writePanelFocusView(editor, panelId, focusView) },
    add: (type) => {
      if (!editor || !isReady) return null
      if (getPanelDefinition(type).singleton && listPanels(editor).some((panel) => panel.type === type)) return null
      const shape = createPanelShape(editor, type)
      return getPanelFromEditor(editor, shape.props.panelId) ?? null
    },
    attachEditor: setEditor,
    markRestored: setRestoredBoardId,
  }), [all, editor, isReady])
}

// This is the panel-scoped runtime seam used by the Notes implementation and acceptance tests.
// The Spotify and slideshow runtime seams remain intentionally unchanged in this turn.
export const panelRuntime = {
  notes: {
    forPanel: (panelId: string) => getNotesPanelRuntimeState(panelId) as unknown as Record<string, unknown>,
    update: (panelId: string, patch: Record<string, unknown>) => {
      const state = getNotesPanelRuntimeState(panelId)
      Object.assign(state, patch)
    },
  },
  slideshow: {
    forPanel: (panelId: string) => getSlideshowPanelRuntimeState(panelId) as unknown as Record<string, unknown>,
    update: (panelId: string, patch: Record<string, unknown>) => {
      const state = getSlideshowPanelRuntimeState(panelId)
      Object.assign(state, patch)
    },
  },
  restorePanel: (panelId: string) => getNotesPanelRuntimeState(panelId),
}
