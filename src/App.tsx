import { type CSSProperties, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { usePostHog } from '@posthog/react'
import { createTLSchemaFromUtils, defaultBindingUtils, defaultShapeUtils, Editor, Tldraw, TLShape, getSnapshot, loadSnapshot, type TLUiOverrides } from 'tldraw'
import { CanvasContextMenu } from './CanvasContextMenu'
import { AppChromeMenuPanel, AppChromePropsProvider, type AppChromeRect } from './AppChrome'
import { AppStateProvider, panelRuntime, useAppState } from './AppState'
import { BoardShareReceiver } from './BoardShareReceiver'
import { fitEditorToBounds, getChromeAwareInsets, getPanelBounds, getSelectedPanelPageBounds } from './canvasView'
import { createCanvasApi } from './canvasApi'
import { PanelShape, PanelShapeUtil } from './PanelShape'
import { documentSchemaMatchesEditor } from './panelShapeSchema'
import { MomentViewProvider, useMomentViewMode } from './momentView'
import { getCanonicalPanelLayout, getPanelFocusViewSize, isPanelInFocusView } from './panelLayout'
import { applyPanelFocusViewSize, getFullScreenPanelLayout, restorePanelDefaultLayout, restorePanelDefaultSize } from './panelGeometry'
import { getPanelDefinition } from './panelRegistry'
import { expandPanelFromStartingHeight, getPanelShape, isPanelShape, listPanels, listPanelShapes, panelFromShape, setPanelFocusView, setPanelVisible, withPanelEdit, writePanelShape } from './panelStore'
import { PanelCommandsProvider } from './PanelHeader'
import { isTextInputTarget } from './panelSurface'
import { forgetFullScreen, readFullScreen, rememberFullScreen } from './fullScreenMemory'
import { debounce } from './utils'
import { prepareCanvasRestore, withRestoreWriteAccess } from './canvasRestore'
import { createUnsavedCanvasTracker, diffChangesBoard, registerHiddenCanvasPersistence, saveActivity } from './canvasPersistence'
import { CANVAS_PAUSED_MESSAGE, canChangeCanvas, canSaveCanvas, getCanvasSafety, installCanvasSafetyGuard, subscribeCanvasSafety } from './canvasSafety'
import { preparePresentation, publishPresentation, type PresentationRuntime } from './presentationPublication'
import * as restoration from './presentationRestoration'
import { buildPanelArchitectureReport, type PanelArchitectureReport, type PanelRuntimeSnapshot } from './panelArchitectureReport'
import { PanelArchitectureReportView } from './PanelArchitectureReportView'
import { HelpAbout } from './HelpAbout'
import { WelcomeCard, type WelcomeCloseMethod } from './WelcomeCard'
import { isWelcomeHidden, setWelcomeHidden } from './welcomePreference'
import { AppSettings } from './AppSettings'
import { WordGraphProvider } from './wordGraph/WordGraphController'
import { SpikeEditorLayer } from './spike/SpikeEditorLayer'
import { isSpikeS1On, spikeState } from './spike/spikeFlag'
import './spike/spike.css'

// SPIKE: hides the canvas layer while Editor mode is on at load; spikeState.set keeps it in step afterwards.
if (isSpikeS1On) document.documentElement.setAttribute('data-spike-s1', '')
import { ThemeCredit } from './ThemeCredit'
import type { Board, PanelLayout, PanelType } from './types'

const shapeUtils = [PanelShapeUtil]

// Shown when a grouped panel change failed and was taken back. Canvas undo
// is named as such: the writing editor keeps its own undo.
const PRESENTATION_CONTAINED_MESSAGE = 'That change could not be applied, so your panels were left as they were. Canvas undo history has been cleared. Your writing, and undo while you write, are not affected.'

const TLDRAW_LICENSE_KEY = import.meta.env.VITE_TLDRAW_LICENSE_KEY

// Storage builds a board's document with no editor at all (documentSchema
// in panelShapeSchema.ts), on the verified premise that it is exactly the
// schema this mounted editor derives from PanelShapeUtil's own statics. If
// a future change to tldraw's defaults or to PanelShapeUtil ever makes that
// stop being true, a document one side builds would silently stop loading
// the way the other expects; checking once at startup turns that into an
// immediate, loud failure instead.
const editorSchema = createTLSchemaFromUtils({ shapeUtils: [...defaultShapeUtils, PanelShapeUtil], bindingUtils: [...defaultBindingUtils] })
if (!documentSchemaMatchesEditor(editorSchema)) {
  throw new Error('The document schema storage builds no longer matches the schema this canvas derives from PanelShapeUtil. A document built by one would not load correctly for the other.')
}

export default function App() {
  return (
    <AppStateProvider>
      <AppContent />
    </AppStateProvider>
  )
}

function AppContent() {
  // SPIKE: where panel menus on the canvas are drawn (see the layer below).
  const [canvasMenuLayer, setCanvasMenuLayer] = useState<HTMLDivElement | null>(null)
  const posthog = usePostHog()
  const appState = useAppState()
  const { boards, panels, appearance } = appState
  const [callbackStatus, setCallbackStatus] = useState<string | null>(null)
  const [isPanMode, setIsPanMode] = useState(false)
  const [selectedPanelId, setSelectedPanelId] = useState<string | null>(null)
  const [isCanvasReady, setIsCanvasReady] = useState(false)
  const [chromeHeight, setChromeHeight] = useState(0)
  const [chromeBottom, setChromeBottom] = useState(0)
  const [architectureReport, setArchitectureReport] = useState<PanelArchitectureReport | null>(null)
  const [isHelpAboutOpen, setIsHelpAboutOpen] = useState(false)
  // Shown on every visit until "Don't show this again" is ticked; closing it
  // without the tick hides it for this visit only.
  const [isWelcomeVisible, setIsWelcomeVisible] = useState(() => !isWelcomeHidden())
  const [isSettingsOpen, setIsSettingsOpen] = useState(false)
  // previousPanelGeometryRef stays the source of truth for restoring geometry;
  // this mirrors it purely so the root element re-renders when a panel enters
  // or leaves full screen.
  const [fullScreenPanelId, setFullScreenPanelId] = useState<string | null>(null)
  const helpAboutReturnFocusRef = useRef<HTMLElement | null>(null)
  const settingsReturnFocusRef = useRef<HTMLElement | null>(null)
  const editorRef = useRef<Editor | null>(null)
  const appRootRef = useRef<HTMLElement | null>(null)
  const chromeRectRef = useRef<AppChromeRect | null>(null)
  const restoringCanvasRef = useRef(false)
  const canvasBoardIdRef = useRef<string | null>(null)
  const persistCanvasRef = useRef<ReturnType<typeof debounce> | null>(null)
  const boardsRef = useRef(boards)
  const panelsRef = useRef(panels)
  const appStateRef = useRef(appState)
  const appearanceRef = useRef(appearance)
  const previousPanelGeometryRef = useRef(new Map<string, PanelLayout>())
  const preFocusPanelGeometryRef = useRef(new Map<string, PanelLayout>())
  // Panels that asked to grow while the canvas was paused for a board
  // operation. A newly opened board's panels mount during that pause, and
  // tldraw drops every shape change made while it is read-only, so the
  // request waits for the pause to end instead of being lost.
  const pendingExpansionsRef = useRef(new Set<string>())
  // Whether the canvas has a change not yet handed to storage; see
  // createUnsavedCanvasTracker.
  const unsavedCanvasRef = useRef<ReturnType<typeof createUnsavedCanvasTracker> | null>(null)
  const canvasSafety = useSyncExternalStore(subscribeCanvasSafety, getCanvasSafety)
  const slideshowRef = useRef(appState.slideshow)
  slideshowRef.current = appState.slideshow
  const momentView = useMomentViewMode(editorRef, slideshowRef)
  const { boardCamera } = momentView

  useEffect(() => {
    boardsRef.current = boards
    panelsRef.current = panels
    appStateRef.current = appState
    appearanceRef.current = appearance
  }, [appState, appearance, boards, panels])

  // tldraw's light/dark switch lives in its user preferences, not the DOM,
  // so the theme's mode is pushed to it here whenever the theme changes;
  // theme.css hands tldraw the app's palette under either scheme's class.
  useEffect(() => {
    editorRef.current?.user.updateUserPreferences({ colorScheme: appearance.effective.mode })
  }, [appearance.effective.mode, isCanvasReady])

  // A board can pin a theme that is not installed here (it was deleted, or
  // the board came from another browser). The id is kept and the global
  // theme is shown; say so once per board.
  useEffect(() => {
    const missing = appearance.effective.missingThemeId
    if (!missing) return
    setCallbackStatus(`This board was saved with the theme "${missing}", which is not installed. Your current theme is being used instead.`)
  }, [boards.activeBoard?.id, appearance.effective.missingThemeId])

  /**
   * Puts a board on the canvas. Every board has its document from
   * creation (storage builds it directly; see `documentFromDraft` in
   * panelStore.ts), so this only ever loads it, ids and all.
   *
   * Loading is not something the user did on the canvas, so none of it goes
   * into the undo history, and whatever history there was is cleared: it
   * could only refer to shapes of another board.
   */
  const restoreCanvas = useCallback((editor: Editor, board: Board) => {
    if (canvasBoardIdRef.current === board.id) return
    // Preflight in a detached store before the editor transaction. On
    // failure the old canvas and stored source remain intact.
    try {
      prepareCanvasRestore(editor.store, board)
    } catch (error) {
      setCallbackStatus(error instanceof Error ? error.message : 'Could not open this board. Its original data has been kept.')
      return
    }
    restoringCanvasRef.current = true
    try {
      withRestoreWriteAccess(editor, () => editor.run(() => {
        loadSnapshot(editor.store, board.document)
        editor.selectNone()
        setSelectedPanelId(null)
        if (board.camera) editor.setCamera(board.camera)
        else fitBoundsInUsableViewport(editor, getPanelBounds(editor), null)
      }, { history: 'ignore', ignoreShapeLock: true }))
      editor.clearHistory()
      canvasBoardIdRef.current = board.id
      // What was just loaded is what is stored.
      unsavedCanvasRef.current?.markSaved()
    } finally {
      restoringCanvasRef.current = false
    }
    previousPanelGeometryRef.current.clear()
    preFocusPanelGeometryRef.current.clear()
    // A board left with a panel expanded opens with it expanded. The
    // geometry came back with the document; what did not is that the
    // geometry is a full-screen one, and every part of the treatment -- the
    // flush toolbar, the squared corners, the note's title as a line of
    // writing rather than a form field -- follows from the app knowing it.
    // The panel is then laid out again for this window, which may not be
    // the size of the one it was expanded in.
    const remembered = readFullScreen(board.id)
    if (remembered && getPanelShape(editor, remembered.panelId)) {
      previousPanelGeometryRef.current.set(remembered.panelId, remembered.restore)
      setFullScreenPanelId(remembered.panelId)
    } else {
      if (remembered) forgetFullScreen(board.id)
      setFullScreenPanelId(null)
    }
    // Through the ref, not the value: the panels state is rebuilt whenever a
    // shape changes, and a restore changes every shape. Depending on it here
    // would make the restore re-run itself.
    panelsRef.current.markRestored(board.id)
  }, [])

  const handleMount = useCallback((editor: Editor) => {
    editorRef.current = editor
    panelsRef.current.attachEditor(editor)
    setIsCanvasReady(true)
    // tldraw otherwise picks its menu language from the browser, so the same
    // build reads differently machine to machine. This app is written in
    // English, so keep its wording fixed. The colour scheme is the theme's
    // to choose and is kept in step by the effect below; it is set here too
    // so the first frame is right.
    editor.user.updateUserPreferences({ locale: 'en', colorScheme: appearanceRef.current.effective.mode })
    if (boards.activeBoard) restoreCanvas(editor, boards.activeBoard)

    // Whatever changes on the canvas, by the user's hand or the app's, the
    // document snapshot is what the board keeps. Loads are the one exception
    // and are fenced off by the ref.
    const saveNow = () => {
      const boardId = canvasBoardIdRef.current
      if (restoringCanvasRef.current || !boardId) return
      // After a failed presentation change whose rollback could not be
      // confirmed, the records on the canvas are not trusted, so they are
      // not written over the last good save. See canvasSafety.ts.
      if (!canSaveCanvas()) return
      saveActivity.writes += 1
      boardsRef.current.updateDocument(boardId, getSnapshot(editor.store).document, boardCamera() ?? editor.getCamera())
      unsavedCanvas.markSaved()
    }
    const unsavedCanvas = createUnsavedCanvasTracker(editor.store)
    unsavedCanvasRef.current = unsavedCanvas
    const persist = debounce(saveNow, 300)
    persistCanvasRef.current = persist
    // A flush takes a fresh snapshot rather than only firing a pending save:
    // tldraw delivers store changes on the next animation frame, and a hidden
    // tab has no frames, so a change made just before the tab was hidden may
    // not have reached the listener below at all. The same is true when the
    // tab goes hidden or is closed, so both save directly too.
    const unregisterCanvasFlush = boards.registerCanvasFlush(() => {
      persist.cancel()
      saveNow()
    })
    const unregisterCanvasPause = boards.registerCanvasPause((paused) => {
      editor.updateInstanceState({ isReadonly: paused })
      if (appRootRef.current) appRootRef.current.inert = paused
      if (!paused) {
        if (canChangeCanvas()) {
          for (const panelId of pendingExpansionsRef.current) expandPanelFromStartingHeight(editor, panelId)
        }
        pendingExpansionsRef.current.clear()
      }
    })
    const unregisterCanvasRestore = boards.registerCanvasRestore((board) => {
      prepareCanvasRestore(editor.store, board)
      return () => restoreCanvas(editor, board)
    })
    const blockInputWhileSaving = (event: Event) => {
      if (!boardsRef.current.isOperationPending()) return
      event.preventDefault()
      event.stopImmediatePropagation()
    }
    // Portalled menus/editors can sit outside the inert canvas root.
    const inputEvents = ['pointerdown', 'keydown', 'beforeinput']
    inputEvents.forEach((name) => window.addEventListener(name, blockInputWhileSaving, true))
    const saveWhenLeaving = () => {
      // pagehide is unconditional; visibilityState need not be hidden yet.
      // This flush includes notes and immediately captures the canvas.
      void boardsRef.current.flush().catch(() => {})
    }
    const saveWhenHidden = () => { if (document.visibilityState === 'hidden') saveWhenLeaving() }
    document.addEventListener('visibilitychange', saveWhenHidden)
    window.addEventListener('pagehide', saveWhenLeaving)
    // Listens to every scope because the camera is session-scoped; the
    // predicate then drops transactions that only touched hover, selection
    // or other session state, which a board does not keep.
    const removeStoreListener = editor.store.listen(({ changes }) => {
      if (restoringCanvasRef.current) return
      saveActivity.storeUpdates += 1
      if (!diffChangesBoard(editor.store, changes)) return
      saveActivity.boardUpdates += 1
      persist()
    }, { source: 'all', scope: 'all' })
    const removeHiddenPersistence = registerHiddenCanvasPersistence(editor.store,
      () => document.visibilityState === 'hidden' && !restoringCanvasRef.current,
      () => { persist.cancel(); saveNow() },
    )

    // A copy of a panel shape arrives with the original's panelId (tldraw's
    // duplicate and alt-drag both copy props verbatim). The copy gets its own
    // identity and a fresh config from the registry, or, for a kind that
    // allows only one, is removed again. This runs inside tldraw's
    // transaction, so undo and redo treat the fix-up as part of the copy.
    const removeCopyHandler = editor.sideEffects.registerBeforeCreateHandler('shape', (record, source) => {
      if (source !== 'user' || restoringCanvasRef.current || !isPanelShape(record)) return record
      const shape = record as PanelShape
      const twin = listPanelShapes(editor).find((candidate) => candidate.id !== shape.id && candidate.props.panelId === shape.props.panelId)
      if (!twin) return record
      const definition = getPanelDefinition(shape.props.panel.type)
      const config = (definition.duplicateConfig as (config: PanelShape['props']['panel']['config']) => PanelShape['props']['panel']['config'] | null)(shape.props.panel.config)
      if (!config) {
        setCallbackStatus(`Only one ${definition.label} panel is allowed on the canvas.`)
        queueMicrotask(() => { if (editor.getShape(shape.id)) editor.run(() => editor.deleteShapes([shape.id]), { history: 'ignore' }) })
        return record
      }
      return { ...record, props: { ...shape.props, panelId: `${shape.props.panelId}-${Math.random().toString(36).slice(2, 8)}`, panel: { type: shape.props.panel.type, config } } } as typeof record
    })

    const syncSelectedPanel = (selectedShapeIds = editor.getSelectedShapeIds()) => {
      const selected = selectedShapeIds.map((shapeId) => editor.getShape(shapeId)).filter((shape): shape is TLShape => Boolean(shape))
      const nextId = selected.length === 1 && isPanelShape(selected[0]) ? selected[0].props.panelId : null
      setSelectedPanelId((current) => current === nextId ? current : nextId)
    }
    syncSelectedPanel()
    const removeSelectionListener = editor.sideEffects.registerAfterChangeHandler('instance_page_state', (previous, next) => {
      if (previous.selectedShapeIds !== next.selectedShapeIds && next.pageId === editor.getCurrentPageId()) {
        syncSelectedPanel(next.selectedShapeIds)
      }
    })

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key !== 'Delete' && event.key !== 'Backspace') return
      if (isTextInputTarget(event.target)) return
      // SPIKE S2: with the canvas hidden, a key must not delete panels the user cannot see.
      if (spikeState.get().editorMode && spikeState.get().guards) return
      const selectedShapeIds = editor.getSelectedShapeIds()
      if (!selectedShapeIds.length) return
      event.preventDefault()
      editor.markHistoryStoppingPoint('delete panel')
      editor.deleteShapes(selectedShapeIds)
    }

    window.addEventListener('keydown', handleKeyDown)
    // The agent surface: everything on the canvas as data, and every verb the
    // UI has as a command that takes data.
    window.myStates = createCanvasApi(editor, () => appStateRef.current)

    // Keeps the canvas read-only once it has been judged unsafe.
    const removeCanvasSafetyGuard = installCanvasSafetyGuard(editor)
    const presentationRuntime: PresentationRuntime = {
      currentBoardId: () => canvasBoardIdRef.current,
      captureUnsavedBoard: () => {
        const boardId = canvasBoardIdRef.current
        if (!unsavedCanvas.hasUnsavedChanges() || !boardId || restoringCanvasRef.current) return null
        // Taken now, while the board is known to be good; written only if
        // the change that follows fails and board saving has to stop.
        const document = getSnapshot(editor.store).document
        const camera = boardCamera() ?? editor.getCamera()
        return () => {
          persist.cancel()
          saveActivity.writes += 1
          boardsRef.current.updateDocument(boardId, document, camera)
        }
      },
      reconcileDerivedState: () => syncSelectedPanel(),
      onContained: () => setCallbackStatus(PRESENTATION_CONTAINED_MESSAGE),
    }
    // Development builds only: lets the browser tests drive the
    // presentation helper before any menu command uses it.
    if (import.meta.env.DEV) {
      window.__presentation = {
        prepare: (changes, meta) => preparePresentation(editor, canvasBoardIdRef.current, changes, meta),
        publishPrepared: (prepared, name) => publishPresentation(editor, prepared, name, presentationRuntime),
        publish: (changes, meta, name = 'presentation', overrides = {}) => publishPresentation(editor, preparePresentation(editor, canvasBoardIdRef.current, changes, meta), name, { ...presentationRuntime, ...overrides }),
        safety: getCanvasSafety,
        // The restoration foundation (presentationRestoration.ts), not yet
        // used by any panel command: exposed so tests can exercise it on the
        // live editor.
        restoration: {
          ...restoration,
          readHere: () => restoration.readPresentationRestoration(editor),
          panelsHere: () => restoration.readRestorablePanels(editor),
          activeFullScreenHere: () => restoration.getActiveFullScreenPanelId(editor),
          initialiseHere: (state) => restoration.initialiseRestorationState(editor, state),
          observeHere: (listener) => restoration.observePresentationRestoration(editor, listener),
          startProjectionHere: (boardId, onWriteFailed) => restoration.startFullScreenMemoryProjection(editor, boardId, { currentBoardId: () => canvasBoardIdRef.current, isBoardLoading: () => restoringCanvasRef.current, onWriteFailed }),
        },
      }
    }
    return () => {
      removeCanvasSafetyGuard()
      unsavedCanvas.dispose()
      unsavedCanvasRef.current = null
      if (import.meta.env.DEV) delete window.__presentation
      unregisterCanvasFlush()
      unregisterCanvasPause()
      unregisterCanvasRestore()
      inputEvents.forEach((name) => window.removeEventListener(name, blockInputWhileSaving, true))
      persist.cancel()
      removeCopyHandler()
      persistCanvasRef.current = null
      removeStoreListener()
      removeHiddenPersistence()
      removeSelectionListener()
      document.removeEventListener('visibilitychange', saveWhenHidden)
      window.removeEventListener('pagehide', saveWhenLeaving)
      window.removeEventListener('keydown', handleKeyDown)
      delete window.myStates
      editorRef.current = null
      canvasBoardIdRef.current = null
      panelsRef.current.attachEditor(null)
      panelsRef.current.markRestored(null)
      setIsCanvasReady(false)
      setSelectedPanelId(null)
    }
  }, [restoreCanvas, boards.activeBoard?.id, boards.registerCanvasFlush])

  const hidePanel = useCallback((panelId: string) => {
    if (!canChangeCanvas()) { setCallbackStatus(CANVAS_PAUSED_MESSAGE); return }
    const editor = editorRef.current
    if (!editor) return
    setPanelVisible(editor, panelId, false)
    editor.selectNone()
    setSelectedPanelId(null)
  }, [])

  const hideSelectedPanel = useCallback(() => {
    const selected = editorRef.current?.getSelectedShapes() ?? []
    if (selected.length === 1 && isPanelShape(selected[0])) hidePanel(selected[0].props.panelId)
  }, [hidePanel])

  const deletePanel = useCallback((panelId: string) => {
    if (!canChangeCanvas()) { setCallbackStatus(CANVAS_PAUSED_MESSAGE); return }
    const editor = editorRef.current
    const shape = editor ? getPanelShape(editor, panelId) : undefined
    if (!editor || !shape) return

    previousPanelGeometryRef.current.delete(panelId)
    preFocusPanelGeometryRef.current.delete(panelId)
    setFullScreenPanelId((current) => current === panelId ? null : current)
    editor.markHistoryStoppingPoint('delete panel')
    editor.deleteShapes([shape.id])
  }, [])

  const fullScreenBoundsFor = useCallback((editor: Editor) => {
    const viewport = editor.getViewportScreenBounds()
    const chrome = chromeRectRef.current
    return getFullScreenPanelLayout(
      { x: viewport.x, y: viewport.y, w: viewport.w, h: viewport.h },
      // The toolbar goes flush to the top of the window as the panel
      // expands, so where it is about to be -- the top of the viewport plus
      // its height -- is what the page has to clear, not where it was
      // measured a board ago with its inset still on.
      chrome ? viewport.y + chrome.height : undefined,
      (point) => editor.screenToPage(point),
    )
  }, [])

  const togglePanelFullScreen = useCallback((panelId: string) => {
    if (!canChangeCanvas()) { setCallbackStatus(CANVAS_PAUSED_MESSAGE); return }
    const editor = editorRef.current
    const shape = editor ? getPanelShape(editor, panelId) : undefined
    if (!editor || !shape) return
    const previous = previousPanelGeometryRef.current.get(panelId)
    if (previous) {
      writePanelShape(editor, panelId, { x: previous.x, y: previous.y, rotation: previous.rotation ?? 0, props: { w: previous.w, h: previous.h } })
      previousPanelGeometryRef.current.delete(panelId)
      setFullScreenPanelId(null)
      return
    }
    previousPanelGeometryRef.current.set(panelId, panelShapeToLayout(shape))
    setFullScreenPanelId(panelId)
    const bounds = fullScreenBoundsFor(editor)
    withPanelEdit(editor, 'expand panel', () => {
      writePanelShape(editor, panelId, { x: bounds.x, y: bounds.y, props: { w: bounds.w, h: bounds.h } })
      // A full-screen panel may overlap existing panels. Keep it above them
      // so the action is immediately useful without a second arrange command.
      editor.bringToFront([shape.id])
    })
  }, [fullScreenBoundsFor])

  // What this window remembers about the board, kept in step with the one
  // piece of state that says whether a panel is expanded. Written here
  // rather than at each of the several places that leave full screen --
  // restoring the size, entering focus view, resetting one panel, resetting
  // the layout -- so none of them can forget to.
  useEffect(() => {
    const boardId = canvasBoardIdRef.current
    if (!boardId) return
    if (!fullScreenPanelId) {
      forgetFullScreen(boardId)
      return
    }
    const restore = previousPanelGeometryRef.current.get(fullScreenPanelId)
    if (restore) rememberFullScreen(boardId, { panelId: fullScreenPanelId, restore })
  }, [fullScreenPanelId])

  // The toolbar changes shape as a panel expands, and it is measured after
  // the fact, so the page is laid out again once its new lower edge is
  // known. Not a history step of its own: this settles the expansion the
  // writer already asked for, and undo should still take back that one
  // action rather than a correction they never saw.
  useEffect(() => {
    const editor = editorRef.current
    if (!editor || !fullScreenPanelId || !getPanelShape(editor, fullScreenPanelId)) return
    const bounds = fullScreenBoundsFor(editor)
    withPanelEdit(editor, 'expand panel', () => {
      writePanelShape(editor, fullScreenPanelId, { x: bounds.x, y: bounds.y, props: { w: bounds.w, h: bounds.h } })
    }, { history: 'ignore' })
  }, [fullScreenPanelId, chromeBottom, fullScreenBoundsFor])

  const togglePanelFocusView = useCallback((panelId: string) => {
    if (!canChangeCanvas()) { setCallbackStatus(CANVAS_PAUSED_MESSAGE); return }
    const editor = editorRef.current
    const shape = editor ? getPanelShape(editor, panelId) : undefined
    if (!editor || !shape) return
    const panel = panelFromShape(shape)
    const focused = isPanelInFocusView(panel)
    const beforeFocus = preFocusPanelGeometryRef.current.get(panelId)
    withPanelEdit(editor, focused ? 'leave focus view' : 'enter focus view', () => {
      setPanelFocusView(editor, panelId, !focused)
      // A panel whose focus view has no size of its own keeps the one it has,
      // so there is no geometry to swap: the Images panel hands the room its
      // controls used to take to the picture rather than shrinking away from it.
      if (!getPanelFocusViewSize(panel.type)) return
      if (focused) {
        const restored = beforeFocus ?? restorePanelDefaultSize(panelShapeToLayout(shape), panel.type)
        preFocusPanelGeometryRef.current.delete(panelId)
        writePanelShape(editor, panelId, { x: restored.x, y: restored.y, props: { w: restored.w, h: restored.h } })
        return
      }
      // A panel shrunk from full screen is no longer full screen, so the size
      // it had before being expanded becomes the size focus view gives back.
      preFocusPanelGeometryRef.current.set(panelId, previousPanelGeometryRef.current.get(panelId) ?? panelShapeToLayout(shape))
      previousPanelGeometryRef.current.delete(panelId)
      setFullScreenPanelId(null)
      const layout = applyPanelFocusViewSize(panelShapeToLayout(shape), panel.type)
      // The panel changes width in place, so one that sat near the window's
      // right edge would run off it: slide it back until it is in view.
      const view = editor.getViewportPageBounds()
      const inset = 12 / editor.getZoomLevel()
      const x = Math.max(view.minX + inset, Math.min(layout.x, view.maxX - inset - layout.w))
      writePanelShape(editor, panelId, { x, y: layout.y, props: { w: layout.w, h: layout.h } })
      editor.bringToFront([shape.id])
    })
  }, [])

  const expandPanelFromStartingHeightForId = useCallback((panelId: string) => {
    const editor = editorRef.current
    // A canvas stopped after a failed change makes no automatic changes, and
    // queues none for later either.
    if (!editor || !canChangeCanvas()) return
    if (editor.getIsReadonly()) pendingExpansionsRef.current.add(panelId)
    else expandPanelFromStartingHeight(editor, panelId)
  }, [])

  const setPanelHeight = useCallback((panelId: string, height: (current: number) => number) => {
    const editor = editorRef.current
    const shape = editor ? getPanelShape(editor, panelId) : undefined
    if (!editor || !shape || shape.isLocked || editor.getIsReadonly() || !canChangeCanvas()) return undefined
    const current = shape.props.h
    const next = Math.round(height(current))
    if (Number.isFinite(next) && next > 0 && next !== current) {
      writePanelShape(editor, panelId, { props: { h: next } }, { history: 'ignore' })
    }
    return current
  }, [])

  const restorePanelDefaultSizeForId = useCallback((panelId: string) => {
    if (!canChangeCanvas()) { setCallbackStatus(CANVAS_PAUSED_MESSAGE); return }
    const editor = editorRef.current
    const shape = editor ? getPanelShape(editor, panelId) : undefined
    if (!editor || !shape) return
    const panel = panelFromShape(shape)
    previousPanelGeometryRef.current.delete(panelId)
    preFocusPanelGeometryRef.current.delete(panelId)
    setFullScreenPanelId(null)
    const layout = restorePanelDefaultLayout(panelShapeToLayout(shape), panel.type)
    // The default size is the whole panel, so it also leaves the focus view.
    writePanelShape(editor, panelId, { x: layout.x, y: layout.y, props: { w: layout.w, h: layout.h, focusView: false } })
  }, [])

  const addPanel = useCallback((panelType: PanelType) => {
    if (!canChangeCanvas()) { setCallbackStatus(CANVAS_PAUSED_MESSAGE); return }
    if (!editorRef.current) {
      setCallbackStatus('The canvas is not ready yet.')
      return
    }
    const added = panels.add(panelType)
    if (!added) {
      setCallbackStatus(`Only one ${getPanelDefinition(panelType).label} panel is allowed on the canvas. Restore the existing panel from Panels in the toolbar options menu if it is hidden.`)
      return
    }
    setCallbackStatus(null)
  }, [panels])

  const hideSelectedPanelRef = useRef(hideSelectedPanel)

  useEffect(() => {
    hideSelectedPanelRef.current = hideSelectedPanel
  }, [hideSelectedPanel])

  const restorePanel = useCallback((panelId: string) => {
    if (!canChangeCanvas()) { setCallbackStatus(CANVAS_PAUSED_MESSAGE); return }
    const editor = editorRef.current
    const shape = editor ? getPanelShape(editor, panelId) : undefined
    if (!editor || !shape) return
    withPanelEdit(editor, 'show panel', () => {
      setPanelVisible(editor, panelId, true)
      editor.bringToFront([shape.id])
    }, { ignoreShapeLock: true })
  }, [])

  const fitAllPanels = useCallback(() => {
    const editor = editorRef.current
    if (!editor || !getPanelBounds(editor)) {
      setCallbackStatus('There are no panels available to fit.')
      return
    }
    setCallbackStatus(null)
    fitBoundsInUsableViewport(editor, getPanelBounds(editor), chromeRectRef.current)
  }, [])

  const fitSelectedPanel = useCallback(() => {
    const editor = editorRef.current
    const bounds = editor ? getSelectedPanelPageBounds(editor) : null
    if (!editor || !bounds) {
      setCallbackStatus('Select exactly one panel to fit it into view.')
      return
    }
    setCallbackStatus(null)
    fitBoundsInUsableViewport(editor, bounds, chromeRectRef.current)
  }, [])

  const resetSelectedPanel = useCallback(() => {
    if (!canChangeCanvas()) { setCallbackStatus(CANVAS_PAUSED_MESSAGE); return }
    const editor = editorRef.current
    const selected = editor?.getSelectedShapes() ?? []
    if (!editor || selected.length !== 1 || !isPanelShape(selected[0])) {
      setCallbackStatus('Select exactly one panel to reset its size.')
      return
    }
    setCallbackStatus(null)
    const shape = selected[0]
    const panel = panelFromShape(shape)
    previousPanelGeometryRef.current.delete(panel.id)
    preFocusPanelGeometryRef.current.delete(panel.id)
    setFullScreenPanelId(null)
    const reset = restorePanelDefaultSize(panelShapeToLayout(shape), panel.type)
    // Same rule as the panel header's restore button: a default-sized panel
    // shows its whole contents rather than the focus view.
    writePanelShape(editor, panel.id, { x: reset.x, y: reset.y, props: { w: reset.w, h: reset.h, focusView: false } })
  }, [])

  const resetPanelLayout = useCallback(() => {
    if (!canChangeCanvas()) { setCallbackStatus(CANVAS_PAUSED_MESSAGE); return }
    const editor = editorRef.current
    if (!editor) {
      setCallbackStatus('The canvas is not ready yet.')
      return
    }
    const confirmed = window.confirm('Reset panel layout? This puts every panel back to its original position and size, and brings back any hidden panels. Your Spotify, images, and notes are kept.')
    if (!confirmed) return

    setCallbackStatus(null)
    withPanelEdit(editor, 'reset panel layout', () => {
      for (const shape of listPanelShapes(editor)) {
        const layout = getCanonicalPanelLayout(shape.props.panel.type)
        // Every panel is back at its original size and place, shown, and out
        // of the reduced focus view.
        writePanelShape(editor, shape.props.panelId, {
          x: layout.x,
          y: layout.y,
          rotation: 0,
          isLocked: false,
          props: { w: layout.w, h: layout.h, visible: true, focusView: false },
        })
      }
      editor.selectNone()
      setSelectedPanelId(null)
      fitBoundsInUsableViewport(editor, getPanelBounds(editor), chromeRectRef.current)
    }, { ignoreShapeLock: true })
    previousPanelGeometryRef.current.clear()
    preFocusPanelGeometryRef.current.clear()
    setFullScreenPanelId(null)
  }, [])

  const togglePanMode = useCallback(() => {
    const editor = editorRef.current
    if (!editor) return

    const nextIsPanMode = editor.getCurrentToolId() !== 'hand'
    editor.setCurrentTool(nextIsPanMode ? 'hand' : 'select')
    setIsPanMode(nextIsPanMode)
  }, [])

  const handleChromeMeasure = useCallback((rect: AppChromeRect) => {
    chromeRectRef.current = rect
    setChromeHeight((current) => Math.abs(current - rect.height) < 0.5 ? current : rect.height)
    // Its lowest edge, not its height: a treatment that moves the toolbar
    // without resizing it changes where a full-screen panel has to start,
    // and the panel is laid out from state so that it hears about it.
    setChromeBottom((current) => Math.abs(current - rect.bottom) < 0.5 ? current : rect.bottom)
  }, [])

  const readRuntime = useCallback((editor: Editor): PanelRuntimeSnapshot => ({
    saves: { ...saveActivity },
    slideshows: listPanels(editor).filter((panel) => panel.type === 'slideshow').map((panel) => {
      const state = panelRuntime.slideshow.forPanel(panel.id) as unknown as { isPlaying: boolean, images: unknown[], currentIndex: number, timerId: number | null, lookAhead: { index: number, status: string } | null }
      return {
        panelId: panel.id,
        isPlaying: state.isPlaying,
        imageCount: state.images.length,
        currentIndex: state.currentIndex,
        timerSet: state.timerId !== null,
        lookAhead: state.lookAhead ? { index: state.lookAhead.index, status: state.lookAhead.status } : null,
      }
    }),
  }), [])

  // The report reads the board as last written, not the one in React state,
  // because the document is kept out of state.
  const openArchitectureReport = useCallback(() => {
    const editor = editorRef.current
    const board = boards.getActiveBoardRecord()
    if (!editor || !board) return
    setArchitectureReport(buildPanelArchitectureReport(board, editor, readRuntime(editor)))
  }, [boards, readRuntime])

  const latestBoard = boards.getActiveBoardRecord()
  const displayedArchitectureReport = architectureReport && latestBoard && editorRef.current
    ? buildPanelArchitectureReport(latestBoard, editorRef.current, readRuntime(editorRef.current))
    : architectureReport

  const openHelpAbout = useCallback(() => {
    helpAboutReturnFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    setIsHelpAboutOpen(true)
    posthog.capture('about_opened')
  }, [posthog])

  const closeHelpAbout = useCallback(() => setIsHelpAboutOpen(false), [])

  const closeWelcome = useCallback((dontShowAgain: boolean, method: WelcomeCloseMethod) => {
    if (dontShowAgain) setWelcomeHidden(true)
    setIsWelcomeVisible(false)
    posthog.capture('welcome_closed', { method, dont_show_again: dontShowAgain })
  }, [posthog])

  const openHelpFromWelcome = useCallback((dontShowAgain: boolean) => {
    closeWelcome(dontShowAgain, 'how_it_works')
    openHelpAbout()
  }, [closeWelcome, openHelpAbout])

  const showWelcomeAgain = useCallback(() => {
    setWelcomeHidden(false)
    setIsHelpAboutOpen(false)
    setIsWelcomeVisible(true)
  }, [])

  const openSettings = useCallback(() => {
    settingsReturnFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    setIsSettingsOpen(true)
    posthog.capture('settings_opened')
  }, [posthog])

  const closeSettings = useCallback(() => setIsSettingsOpen(false), [])

  useEffect(() => {
    if (editorRef.current && boards.activeBoard) restoreCanvas(editorRef.current, boards.activeBoard)
  }, [restoreCanvas, boards.activeBoard?.id])

  // tldraw remounts components.MenuPanel whenever its reference changes, which would wipe
  // AppChrome's internal state (e.g. which menu is open) on almost every interaction.
  // AppChromeMenuPanel is a stable reference that reads these props from context instead.
  const appChromeProps = {
    isCanvasReady,
    isPanMode,
    canUseSelectedPanel: selectedPanelId !== null,
    onTogglePanMode: togglePanMode,
    onEnterMomentView: momentView.enter,
    onFitAllPanels: fitAllPanels,
    onFitSelectedPanel: fitSelectedPanel,
    onResetSelectedPanel: resetSelectedPanel,
    onResetPanelLayout: resetPanelLayout,
    canHideSelectedPanel: selectedPanelId !== null,
    hiddenPanels: panels.all.filter((panel) => !panel.visible).map((panel) => ({ id: panel.id, type: panel.type })),
    onHideSelectedPanel: hideSelectedPanel,
    onRestorePanel: restorePanel,
    onAddPanel: addPanel,
    onOpenHelpAbout: openHelpAbout,
    onOpenSettings: openSettings,
    activeThemeName: appearance.effective.definition.name,
    onMeasure: handleChromeMeasure,
  }

  // One board is one page, so tldraw's "Move to page" has nowhere to move a
  // panel to. Declaring the limit hides that submenu instead of leaving a
  // dead end in the menu.
  const editorOptions = useMemo(() => ({ maxPages: 1 }), [])

  const uiOverrides = useMemo<TLUiOverrides>(() => ({
    // Hiding the Toolbar component (below) only hides its buttons: tldraw's
    // tools keep their keyboard shortcuts regardless, so 'd'/'b'/'x' still
    // arm the draw tool, 'e' the eraser, 'r' a rectangle, and so on, with no
    // menu entry pointing at any of it. Every one of those tools produces a
    // native tldraw shape, and this app's canvas is architected to hold only
    // panels -- panelArchitectureReport.ts and boardArchive.ts's export both
    // only look at panel shapes, so a shape created this way is invisible to
    // them and just accumulates in the document forever. Keeping only
    // 'select' and 'hand' (the one other tool this app drives itself, via
    // togglePanMode) unbinds every other tool's shortcut the same way
    // removing an action below unbinds its shortcut.
    tools: (_editor, tools) => {
      const { select, hand } = tools
      return { select, hand }
    },
    actions: (editor, actions) => {
      // Neither of these applies to a panel: "Flatten to image" rasterises a
      // shape, and panels are live HTML; locking one leaves it stuck with no
      // way back now that the Edit submenu is gone. Removing the actions also
      // unbinds their keyboard shortcuts, which a hidden menu item would not.
      const { 'flatten-to-image': _flattenToImage, 'toggle-lock': _toggleLock, duplicate, undo, redo, ...remaining } = actions
      return {
        ...remaining,
        // Read-only mode already switches off the undo and redo shortcuts,
        // but the toolbar buttons and menus call these directly. A canvas
        // stopped after a failed change may hold that change in its undo
        // history, so neither may run. See canvasSafety.ts.
        undo: { ...undo, onSelect: (source) => { if (canChangeCanvas()) undo.onSelect(source) } },
        redo: { ...redo, onSelect: (source) => { if (canChangeCanvas()) redo.onSelect(source) } },
        duplicate: {
          ...duplicate,
          onSelect: (source) => {
            const selected = editor.getSelectedShapes()
            const selectedShape = selected.length === 1 ? selected[0] : undefined
            const definition = selectedShape && isPanelShape(selectedShape) ? getPanelDefinition(selectedShape.props.panel.type) : undefined
            if (definition?.singleton) {
              setCallbackStatus(`The ${definition.label} panel cannot be duplicated. Only one ${definition.label} panel is allowed on the canvas.`)
              return
            }
            duplicate.onSelect(source)
          },
        },
        'hide-panel': {
          id: 'hide-panel',
          label: 'action.hide-panel',
          onSelect: () => hideSelectedPanelRef.current(),
        },
      }
    },
    translations: { en: { 'action.hide-panel': 'Hide panel' } },
  }), [])

  const components = useMemo(
    () => ({
      DebugPanel: null,
      DebugMenu: null,
      SharePanel: null,
      HelpMenu: null,
      MainMenu: null,
      StylePanel: null,
      Toolbar: null,
      NavigationPanel: null,
      MenuPanel: AppChromeMenuPanel,
      TopPanel: null,
      ContextMenu: CanvasContextMenu,
      // SPIKE S1
      InFrontOfTheCanvas: SpikeEditorLayer,
    }),
    [],
  )

  if (!boards.isReady || !boards.activeBoard) {
    return <main className="app-root app-loading" role="status">{boards.error ?? 'Loading boards...'}</main>
  }

  return (
    <main
      ref={appRootRef}
      className="app-root"
      data-panel-full-screen={fullScreenPanelId ? 'true' : undefined}
      style={{ '--app-chrome-height': `${chromeHeight}px` } as CSSProperties}
    >
      <PanelCommandsProvider commands={{ hidePanel, deletePanel, togglePanelFullScreen, restorePanelDefaultSize: restorePanelDefaultSizeForId, isPanelFullScreen: (panelId) => previousPanelGeometryRef.current.has(panelId), togglePanelFocusView, expandPanelFromStartingHeight: expandPanelFromStartingHeightForId, setPanelHeight, menuLayer: canvasMenuLayer }}>
        <AppChromePropsProvider value={appChromeProps}>
          <MomentViewProvider value={momentView.isOn}>
            <WordGraphProvider boardId={boards.activeBoard.id}>
              <Tldraw
                shapeUtils={shapeUtils}
                components={components}
                overrides={uiOverrides}
                options={editorOptions}
                onMount={handleMount}
                licenseKey={TLDRAW_LICENSE_KEY}
              />
            </WordGraphProvider>
          </MomentViewProvider>
        </AppChromePropsProvider>
      </PanelCommandsProvider>
      {/* SPIKE: panel menus on the canvas are drawn here, over the canvas,
          not inside their panel: every panel's frame clips what is in it,
          so a menu longer than a short panel (Music on a new board) lost
          its last lines. Editor mode does the same with a layer of its own. */}
      <div ref={setCanvasMenuLayer} className="canvas-menu-layer" />
      {momentView.isOn ? <p className="moment-view-hint" role="status">Take your screenshot, then press <kbd>Esc</kbd> to go back</p> : null}
      <ThemeCredit url={appearance.effective.definition.inspiredBy} fullScreen={Boolean(fullScreenPanelId)} />
      {displayedArchitectureReport ? <PanelArchitectureReportView report={displayedArchitectureReport} onClose={() => setArchitectureReport(null)} /> : null}
      {isWelcomeVisible ? <WelcomeCard onClose={closeWelcome} onOpenHelp={openHelpFromWelcome} /> : null}
      <HelpAbout isOpen={isHelpAboutOpen} onClose={closeHelpAbout} returnFocusRef={helpAboutReturnFocusRef} onShowWelcome={showWelcomeAgain} />
      <AppSettings isOpen={isSettingsOpen} onClose={closeSettings} returnFocusRef={settingsReturnFocusRef} onOpenArchitectureReport={openArchitectureReport} />
      <BoardShareReceiver />
      {boards.error ? <div className="callback-toast" role="alert">{boards.error} <button type="button" onClick={() => { void boards.flush().catch(() => {}) }}>Retry save</button></div> : null}
      {callbackStatus ? <div className="callback-toast">{callbackStatus}</div> : null}
      {canvasSafety.status === 'unsafe' ? (
        <div className="callback-toast canvas-paused-notice" role="alert">
          {canvasSafety.persistenceSuspended
            ? 'Something went wrong while arranging your panels. To protect your board, the canvas is paused and changes to it are not being saved. Your writing is still saved as you type. Reload the page to continue; your board will reopen as it was last saved.'
            : 'Something went wrong while arranging your panels, so the canvas is paused and canvas undo is switched off. Your board and your writing are still being saved. Reload the page to continue.'}
          {' '}
          <button type="button" onClick={() => {
            // Notes are saved first; the reload happens only when asked for.
            void boards.flush().catch(() => {}).finally(() => window.location.reload())
          }}>Reload page</button>
        </div>
      ) : null}
    </main>
  )
}

function panelShapeToLayout(shape: PanelShape): PanelLayout {
  return {
    panelId: shape.props.panelId,
    x: shape.x,
    y: shape.y,
    w: shape.props.w,
    h: shape.props.h,
    rotation: shape.rotation,
  }
}

function fitBoundsInUsableViewport(editor: Editor, bounds: ReturnType<typeof getPanelBounds>, chromeRect: AppChromeRect | null) {
  const viewport = editor.getViewportScreenBounds()
  return fitEditorToBounds(
    editor,
    bounds,
    getChromeAwareInsets(chromeRect?.bottom, { x: viewport.x, y: viewport.y, w: viewport.w, h: viewport.h }),
  )
}
