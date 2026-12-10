import { type CSSProperties, lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { flushSync } from 'react-dom'
import { usePostHog } from '@posthog/react'
import { atom, createTLSchemaFromUtils, defaultBindingUtils, defaultShapeUtils, Editor, react, Tldraw, TLShape, getSnapshot, loadSnapshot, useValue, type TLShapeId, type TLStoreSnapshot, type TLUiOverrides } from 'tldraw'
import { CanvasContextMenu } from './CanvasContextMenu'
import { AppChromeMenuPanel, AppChromePropsProvider, type AppChromeRect } from './AppChrome'
import { AppStateProvider, panelRuntime, useAppState } from './AppState'
import { BoardShareReceiver } from './BoardShareReceiver'
import { calculateFitCamera, fitEditorToBounds, getChromeAwareInsets, getCollectiveBounds, getPanelBounds, getSelectedPanelPageBounds, getUsableViewport, isWithinUsableViewport } from './canvasView'
import { createCanvasApi } from './canvasApi'
import { PanelShape, PanelShapeUtil } from './PanelShape'
import { documentSchemaMatchesEditor } from './panelShapeSchema'
import { MomentViewProvider, useMomentViewMode } from './momentView'
import { getFullScreenPanelLayout } from './panelGeometry'
import { getPanelDefinition } from './panelRegistry'
import { getPanelShape, isPanelShape, listPanels, listPanelShapes } from './panelStore'
import { PanelCommandsProvider } from './PanelHeader'
import { isTextInputTarget } from './panelSurface'
import { createCanvasSaveScheduler } from './canvasSaveSchedule'
import { prepareCanvasRestore, withRestoreWriteAccess } from './canvasRestore'
import { createUnsavedCanvasTracker, diffChangesBoard, diffChangesPresentation, registerHiddenCanvasPersistence, saveActivity } from './canvasPersistence'
import { captureLocalPresentationRecovery, validateRecoveryForPanels, type LocalPresentationRecovery, type PanelProvenance } from './presentationRecovery'
import { storedRecoveryOf } from './storage'
import { forgetFullScreen } from './fullScreenMemory'
import { CANVAS_PAUSED_MESSAGE, NEWER_VERSION_HOLD_MESSAGE, canChangeCanvas, canvasPausedMessage, enterUnsafeCanvasMode, getCompatibilityHold, setCompatibilityHold, canSaveCanvas, getCanvasSafety, installCanvasSafetyGuard, subscribeCanvasSafety } from './canvasSafety'
import { isPresentationWriteInProgress, preparePresentation, publishPresentation, type PreparedPresentation, type PresentationRuntime } from './presentationPublication'
import * as restoration from './presentationRestoration'
import { useActiveFullScreenPanelId } from './presentationRestoration'
import { planArrangement, type ArrangementAssignment, type ArrangementDefinition, type ArrangementOutcome } from './arrangement'
import { getAvailableLayoutPresets } from './layoutCatalogue'
import type { LayoutMatchingInputs } from './layoutMatching'
import { layoutPanelLabel } from './layoutPanelLabel'
import { planClearMusic, planFocusToggle, planFullScreenToggle, planHide, planHideSearch, planResetLayout, planRestoreDefault, planShow, planShowSearch, planStartingExpansion, readCommandInputs, type CommandInputs, type CommandPlan, type CommandRefusal } from './presentationCommands'
import { publishMeasuredHeight, type MeasuredHeightResult } from './presentationAmendment'
import { startFullScreenMaintenance, writeMaintainedGeometry, type MaintenanceContext } from './presentationMaintenance'
import { defaultSpotifyPlaylistReference } from './panelRegistry'
import type { FitExpectation } from './PanelHeader'
import type { ApiPresentationCommands, PresentationCommandOutcome } from './canvasApi'
import type { PresentationRejection } from './presentationPublication'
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
import { releaseUnshownPlayer, releaseUnshownPlayers, setHiddenPanelCheck } from './panels/SpotifyEmbedStrip'
import type { Board, CanvasCamera, PanelType } from './types'

const shapeUtils = [PanelShapeUtil]

// Shown when a grouped panel change failed and was taken back. Canvas undo
// is named as such: the writing editor keeps its own undo.
const PRESENTATION_CONTAINED_MESSAGE = 'That change could not be applied, so your panels were left as they were. Canvas undo history has been cleared. Your writing, and undo while you write, are not affected.'

// Shown when this browser would not keep which panel is full screen. The
// panel stays as it is now; only a reload may not bring the full screen back.
/** Which music a Music panel holds: what a pending playlist link must not overtake. Artwork and names are not part of it. */
function musicIdentity(shape: PanelShape): string {
  const config = shape.props.panel.config as { track?: { uri?: string | null } | null; playlist?: { uri?: string | null; id?: string | null } | null }
  return `${config.track?.uri ?? ''}|${config.playlist?.uri ?? config.playlist?.id ?? ''}`
}

// Layout authoring (Stage 2B): development builds only. The import sits in a
// branch a production build drops, so neither the tool nor its code ships.
const LayoutAuthoringDialog = import.meta.env.DEV ? lazy(() => import('./LayoutAuthoringDialog')) : null

const BOARD_LOAD_FAILED_MESSAGE = 'This board could not be opened. Reload the page to carry on with the board you had open, as it was last saved. Your writing is not affected.'
const RECOVERY_DEGRADED_MESSAGE = 'Some of this board\'s full-screen, focus view or search settings could not be restored. Your board is not affected; use "Restore panel to default size" or "Reset panel layout" if a panel looks wrong.'
// A removal that failed leaves the old setting behind, so the risk is the other way round.

/**
 * What a person is told when a panel command is not carried out, for the
 * cases they can do something about. A drag still in progress, a read-only
 * moment or a panel that is not there are not worth a message.
 */
function presentationRefusalMessage(reason: CommandRefusal | PresentationRejection): string | null {
  switch (reason) {
    case 'nested':
      return 'This panel is inside a group, so it cannot be resized this way. Ungroup it first.'
    case 'invalid-restoration-state':
      return 'This board\'s full-screen and focus view settings could not be read, so the panel was left as it is. Use "Reset panel layout" to put every panel back and clear them.'
    case 'invalid-restoration':
    case 'restore-unavailable':
      return 'The size this panel should go back to could not be found. Use "Restore panel to default size" from its menu, or "Reset panel layout".'
    case 'locked':
      return 'This panel is locked, so it was left as it is.'
    case 'invalid-geometry':
      return 'That size does not fit this panel, so it was left as it is.'
    case 'capture-failed':
    case 'invalid-record':
      return 'That change could not be made. Your board was left as it is.'
    default:
      return null
  }
}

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
  const [isLayoutAuthoringOpen, setIsLayoutAuthoringOpen] = useState(false)
  const helpAboutReturnFocusRef = useRef<HTMLElement | null>(null)
  const settingsReturnFocusRef = useRef<HTMLElement | null>(null)
  const editorRef = useRef<Editor | null>(null)
  const appRootRef = useRef<HTMLElement | null>(null)
  const chromeRectRef = useRef<AppChromeRect | null>(null)
  const restoringCanvasRef = useRef(false)
  const canvasBoardIdRef = useRef<string | null>(null)
  // Requests a Canvas save soon even with nothing changed (a migration, a
  // continued newer-version board); and the scheduler, so a board load can
  // drop a deadline that belonged to the board before it (P3B).
  const persistCanvasRef = useRef<{ request(): void; cancel(): void } | null>(null)
  const boardsRef = useRef(boards)
  const panelsRef = useRef(panels)
  const appStateRef = useRef(appState)
  const appearanceRef = useRef(appearance)
  // Stops this board's browser full-screen memory projection (see
  // presentationRestoration.ts). Stopped before another board is loaded.
  const stopFullScreenProjectionRef = useRef<(() => void) | null>(null)
  // Boards still waiting for their first combined save after migrating from
  // the browser's old full-screen memory have that memory removed once such
  // a save has committed. (A board whose recovery was written by a newer
  // version is not saved at all while it is open: see the compatibility
  // hold in canvasSafety.ts.)
  const legacyCleanupRef = useRef(new Set<string>())
  const migrationSaveOnMountRef = useRef(false)
  // The presentation commands as myStates.dispatch reaches them; set below.
  const apiPresentationRef = useRef<ApiPresentationCommands | null>(null)
  // The panel commands themselves, for the development-only test hook: a
  // full-screen panel covers the others' menus, so some sequences cannot be
  // clicked. Set below.
  const panelCommandsForTestsRef = useRef<Record<string, (...args: never[]) => unknown> | null>(null)
  // What a grouped presentation change needs from the app (board id, capture
  // of unsaved work, reconciliation, the message). Set while mounted.
  const presentationRuntimeRef = useRef<PresentationRuntime | null>(null)
  // The toolbar's height when flush across a full-screen panel (AppChrome),
  // as a signal so full-screen maintenance hears when it changes.
  const [toolbarFlushHeight] = useState(() => atom<number | null>('toolbar flush height', null))
  // Music panels' measurements of the height they need to fit their player
  // (registered by the canvas copy of each panel, never by Editor windows).
  const fitMeasurersRef = useRef(new Map<string, (expect: FitExpectation, currentHeight: number) => number | undefined>())
  // Per Music panel: the height its player needs now, as last reported.
  const fitTargetsRef = useRef(new Map<string, number>())
  const failedFitRef = useRef(new Map<string, { shape: object; h: number }>())
  // Music panel records whose size the person set by hand (a resize, by
  // tldraw's handles or the API), and remembered rectangles taken from such
  // a record. Kept by object, not by number: tldraw's undo and redo put back
  // the very record objects that were current before, so a record put back
  // by history is recognised for what it was, and a height that happens to
  // equal a fitted one is not mistaken for it. Maintenance never refits these.
  const handSizedRef = useRef(new WeakSet<object>())
  // Music rectangles that are part of a composition the app must not refit on
  // its own (Policy B, Step 6B): a received board's Music, as it arrived. Kept
  // by object like handSizedRef, so history puts the protection back with the
  // rectangle. Not "set by hand"; ended by the person changing the panel's
  // size (since R1 no longer by changing its music). Saved with the board (presentationRecovery.ts,
  // CompositionProtection).
  const composedRef = useRef(new WeakSet<object>())
  // The composition each protected remembered rectangle (beneath focus view
  // or full screen) belongs to: given back protected only to a panel that
  // carries the same token, saved and reported by that test, never by
  // changing the rectangle.
  //
  // Each Music record carries a token (musicIntentRef), passed on to every
  // record that follows it. Until R1 a change of music started a new token,
  // which ended the protection; since R1 the token outlasts the music, as a
  // layout's geometry does not depend on the music in it, and only a resize
  // ends the protection (composedRef).
  const composedIdentityRef = useRef(new WeakMap<object, object>())
  const musicIntentRef = useRef(new WeakMap<object, object>())
  const intentOf = useCallback((record: object) => {
    let token = musicIntentRef.current.get(record)
    if (!token) { token = {}; musicIntentRef.current.set(record, token) }
    return token
  }, [])
  // Protection decided by a step that left the Music record exactly as it
  // was: released (Show search at the same height; a default size equal to
  // the current one) or established (a layout arrangement that gives Music
  // the rectangle it already has). tldraw keeps the very same record object
  // for a write of equal values, so such a decision cannot be told apart by
  // the record -- the earlier history state refers to the same object. It is
  // kept instead with objects the same step does replace and history puts
  // back exactly: the page state's meta object (where the restoration facts
  // live; selection and hover leave it as it is, undo puts the very same
  // object back though it re-creates the page state record around it), and,
  // for an arrangement, the panel records the step wrote. Either kind of
  // witness that is not one history put back takes over its predecessor's
  // decisions as later ordinary changes replace it. Each decision has a
  // sequence number, and the latest one present wins; with none, the record's
  // own mark (composedRef) stands. Nothing already recorded is ever changed,
  // no mark is taken off a record, and nothing here is saved: capture saves
  // the outcome (composedMarks), and opening a board starts afresh.
  const decisionsRef = useRef(new WeakMap<object, ReadonlyMap<object, { seq: number; composed: boolean }>>())
  const decisionSeqRef = useRef(0)
  const seenMetasRef = useRef(new WeakSet<object>())
  const seenWitnessRecordsRef = useRef(new WeakSet<object>())
  // A witness record deleted with its panel goes on holding its decisions
  // while that panel stays deleted: deleting another panel is no change to
  // Music's size or music (Stage 2B). Kept per panel record id, as the record
  // last removed; undo of the deletion puts the record itself back, and a
  // removal of a record that never witnessed anything (another branch of
  // history) replaces the entry. Cleared when a board is opened.
  const deletedWitnessesRef = useRef(new Map<string, object>())
  const decide = useCallback((witnesses: readonly object[], records: readonly object[], composed: boolean) => {
    const seq = ++decisionSeqRef.current
    for (const witness of witnesses) {
      const next = new Map(decisionsRef.current.get(witness) ?? [])
      for (const record of records) next.set(record, { seq, composed })
      decisionsRef.current.set(witness, next)
    }
  }, [])
  // The protection test used everywhere: the latest decision present for the record, else its own mark.
  const composedMarks = useMemo(() => ({
    has: (record: object) => {
      const editor = editorRef.current
      let latest: { seq: number; composed: boolean } | undefined
      const consider = (witness: object) => {
        const decision = decisionsRef.current.get(witness)?.get(record)
        if (decision && (!latest || decision.seq > latest.seq)) latest = decision
      }
      if (editor) {
        consider(editor.getCurrentPageState().meta)
        for (const shape of editor.getCurrentPageShapes()) consider(shape)
        for (const [id, witness] of deletedWitnessesRef.current) if (!editor.store.has(id as TLShapeId)) consider(witness)
      }
      return latest ? latest.composed : composedRef.current.has(record)
    },
    add: (record: object) => { composedRef.current.add(record) },
  }), [])
  const seenRecordsRef = useRef(new WeakSet<object>())
  const maintenanceContextRef = useRef<MaintenanceContext | null>(null)
  // Panels that asked to grow while the canvas was paused for a board
  // operation. A newly opened board's panels mount during that pause, and
  // tldraw drops every shape change made while it is read-only, so the
  // request waits for the pause to end instead of being lost.
  // Whether the canvas has a change not yet handed to storage; see
  // createUnsavedCanvasTracker.
  const unsavedCanvasRef = useRef<ReturnType<typeof createUnsavedCanvasTracker> | null>(null)
  const canvasSafety = useSyncExternalStore(subscribeCanvasSafety, getCanvasSafety)
  // Which panel is full screen, as the board's records say: it follows every
  // change, undo and redo, and a rolled-back failure, with nothing to keep in
  // step (presentationRestoration.ts).
  const fullScreenPanelId = useActiveFullScreenPanelId(isCanvasReady ? editorRef.current : null)
  const slideshowRef = useRef(appState.slideshow)
  slideshowRef.current = appState.slideshow
  const momentView = useMomentViewMode(editorRef, slideshowRef)
  const { boardCamera } = momentView
  const boardCameraRef = useRef(boardCamera)
  boardCameraRef.current = boardCamera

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
  // True when the board is on the canvas (now or already); false when it
  // could not be put there. A board switch (boardState.ts loadBoard) commits
  // the incoming board as the active one only on true.
  const restoreCanvas = useCallback((editor: Editor, board: Board): boolean => {
    if (canvasBoardIdRef.current === board.id) return true
    // Preflight in a detached store before the editor transaction. On
    // failure the old canvas and stored source remain intact.
    try {
      prepareCanvasRestore(editor.store, board)
    } catch (error) {
      setCallbackStatus(error instanceof Error ? error.message : 'Could not open this board. Its original data has been kept.')
      return false
    }
    // The outgoing board's projection stops before anything is loaded:
    // loading wipes the page state before canvasBoardIdRef moves on, and a
    // projection still running then would erase that board's memory.
    stopFullScreenProjectionRef.current?.()
    stopFullScreenProjectionRef.current = null
    // What the outgoing board's panels were measured to need, and fitted to,
    // belongs to that board and that camera; each panel reports afresh.
    fitTargetsRef.current.clear()
    const stored = storedRecoveryOf(board)
    let degraded = false
    let migrate = false
    // A hold belongs to the board it was set for: released before another
    // board is loaded (and after the preflight above, so a refused switch
    // leaves the outgoing board held as it was).
    setCompatibilityHold(editor, null)
    // Nothing scheduled for the outgoing board may run against this one (its
    // changes were flushed before the switch, boardState.ts loadBoard).
    persistCanvasRef.current?.cancel()
    // Music playing from the outgoing board's hidden Music panel goes with it.
    releaseUnshownPlayers()
    restoringCanvasRef.current = true
    try {
      withRestoreWriteAccess(editor, () => editor.run(() => {
        loadSnapshot(editor.store, board.document)
        // The board's temporary presentation comes back with it: the facts
        // and which sizes were set by hand, saved with this very document
        // (presentationRecovery.ts), checked against it, and written as part
        // of opening the board, before the history starts, so never an undo
        // step. A board saved before Step 5 has none: the browser's old
        // full-screen memory is read once instead (migration), and never
        // again once the board carries its own -- even an empty one.
        const panels = restoration.readRestorablePanels(editor)
        if (stored.status === 'valid') {
          const hydrated = validateRecoveryForPanels(stored.recovery, panels)
          restoration.initialiseRestorationState(editor, hydrated.facts)
          reassociateHandSizes(editor, hydrated.provenance, hydrated.composition)
          degraded = hydrated.dropped.length > 0 || hydrated.unreadable
        } else if (stored.status === 'absent') {
          restoration.initialiseRestorationState(editor, restoration.readHydratedRestorationState(board.id, panels).state)
          migrate = true
        } else {
          // Malformed: nothing to restore from; the board opens as it was
          // saved and the person is told. Unsupported (a newer version's):
          // nothing restored either, and the board is held below so that no
          // save can pair a changed document with facts this version cannot
          // read. Neither falls back to the browser's old memory.
          restoration.initialiseRestorationState(editor, {})
          degraded = stored.status === 'malformed'
        }
        editor.selectNone()
        setSelectedPanelId(null)
        if (board.camera) editor.setCamera(board.camera)
        else fitBoundsInUsableViewport(editor, getPanelBounds(editor), null)
      }, { history: 'ignore', ignoreShapeLock: true }))
      editor.clearHistory()
      canvasBoardIdRef.current = board.id
      // What was just loaded is what is stored.
      unsavedCanvasRef.current?.markSaved()
    } catch {
      // Anything thrown while the board is being put on the canvas is thrown
      // inside editor.run, and tldraw treats that as fatal: its history
      // batch marks the store as possibly corrupted and crashes the editor
      // (its own error screen), even though the transaction itself is rolled
      // back. So no board is trusted on this canvas any more: it stops, and
      // nothing more of it is saved -- not even by the editor's own teardown
      // -- until the page is reloaded (canvasSafety.ts). The outgoing board
      // stays the active one (boardState.ts loadBoard), so the reload opens
      // it as it was last saved. Nothing is reconstructed. (A board that
      // cannot be read at all is refused earlier, by the preflight, with
      // nothing changed.)
      enterUnsafeCanvasMode(editor, 'board-load-failed', true)
      setCallbackStatus(BOARD_LOAD_FAILED_MESSAGE)
      return false
    } finally {
      restoringCanvasRef.current = false
    }
    if (migrate) legacyCleanupRef.current.add(board.id)
    if (stored.status === 'unsupported-version') {
      setCompatibilityHold(editor, board.id)
      setCallbackStatus(NEWER_VERSION_HOLD_MESSAGE)
    } else if (degraded) setCallbackStatus(RECOVERY_DEGRADED_MESSAGE)
    // A board opened from the old memory is saved once in the new form, so
    // it is migrated without waiting for an edit. The old memory goes only
    // when that save has committed (saveNow, legacyCleanupRef).
    if (migrate) {
      if (persistCanvasRef.current) persistCanvasRef.current.request()
      else migrationSaveOnMountRef.current = true
    }
    // The panel is laid out again for this window, which may not be the
    // size of the one it was expanded in: the refit effect below does that.
    // Through the ref, not the value: the panels state is rebuilt whenever a
    // shape changes, and a restore changes every shape. Depending on it here
    // would make the restore re-run itself.
    panelsRef.current.markRestored(board.id)
    return true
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
    //
    // P3B: when a save happens is decided by the scheduler (canvasSaveSchedule.ts:
    // 150 ms after the latest change, at most 1 s after the first one not yet
    // captured) and by a completed gesture (below), both reported from the
    // synchronous dirty-state boundary. Every trigger -- deadline, gesture
    // end, flush, hiding -- comes through saveNow and its checks; none
    // captures by itself.
    let forceNextSave = false
    // The latest capture handed to storage, and the latest one confirmed
    // committed: the Canvas is "saved" only when nothing is left uncaptured and
    // the latest capture has committed (an older one committing says nothing
    // about a newer change).
    let capturedSeq = 0
    let committedSeq = 0
    const canvasStatus = boardsRef.current.saveStatus.source()
    const refreshCanvasStatus = () => {
      const safety = getCanvasSafety()
      // Live changes that may not be saved (a containment stop) are not saved:
      // the label must not say otherwise beside the notice that says so.
      if (safety.status === 'unsafe' && safety.persistenceSuspended) canvasStatus.set('failed')
      // A board held for a newer version is deliberately never written: what is
      // stored is the board as the newer version left it, intact, and the hold
      // notice says so. A camera move on it is not "waiting to be saved".
      else if (getCompatibilityHold() !== null && committedSeq >= capturedSeq) canvasStatus.set('saved')
      else canvasStatus.set(unsavedCanvas.hasUnsavedChanges() || committedSeq < capturedSeq ? 'pending' : 'saved')
    }
    const saveNow = (force = false) => {
      const boardId = canvasBoardIdRef.current
      if (restoringCanvasRef.current || !boardId) { scheduler.settle(); return }
      // After a failed presentation change whose rollback could not be
      // confirmed, the records on the canvas are not trusted, so they are
      // not written over the last good save. See canvasSafety.ts.
      if (!canSaveCanvas()) { scheduler.settle(); return }
      // Nothing changed since the last capture: nothing to write (a deadline
      // or gesture end that a prompt capture already covered).
      if (!force && !forceNextSave && !unsavedCanvas.hasUnsavedChanges()) { scheduler.settle(); return }
      forceNextSave = false
      saveActivity.writes += 1
      // Document, camera and presentation recovery from this one moment, in
      // one queued write (one record put). "Saved" below means captured and
      // queued; the commit is reported through onCommitted.
      const capture = captureBoardSave(editor)
      scheduler.settle()
      const seq = ++capturedSeq
      const settled = () => { committedSeq = Math.max(committedSeq, seq); refreshCanvasStatus() }
      const queued = boardsRef.current.updateDocument(boardId, capture.document, capture.camera, capture.localPresentation, () => {
        // Committed: the board now carries its own recovery, so the browser's
        // old full-screen memory has no authority left and can go.
        if (capture.localPresentation && legacyCleanupRef.current.delete(boardId)) forgetFullScreen(boardId)
        settled()
      }, settled)
      // Not queued (the board is no longer the open one): nothing to wait for.
      if (!queued) committedSeq = Math.max(committedSeq, seq)
      unsavedCanvas.markSaved()
    }
    const scheduler = createCanvasSaveScheduler(() => saveNow())
    // The select tool states of a gesture in progress (see the gesture trigger below).
    const GESTURE_STATES = ['select.translating', 'select.resizing', 'select.rotating', 'select.dragging_handle']
    const unsavedCanvas = createUnsavedCanvasTracker(editor.store, (unsaved) => {
      // A change made by a gesture in progress waits for the gesture's end, or
      // the maximum wait; any other change, for the trailing delay.
      if (unsaved && !restoringCanvasRef.current) scheduler.change(editor.isInAny(...GESTURE_STATES))
      refreshCanvasStatus()
    })
    unsavedCanvasRef.current = unsavedCanvas
    const removeSafetyStatus = subscribeCanvasSafety(refreshCanvasStatus)
    const persist = {
      request: () => { forceNextSave = true; scheduler.change() },
      cancel: () => scheduler.cancel(),
    }
    persistCanvasRef.current = persist
    if (migrationSaveOnMountRef.current) {
      migrationSaveOnMountRef.current = false
      persist.request()
    }
    // A completed gesture -- a panel moved, resized or rotated by hand -- is
    // saved at once rather than after the delay: it is the moment a person
    // has finished, and a page left just after it keeps the result. tldraw
    // emits each input event after its tools have handled it, so when an
    // event finds the select tool no longer translating, resizing, rotating
    // or dragging a handle, the gesture has just completed or been cancelled
    // (a cancel puts the records back through history, which marks the board
    // changed like any edit). The save waits for the current task to end, so
    // the maintenance that follows a change (fits, provenance, queued as
    // microtasks) has settled into the records first. Only a gesture that
    // left the board changed is saved: a click, a selection or a hover is
    // not a change and writes nothing.
    let inGesture = false
    let gestureSave: number | undefined
    const onEditorEvent = () => {
      if (editor.isInAny(...GESTURE_STATES)) { inGesture = true; return }
      if (!inGesture) return
      inGesture = false
      window.clearTimeout(gestureSave)
      gestureSave = window.setTimeout(() => {
        gestureSave = undefined
        if (editorRef.current === editor && unsavedCanvas.hasUnsavedChanges()) saveNow()
      }, 0)
    }
    editor.on('event', onEditorEvent)
    // Escape cancels a gesture inside tldraw's own key handling, which emits no
    // event of its own: the check runs again once a key press has been handled,
    // so a cancelled gesture is saved then, not when the key is released.
    const afterKeyDown = () => { window.setTimeout(onEditorEvent, 0) }
    window.addEventListener('keydown', afterKeyDown, true)
    // A canvas drag must not carry the keyboard into a note (R1). WebKit starts
    // a native text selection when a pointer drag begins on the canvas -- a
    // panel title, a resize handle, the background -- and when that selection
    // reaches the Writing note it focuses the note: after a resize, Undo then
    // undoes writing, and Delete deletes text instead of the selected panel.
    // While tldraw is handling a pointer gesture that did not start in a text
    // field, the browser's selection is not started. Nothing is focused or
    // moved by this; selecting text inside a note, a field or a search box is
    // untouched (the gesture starts there, so tldraw is not pointing).
    const CANVAS_POINTER_STATES = [...GESTURE_STATES, 'select.pointing_shape', 'select.pointing_canvas', 'select.pointing_selection', 'select.pointing_resize_handle', 'select.pointing_rotate_handle', 'select.pointing_handle', 'select.brushing']
    let pointerFromText = false
    const notePointerOrigin = (event: PointerEvent) => { pointerFromText = isTextInputTarget(event.target) }
    const preventCanvasDragSelection = (event: Event) => {
      if (!pointerFromText && editor.isInAny(...CANVAS_POINTER_STATES)) event.preventDefault()
    }
    window.addEventListener('pointerdown', notePointerOrigin, true)
    document.addEventListener('selectstart', preventCanvasDragSelection, true)
    // A flush takes a fresh snapshot rather than only firing a pending save:
    // tldraw delivers store changes on the next animation frame, and a hidden
    // tab has no frames, so a change made just before the tab was hidden may
    // not have reached the listener below at all. The same is true when the
    // tab goes hidden or is closed, so both save directly too.
    const unregisterCanvasFlush = boards.registerCanvasFlush(() => saveNow())
    // A board shared as composed (Step 6B) carries the part of the Canvas the
    // sender could see: the usable area below the toolbar, the same area
    // fitBoundsInUsableViewport fits panels into, in Canvas units. tldraw
    // maps page to screen as screen = (page + camera) * zoom, relative to the
    // viewport; so a region seen with a camera is the usable screen area run
    // back through that. A received region is fitted the same way, uniformly
    // and within the camera's zoom limits, so a window of the same size
    // gives back the sender's own camera.
    const usableArea = () => {
      const bounds = editor.getViewportScreenBounds()
      const viewport = { x: bounds.x, y: bounds.y, w: bounds.w, h: bounds.h }
      const insets = getChromeAwareInsets(chromeRectRef.current?.bottom, viewport)
      return { viewport, insets, usable: getUsableViewport(viewport, insets) }
    }
    const unregisterCanvasFraming = boards.registerCanvasFraming({
      regionFor: (camera) => {
        const { viewport, usable } = usableArea()
        if (!camera || !usable || !(camera.z > 0)) return null
        return { region: {
          x: (usable.x - viewport.x) / camera.z - camera.x,
          y: (usable.y - viewport.y) / camera.z - camera.y,
          w: usable.w / camera.z,
          h: usable.h / camera.z,
        } }
      },
      cameraFor: (framing) => {
        const { viewport, insets } = usableArea()
        const options = editor.getCameraOptions()
        const base = editor.getBaseZoom()
        return calculateFitCamera(framing.region, viewport, insets, options.zoomSteps[0] * base, options.zoomSteps[options.zoomSteps.length - 1] * base)
      },
    })
    const unregisterCanvasPause = boards.registerCanvasPause((paused) => {
      editor.updateInstanceState({ isReadonly: paused })
      if (appRootRef.current) appRootRef.current.inert = paused
    })
    const unregisterCanvasRestore = boards.registerCanvasRestore((board) => {
      prepareCanvasRestore(editor.store, board)
      return () => {
        if (!restoreCanvas(editor, board)) throw new Error(BOARD_LOAD_FAILED_MESSAGE)
      }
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
      // The presentation facts are saved with the board (Step 5): a change to
      // them alone (search put away with no geometry change, its undo) is
      // a change to save, like a change to the document.
      if (!diffChangesBoard(editor.store, changes) && !diffChangesPresentation(changes)) return
      // Counted only (the Developer panel report): saving is scheduled from the
      // change itself, a frame earlier (P3B, the tracker above).
      saveActivity.boardUpdates += 1
    }, { source: 'all', scope: 'all' })
    // A hidden Music panel's music plays on, out of sight (SpotifyEmbedStrip).
    // It asks here whether a panel is only hidden, and is let go of when its
    // panel is deleted.
    setHiddenPanelCheck((panelId) => {
      const shape = getPanelShape(editor, panelId)
      return shape !== undefined && !shape.props.visible
    })
    const removeDeletedMusicListener = editor.store.listen(({ changes }) => {
      for (const record of Object.values(changes.removed)) {
        if (record.typeName === 'shape' && isPanelShape(record)) releaseUnshownPlayer(record.props.panelId)
      }
    }, { scope: 'document' })
    const removeHiddenPersistence = registerHiddenCanvasPersistence(editor.store,
      () => document.visibilityState === 'hidden' && !restoringCanvasRef.current,
      () => saveNow(),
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
    window.myStates = createCanvasApi(editor, () => appStateRef.current, () => apiPresentationRef.current)

    // Keeps the canvas read-only once it has been judged unsafe.
    const removeCanvasSafetyGuard = installCanvasSafetyGuard(editor)
    const presentationRuntime: PresentationRuntime = {
      currentBoardId: () => canvasBoardIdRef.current,
      captureUnsavedBoard: () => {
        const boardId = canvasBoardIdRef.current
        if (!unsavedCanvas.hasUnsavedChanges() || !boardId || restoringCanvasRef.current) return null
        // Taken now, while the board is known to be good; written only if
        // the change that follows fails and board saving has to stop. The
        // document, camera and presentation recovery of this same moment:
        // nothing is read again after a failure.
        const capture = captureBoardSave(editor)
        return () => {
          scheduler.cancel()
          saveActivity.writes += 1
          boardsRef.current.updateDocument(boardId, capture.document, capture.camera, capture.localPresentation)
        }
      },
      reconcileDerivedState: () => syncSelectedPanel(),
      onContained: () => setCallbackStatus(PRESENTATION_CONTAINED_MESSAGE),
    }
    presentationRuntimeRef.current = presentationRuntime
    const maintenance: MaintenanceContext = {
      runtime: presentationRuntime,
      isCurrent: () => canvasBoardIdRef.current !== null && !restoringCanvasRef.current,
    }
    maintenanceContextRef.current = maintenance
    // A full-screen panel keeps filling the window as the window, the camera
    // or the toolbar change (D1, D3), outside the undo history.
    const stopFullScreenMaintenance = startFullScreenMaintenance(editor, { ...maintenance, boundsFor: (target) => fullScreenBoundsForRef.current(target) })
    // Sizes set by hand (see handSizedRef). A record history puts back has
    // been seen before and keeps what it was. A new record is set by hand
    // when its size changed through anything but the app's own presentation
    // writes (classified after publication, in runPresentationCommand), or
    // when it keeps the size of a record that was.
    const removeHandSizeTracker = editor.sideEffects.registerAfterChangeHandler('shape', (previous, next) => {
      if (!isPanelShape(next) || next.props.panel.type !== 'spotify') return
      const seen = seenRecordsRef.current
      seen.add(previous)
      if (seen.has(next)) return
      seen.add(next)
      // The composition token follows every new record, the app's own writes
      // and a change of music included: a layout's geometry does not depend on
      // the music in it (R1: the play button must stay reachable after music
      // is chosen in a layout).
      musicIntentRef.current.set(next, intentOf(previous))
      if (isPresentationWriteInProgress() || restoringCanvasRef.current) return
      const resized = next.props.h !== (previous as PanelShape).props.h || next.props.w !== (previous as PanelShape).props.w
      if (resized || handSizedRef.current.has(previous)) handSizedRef.current.add(next)
      // Moved, rotated, shown, its artwork filled in, its music changed: still
      // the composition -- a layout's geometry does not depend on which music
      // is in it. Resized: the person's own intent from now on.
      if (!resized && composedMarks.has(previous)) composedRef.current.add(next)
    })
    // Decisions kept with a witness (decisionsRef) follow it through ordinary
    // changes -- the next command's facts, a panel moved -- and stay with the
    // objects history puts back.
    const removeReleaseTracker = editor.sideEffects.registerAfterChangeHandler('instance_page_state', (previous, next) => {
      if (previous.meta === next.meta) return
      const seen = seenMetasRef.current
      seen.add(previous.meta)
      if (seen.has(next.meta)) return
      seen.add(next.meta)
      const decisions = decisionsRef.current.get(previous.meta)
      if (decisions) decisionsRef.current.set(next.meta, decisions)
    })
    const removeWitnessTracker = editor.sideEffects.registerAfterChangeHandler('shape', (previous, next) => {
      const seen = seenWitnessRecordsRef.current
      seen.add(previous)
      if (seen.has(next)) return
      seen.add(next)
      const decisions = decisionsRef.current.get(previous)
      if (decisions) decisionsRef.current.set(next, decisions)
    })
    const removeDeletedWitnessTracker = editor.sideEffects.registerAfterDeleteHandler('shape', (record) => {
      if (restoringCanvasRef.current) { deletedWitnessesRef.current.clear(); return }
      if (decisionsRef.current.has(record)) deletedWitnessesRef.current.set(record.id, record)
      else deletedWitnessesRef.current.delete(record.id)
    })
    // A playlist link still waiting for Spotify is overtaken when the Music
    // panel's music changes by any route -- a choice, clearing, undo, redo --
    // seen here as the record changes, before any later answer can land.
    // Geometry, presentation and artwork changes are not a change of music.
    const removeMusicIdentityWatch = editor.sideEffects.registerAfterChangeHandler('shape', (previous, next) => {
      if (!isPanelShape(next) || next.props.panel.type !== 'spotify' || !isPanelShape(previous)) return
      if (musicIdentity(previous as PanelShape) !== musicIdentity(next as PanelShape)) appStateRef.current.spotify.invalidatePendingSelection()
    })
    // A fitted Music panel whose height history has put back from another
    // zoom is fitted again to the player as it is now (category C).
    let fitCheckScheduled = false
    const stopFitMaintenance = react('music fit maintenance', () => {
      for (const shape of editor.getCurrentPageShapes()) {
        if (isPanelShape(shape) && shape.props.panel.type === 'spotify') void shape.props.h
      }
      restoration.getSearchCollapsedPanelIds(editor)
      if (fitCheckScheduled) return
      fitCheckScheduled = true
      queueMicrotask(() => {
        fitCheckScheduled = false
        for (const panelId of fitTargetsRef.current.keys()) maintainPanelFitRef.current(panelId, undefined)
      })
    })
    // Development builds only: lets the browser tests drive the
    // presentation helper directly, beside the panel commands that use it.
    if (import.meta.env.DEV) {
      window.__presentation = {
        prepare: (changes, meta) => preparePresentation(editor, canvasBoardIdRef.current, changes, meta),
        publishPrepared: (prepared, name) => publishPresentation(editor, prepared, name, presentationRuntime),
        publish: (changes, meta, name = 'presentation', overrides = {}) => publishPresentation(editor, preparePresentation(editor, canvasBoardIdRef.current, changes, meta), name, { ...presentationRuntime, ...overrides }),
        safety: getCanvasSafety,
        commands: () => panelCommandsForTestsRef.current,
        // The measured-height step on its own, so tests can put a write
        // between the command and the measurement, or fail the write.
        amendHere: (panelId, render, measure) => publishMeasuredHeight(editor, presentationRuntime, panelId, render, measure),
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
      stopFullScreenMaintenance()
      stopFitMaintenance()
      removeHandSizeTracker()
      removeReleaseTracker()
      removeWitnessTracker()
      removeDeletedWitnessTracker()
      removeMusicIdentityWatch()
      maintenanceContextRef.current = null
      removeCanvasSafetyGuard()
      stopFullScreenProjectionRef.current?.()
      stopFullScreenProjectionRef.current = null
      presentationRuntimeRef.current = null
      unsavedCanvas.dispose()
      unsavedCanvasRef.current = null
      if (import.meta.env.DEV) delete window.__presentation
      unregisterCanvasFlush()
      unregisterCanvasFraming()
      unregisterCanvasPause()
      unregisterCanvasRestore()
      inputEvents.forEach((name) => window.removeEventListener(name, blockInputWhileSaving, true))
      // The scheduler, the gesture trigger and the status all belong to this
      // editor: nothing of them outlives it.
      persist.cancel()
      editor.off('event', onEditorEvent)
      window.removeEventListener('keydown', afterKeyDown, true)
      window.removeEventListener('pointerdown', notePointerOrigin, true)
      document.removeEventListener('selectstart', preventCanvasDragSelection, true)
      window.clearTimeout(gestureSave)
      removeSafetyStatus()
      canvasStatus.set('saved')
      removeCopyHandler()
      persistCanvasRef.current = null
      removeStoreListener()
      removeDeletedMusicListener()
      setHiddenPanelCheck(() => false)
      releaseUnshownPlayers()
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

  // The board's presentation recovery as it is now, with the document and
  // camera of the same moment (Step 5). Provenance is read from the live
  // record objects (handSizedRef): the current record, and the remembered
  // rectangle objects in the facts. Plain copies only.
  const captureBoardSave = useCallback((editor: Editor): { document: TLStoreSnapshot; camera: CanvasCamera; localPresentation: LocalPresentationRecovery } => {
    const document = getSnapshot(editor.store).document
    const camera = boardCameraRef.current?.() ?? editor.getCamera()
    const raw = editor.getCurrentPageState().meta[restoration.PRESENTATION_META_KEY] as { fullScreen?: { panelId?: string; restore?: object }; focus?: Record<string, { restore?: object }> } | undefined
    const classify = (marks: Pick<WeakSet<object>, 'has'>, identities?: WeakMap<object, object>) => {
      const out: Record<string, PanelProvenance> = {}
      for (const shape of editor.getCurrentPageShapes()) {
        if (!isPanelShape(shape) || shape.props.panel.type !== 'spotify') continue
        const panelId = shape.props.panelId
        const entry: PanelProvenance = {}
        // A protected remembered rectangle counts only for the music it was composed with.
        const marked = (rect: object) => marks.has(rect) && (!identities || identities.get(rect) === intentOf(shape))
        if (marks.has(shape)) entry.current = { x: shape.x, y: shape.y, w: shape.props.w, h: shape.props.h, rotation: shape.rotation }
        if (raw?.fullScreen?.panelId === panelId && raw.fullScreen.restore && marked(raw.fullScreen.restore)) entry.fullScreenRestore = true
        const focusRestore = raw?.focus?.[panelId]?.restore
        if (focusRestore && marked(focusRestore)) entry.focusRestore = true
        if (Object.keys(entry).length) out[panelId] = entry
      }
      return out
    }
    const localPresentation = captureLocalPresentationRecovery(restoration.readPresentationRestoration(editor), restoration.readRestorablePanels(editor), classify(handSizedRef.current), classify(composedMarks, composedIdentityRef.current))
    return { document, camera, localPresentation }
  }, [])

  // On opening a board: the captured provenance is attached to the record
  // and rectangle objects just loaded, so maintenance treats sizes set by
  // hand as such from the first moment. A current-size mark attaches only
  // when the loaded record has exactly the captured rectangle: that check is
  // what ties the mark to the state it was captured from.
  const reassociateHandSizes = useCallback((editor: Editor, provenance: Record<string, PanelProvenance>, composition: Record<string, PanelProvenance> = {}) => {
    reassociateMarks(editor, provenance, handSizedRef.current)
    reassociateMarks(editor, composition, composedRef.current, composedIdentityRef.current)
  }, [])
  const reassociateMarks = (editor: Editor, provenance: Record<string, PanelProvenance>, hand: WeakSet<object>, identities?: WeakMap<object, object>) => {
    const raw = editor.getCurrentPageState().meta[restoration.PRESENTATION_META_KEY] as { fullScreen?: { panelId?: string; restore?: object }; focus?: Record<string, { restore?: object }> } | undefined
    for (const [panelId, entry] of Object.entries(provenance)) {
      const shape = getPanelShape(editor, panelId)
      if (!shape) continue
      seenRecordsRef.current.add(shape)
      const current = entry.current
      if (current && current.x === shape.x && current.y === shape.y && current.w === shape.props.w && current.h === shape.props.h && current.rotation === shape.rotation) hand.add(shape)
      // Saved only for the choice of music the panel had then (captureBoardSave), which is the one it opens with.
      const mark = (rect: object) => { hand.add(rect); identities?.set(rect, intentOf(shape)) }
      if (entry.fullScreenRestore && raw?.fullScreen?.panelId === panelId && raw.fullScreen.restore) mark(raw.fullScreen.restore)
      const focusRestore = raw?.focus?.[panelId]?.restore
      if (entry.focusRestore && focusRestore) mark(focusRestore)
    }
  }

  // After a command: a Music record it wrote stays set by hand when it kept
  // the size of one that was (hide, show, stacking), or when it gave back a
  // remembered rectangle taken from one (leaving focus view or full screen).
  // A rectangle a command remembers from such a record is marked too.
  // After a command: hand-set sizes (handSizedRef) and protected composition
  // (composedRef) follow their rectangles through it the same way -- see
  // carryMarks below the component.
  const carryHandSizes = useCallback((prepared: PreparedPresentation, plan: Extract<CommandPlan, { status: 'ready' }>) => {
    const arranged = new Set(plan.arrangement?.participants ?? [])
    carryMarks(prepared, handSizedRef.current, seenRecordsRef.current, undefined, arranged)
    const released = new Set([...(plan.releasesComposition ? prepared.shapes.map((shape) => shape.props.panelId) : []), ...arranged])
    carryMarks(prepared, composedMarks, seenRecordsRef.current, { identities: composedIdentityRef.current, released, intentOf }, arranged)
    const editor = editorRef.current
    if (!editor) return
    const meta = editor.getCurrentPageState().meta
    const metaReplaced = meta !== prepared.originalPageState.meta
    // A released panel whose record the step left as it was: released beneath
    // the step's meta object (decisionsRef). Undo puts the earlier meta back,
    // and the protection with it; redo the later one. A step that left the
    // meta object as it was could not be undone apart from what came before:
    // nothing recorded.
    if (plan.releasesComposition && metaReplaced) {
      const unchanged = prepared.shapes.map((shape) => prepared.originals.get(shape.id)!).filter((original) => editor.store.get(original.id) === original && composedMarks.has(original))
      if (unchanged.length) decide([meta], unchanged, false)
    }
    // An arrangement's Music becomes protected composition (Policy B): the
    // arrangement chose its rectangle. A new record is marked directly -- no
    // earlier history state refers to it. A record the arrangement left as it
    // was (its rectangle already the target) is protected by a decision kept
    // with this step's own new objects, so undoing the arrangement gives back
    // the record as it was classified before. Never marked as set by hand.
    for (const panelId of plan.arrangement?.establishesComposition ?? []) {
      const current = getPanelShape(editor, panelId)
      if (!current || current.props.panel.type !== 'spotify') continue
      const original = prepared.originals.get(current.id)
      if (current !== original) { composedRef.current.add(current); continue }
      if (composedMarks.has(current)) continue
      const written = prepared.shapes.map((shape) => editor.store.get(shape.id)).filter((live): live is NonNullable<typeof live> => !!live && live !== prepared.originals.get(live.id))
      const witnesses: object[] = [...(metaReplaced ? [meta] : []), ...written]
      if (witnesses.length) decide(witnesses, [current], true)
    }
  }, [composedMarks, intentOf, decide])

  // One presentation command: worked out from the board's records as they
  // are now (presentationCommands.ts), then published as one undo step with
  // its restoration facts (presentationPublication.ts). A refused command
  // changes nothing; the reason is shown when the person can act on it.
  // `quiet`: the caller shows ordinary refusals itself (the Layouts picker),
  // so they are not also raised as a toast. The paused-canvas warning and the
  // contained-failure warning are always raised.
  const runPresentationCommand = useCallback((makePlan: (inputs: CommandInputs, editor: Editor) => CommandPlan, options: { quiet?: boolean } = {}): PresentationCommandOutcome => {
    if (!canChangeCanvas()) { setCallbackStatus(canvasPausedMessage()); return { ok: false, reason: 'canvas-unsafe' } }
    const editor = editorRef.current
    const runtime = presentationRuntimeRef.current
    if (!editor || !runtime) return { ok: false, reason: 'not-ready' }
    const plan = makePlan(readCommandInputs(editor), editor)
    if (plan.status === 'refused') {
      const message = presentationRefusalMessage(plan.reason)
      if (message && !options.quiet) setCallbackStatus(message)
      return { ok: false, reason: plan.reason }
    }
    const prepared = preparePresentation(editor, runtime.currentBoardId(), plan.changes, plan.meta, plan.options)
    const result = publishPresentation(editor, prepared, plan.name, runtime)
    if (result.status === 'published') carryHandSizes(prepared, plan)
    if (result.status === 'rejected') {
      const message = presentationRefusalMessage(result.reason)
      if (message && !options.quiet) setCallbackStatus(message)
      return { ok: false, reason: result.reason }
    }
    return { ok: result.status === 'published' || result.status === 'unchanged', reason: result.status }
  }, [carryHandSizes])

  const hidePanel = useCallback((panelId: string) => {
    const outcome = runPresentationCommand((inputs) => planHide(inputs, panelId))
    if (outcome.ok) setSelectedPanelId(null)
    return outcome
  }, [runPresentationCommand])

  const hideSelectedPanel = useCallback(() => {
    const selected = editorRef.current?.getSelectedShapes() ?? []
    if (selected.length === 1 && isPanelShape(selected[0])) hidePanel(selected[0].props.panelId)
  }, [hidePanel])

  // Deleting is tldraw's own deletion, an undo step of its own. The panel's
  // restoration facts stay as they are: while the panel is gone nothing reads
  // them, and undoing the deletion brings panel and facts back together.
  const deletePanel = useCallback((panelId: string) => {
    if (!canChangeCanvas()) { setCallbackStatus(canvasPausedMessage()); return }
    const editor = editorRef.current
    const shape = editor ? getPanelShape(editor, panelId) : undefined
    if (!editor || !shape) return
    editor.markHistoryStoppingPoint('delete panel')
    editor.deleteShapes([shape.id])
  }, [])

  // The one full-screen calculation: activation, switching, redo and the
  // maintenance below all use it, so a stable window gives the same numbers
  // every time and nothing is written twice. The toolbar is flush to the top
  // of the window whenever a panel is full screen, so its flush height --
  // not the height it has while floating -- is what the page has to clear.
  const fullScreenBoundsFor = useCallback((editor: Editor) => {
    const viewport = editor.getViewportScreenBounds()
    const flushHeight = toolbarFlushHeight.get()
    return getFullScreenPanelLayout(
      { x: viewport.x, y: viewport.y, w: viewport.w, h: viewport.h },
      flushHeight === null ? undefined : viewport.y + flushHeight,
      (point) => editor.screenToPage(point),
    )
  }, [toolbarFlushHeight])
  const fullScreenBoundsForRef = useRef(fullScreenBoundsFor)
  fullScreenBoundsForRef.current = fullScreenBoundsFor

  // Full screen on or off. If another panel is full screen, it goes back to
  // its own size in the same step. The expanded panel comes to the front, as
  // part of that step.
  const togglePanelFullScreen = useCallback((panelId: string) => (
    runPresentationCommand((inputs, editor) => planFullScreenToggle(inputs, panelId, fullScreenBoundsFor(editor)))
  ), [runPresentationCommand, fullScreenBoundsFor])


  // A command whose result is only known once drawn (Music's focus view,
  // putting its search away): published, then drawn, measured, and the
  // measured height published into the same undo step
  // (presentationAmendment.ts). The command's own change stands whatever
  // happens to the height; what happened is reported, never hidden.
  // Whether playing music may reshape this Music panel (SpotifyPanel). Its
  // rectangle is protected; or it fills the window in full screen -- that
  // rectangle follows the window and is never itself protected -- over a
  // protected rectangle, composed with the music it has now, that leaving
  // full screen gives back.
  const isCompositionProtected = useCallback((panelId: string) => {
    const editor = editorRef.current
    const shape = editor ? getPanelShape(editor, panelId) : undefined
    if (!editor || !shape) return false
    if (composedMarks.has(shape)) return true
    const raw = editor.getCurrentPageState().meta[restoration.PRESENTATION_META_KEY] as { fullScreen?: { panelId?: string; restore?: object } } | undefined
    const restore = raw?.fullScreen?.panelId === panelId ? raw.fullScreen.restore : undefined
    return !!restore && composedRef.current.has(restore) && composedIdentityRef.current.get(restore) === intentOf(shape)
  }, [composedMarks, intentOf])

  const runMeasuredCommand = useCallback((makePlan: (inputs: CommandInputs, editor: Editor) => CommandPlan, panelId: string, expect: (editor: Editor) => FitExpectation | null): PresentationCommandOutcome => {
    const outcome = runPresentationCommand(makePlan)
    const editor = editorRef.current
    const runtime = presentationRuntimeRef.current
    if (outcome.reason !== 'published' || !editor || !runtime) return outcome
    const expectation = expect(editor)
    if (!expectation) return outcome
    const measurer = fitMeasurersRef.current.get(panelId)
    const result: MeasuredHeightResult = measurer
      ? publishMeasuredHeight(editor, runtime, panelId, () => flushSync(() => {}), (current) => measurer(expectation, current))
      : { status: 'unavailable' }
    if (result.status === 'applied') fitTargetsRef.current.set(panelId, result.h)
    if (result.status === 'unsafe') setCallbackStatus(CANVAS_PAUSED_MESSAGE)
    return { ...outcome, amendment: result.status }
  }, [runPresentationCommand])

  // Focus view on or off. Music's resizes the panel and remembers where it
  // was, then fits it to its player in the same step; the others only switch
  // the view. Leaving Music's focus view while the panel is also full screen
  // leaves both, in one step.
  const togglePanelFocusView = useCallback((panelId: string) => (
    runMeasuredCommand((inputs, editor) => {
      const view = editor.getViewportPageBounds()
      return planFocusToggle(inputs, panelId, { minX: view.minX, maxX: view.maxX, inset: 12 / editor.getZoomLevel() })
    }, panelId, (editor) => {
      const shape = getPanelShape(editor, panelId)
      return shape?.props.panel.type === 'spotify' && shape.props.focusView ? 'focus' : null
    })
  ), [runMeasuredCommand])

  // Music's search put away (D2): one step with the panel fitted to what is
  // left. Also what coming back from Spotify's own page does (D4).
  // A panel placed by a layout keeps the size the layout gave it (Policy B),
  // as the fit kept up afterwards already does (writePanelFit): shrinking it
  // to the player would leave a hole in the composition.
  const hideSearch = useCallback((panelId: string) => (
    runMeasuredCommand((inputs) => planHideSearch(inputs, panelId), panelId, (editor) => (getPanelShape(editor, panelId)?.props.focusView || isCompositionProtected(panelId) ? null : 'search-hidden'))
  ), [runMeasuredCommand, isCompositionProtected])

  // Music's search shown again (D2, D5, D6): one step.
  const showSearch = useCallback((panelId: string) => (
    runPresentationCommand((inputs) => planShowSearch(inputs, panelId))
  ), [runPresentationCommand])

  // Clearing a Music panel's music: with no music the search shows, so a
  // collapsed search ends in the same step.
  const clearMusic = useCallback((panelId: string) => (
    runPresentationCommand((inputs, editor) => {
      const shape = getPanelShape(editor, panelId)
      if (!shape || shape.props.panel.type !== 'spotify') return { status: 'refused', reason: 'not-applicable' }
      const panel = { type: 'spotify', config: { ...shape.props.panel.config, playlist: { ...defaultSpotifyPlaylistReference }, track: null } } as typeof shape.props.panel
      return planClearMusic(inputs, panelId, panel)
    })
  ), [runPresentationCommand])

  // A new panel starts short and grows when first used (D8): called for the
  // genuine event -- the first letters typed into Music's search -- as an
  // undo step of its own. Choosing music grows it inside the choice's own
  // write instead (panelStore.ts updatePanelConfig).
  const expandPanelFromStartingHeightForId = useCallback((panelId: string) => {
    const editor = editorRef.current
    const shape = editor ? getPanelShape(editor, panelId) : undefined
    if (!shape) return
    const definition = getPanelDefinition(shape.props.panel.type)
    if (definition.startingHeight === null) return
    runPresentationCommand((inputs) => planStartingExpansion(inputs, panelId, definition.startingHeight!, definition.defaultLayout.h))
  }, [runPresentationCommand])

  // Keeping a fitted Music panel fitted as its player changes size on screen
  // (canvas zoom) or after undo or redo put back a height fitted at another
  // zoom. Outside the undo history (category C). A size set by hand is left
  // alone (D6), whatever its height (handSizedRef).
  const maintainPanelFit = useCallback((panelId: string, measure: ((currentHeight: number) => number | undefined) | undefined) => {
    const editor = editorRef.current
    const context = maintenanceContextRef.current
    if (!editor || !context) return
    // Measured against the height the shape has now, so the number kept is
    // what the player needs whatever height history later puts back.
    const current = getPanelShape(editor, panelId)
    const reportedTarget = measure && current ? measure(current.props.h) : undefined
    if (reportedTarget !== undefined && Number.isFinite(reportedTarget)) fitTargetsRef.current.set(panelId, Math.round(reportedTarget))
    // The write waits for the call that prompted it to finish -- never inside
    // another write, nor inside a command's measured-height step, where it
    // would be taken for an intervening change (presentationAmendment.ts) --
    // and decides then, from the records as they are.
    queueMicrotask(() => writePanelFitRef.current(panelId))
  }, [])
  const writePanelFit = useCallback((panelId: string) => {
    const editor = editorRef.current
    const context = maintenanceContextRef.current
    if (!editor || !context) return
    const target = fitTargetsRef.current.get(panelId)
    const shape = getPanelShape(editor, panelId)
    if (!shape || target === undefined || shape.props.panel.type !== 'spotify') return
    const treatment = shape.props.focusView || restoration.getSearchCollapsedPanelIds(editor).has(panelId)
    if (!treatment || restoration.getActiveFullScreenPanelId(editor) === panelId || shape.props.h === target) return
    if (handSizedRef.current.has(shape) || composedMarks.has(shape)) return
    // Not retried for the same record and height after a contained failure
    // (the rollback would wake it again: a loop); any new input tries again.
    const failed = failedFitRef.current.get(panelId)
    if (failed && failed.shape === shape && failed.h === target) return
    const result = writeMaintainedGeometry(editor, context, panelId, { h: target })
    if (result === 'contained') failedFitRef.current.set(panelId, { shape, h: target })
    else failedFitRef.current.delete(panelId)
  }, [])
  const maintainPanelFitRef = useRef(maintainPanelFit)
  maintainPanelFitRef.current = maintainPanelFit
  const writePanelFitRef = useRef(writePanelFit)
  writePanelFitRef.current = writePanelFit

  const registerFitMeasurer = useCallback((panelId: string, measure: (expect: FitExpectation, currentHeight: number) => number | undefined) => {
    fitMeasurersRef.current.set(panelId, measure)
    return () => {
      if (fitMeasurersRef.current.get(panelId) !== measure) return
      fitMeasurersRef.current.delete(panelId)
      // A panel no longer drawn on the canvas reports again when it is.
      fitTargetsRef.current.delete(panelId)
    }
  }, [])

  const collapsedSearchKey = useValue('collapsed Music searches', () => {
    const editor = isCanvasReady ? editorRef.current : null
    return editor ? [...restoration.getSearchCollapsedPanelIds(editor)].sort().join('\n') : ''
  }, [isCanvasReady])
  const collapsedSearches = useMemo(() => new Set(collapsedSearchKey ? collapsedSearchKey.split('\n') : []), [collapsedSearchKey])

  // The panel's canonical place and size, out of full screen and focus view,
  // in one step.
  const restorePanelDefaultSizeForId = useCallback((panelId: string) => (
    runPresentationCommand((inputs) => planRestoreDefault(inputs, panelId, 'canonical'))
  ), [runPresentationCommand])

  const addPanel = useCallback((panelType: PanelType) => {
    if (!canChangeCanvas()) { setCallbackStatus(canvasPausedMessage()); return }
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

  // Showing a hidden panel: shown, unlocked and in front, in one step.
  const restorePanel = useCallback((panelId: string) => (
    runPresentationCommand((inputs) => planShow(inputs, panelId))
  ), [runPresentationCommand])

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

  // Same rule as the panel header's restore, but in place: the default size
  // where the panel stands, out of full screen and focus view, in one step.
  const resetSelectedPanel = useCallback(() => {
    if (!canChangeCanvas()) { setCallbackStatus(canvasPausedMessage()); return }
    const editor = editorRef.current
    const selected = editor?.getSelectedShapes() ?? []
    if (!editor || selected.length !== 1 || !isPanelShape(selected[0])) {
      setCallbackStatus('Select exactly one panel to reset its size.')
      return
    }
    setCallbackStatus(null)
    const panelId = (selected[0] as PanelShape).props.panelId
    return runPresentationCommand((inputs) => planRestoreDefault(inputs, panelId, 'in-place'))
  }, [runPresentationCommand])

  // A layout arrangement (Stage 2A; arrangement.ts): an explicit choice of
  // panels placed by a layout definition, every other panel hidden, as one
  // undo step. Planned from the board as it is at this moment, so a choice
  // made earlier (in a picker, say) is checked against fresh records, then
  // published like every command. The camera is not touched. Not offered in
  // the interface yet (the catalogue and picker come later).
  const applyArrangement = useCallback((definition: ArrangementDefinition, assignment: ArrangementAssignment, options: { quiet?: boolean } = {}): ArrangementOutcome => {
    let refusal: ArrangementOutcome | null = null
    const outcome = runPresentationCommand((inputs) => {
      const result = planArrangement(inputs, assignment, definition)
      if (result.status === 'refused') {
        refusal = { ok: false, reason: result.reason, ...(result.panelIds ? { panelIds: result.panelIds } : {}), ...(result.detail ? { detail: result.detail } : {}) }
        return { status: 'refused', reason: 'not-applicable' }
      }
      return result.plan
    }, options)
    return refusal ?? { ok: outcome.ok, reason: outcome.reason }
  }, [runPresentationCommand])

  // The Layouts picker (Stage 2C; LayoutPicker.tsx). Drafts are offered in
  // development only, so a production build offers approved layouts and,
  // while none is approved, no Layouts control at all.
  const availableLayouts = useMemo(() => getAvailableLayoutPresets({ includeDrafts: import.meta.env.DEV }), [])
  // A board that cannot be changed here (a newer version's board, a shared
  // board still loading) offers no layouts rather than refusing one.
  const isCanvasReadonly = useValue('canvas read-only', () => (isCanvasReady ? editorRef.current?.getIsReadonly() ?? false : false), [isCanvasReady])
  const readLayoutInputs = useCallback((): LayoutMatchingInputs | null => {
    const editor = editorRef.current
    if (!editor) return null
    const selectedPanelIds = editor.getSelectedShapes().filter(isPanelShape).map((shape) => (shape as PanelShape).props.panelId)
    return { ...readCommandInputs(editor), boardId: canvasBoardIdRef.current, selectedPanelIds }
  }, [])
  // A panel told apart by its own content. Read here, in the page, and shown
  // only in the chooser: never sent anywhere.
  const describeLayoutPanel = useCallback((panelId: string) => {
    const editor = editorRef.current
    const shape = editor ? getPanelShape(editor, panelId) : undefined
    if (!shape) return { label: 'Panel', visible: false }
    const content = shape.props.panel
    return { label: layoutPanelLabel(content, panelId, appStateRef.current), visible: shape.props.visible }
  }, [])

  // A layout chosen in the picker, and then, only if the arranged panels are
  // not all on screen, the view moved to show them: panned, and zoomed out no
  // further than needed, never in. Not an undo step (as after Reset panel
  // layout), so undo puts the panels back and leaves the view. The
  // arrangement operation itself still never touches the camera.
  const applyLayout = useCallback((definition: ArrangementDefinition, assignment: ArrangementAssignment): ArrangementOutcome => {
    // The picker says why a layout was refused; no second message as a toast.
    const outcome = applyArrangement(definition, assignment, { quiet: true })
    const editor = editorRef.current
    // Only a published arrangement moves the view. A refusal changed nothing,
    // and choosing the layout already in place ('unchanged') is a quiet no-op,
    // not a request to fit.
    if (outcome.ok && outcome.reason === 'published' && editor) {
      const viewport = editor.getViewportScreenBounds()
      const screen = { x: viewport.x, y: viewport.y, w: viewport.w, h: viewport.h }
      const insets = getChromeAwareInsets(chromeRectRef.current?.bottom, screen)
      // The participants as they now stand: their final ordinary rectangles,
      // not the layout's empty slots, its reference size or anything hidden.
      const participants = new Set(Object.values(assignment))
      const bounds = getCollectiveBounds(listPanelShapes(editor)
        .filter((shape) => participants.has(shape.props.panelId) && shape.props.visible)
        .map((shape) => editor.getShapePageBounds(shape))
        .filter((rect): rect is NonNullable<typeof rect> => Boolean(rect)))
      if (!isWithinUsableViewport(bounds, editor.getCamera(), screen, insets)) fitEditorToBounds(editor, bounds, insets, { noZoomIn: true })
    }
    return outcome
  }, [applyArrangement])

  const resetPanelLayout = useCallback(() => {
    // A board held for a newer version (canvasSafety.ts) may be reset: that
    // is the deliberate way to edit it here. Nothing else lifts the hold.
    const held = getCompatibilityHold()
    const continuing = held !== null && held === canvasBoardIdRef.current && getCanvasSafety().status === 'ok'
    if (!canChangeCanvas() && !continuing) { setCallbackStatus(canvasPausedMessage()); return }
    const editor = editorRef.current
    if (!editor) {
      setCallbackStatus('The canvas is not ready yet.')
      return
    }
    const confirmed = window.confirm(continuing
      ? 'Reset panel layout and edit this board here? Its full-screen, focus view and search settings from the newer version of my-states will be replaced: every panel goes back to its original position and size, and hidden panels come back. Your Spotify, images, and notes are kept.'
      : 'Reset panel layout? This puts every panel back to its original position and size, and brings back any hidden panels. Your Spotify, images, and notes are kept.')
    if (!confirmed) return

    setCallbackStatus(null)
    if (continuing) {
      setCompatibilityHold(editor, null)
      editor.updateInstanceState({ isReadonly: false })
    }
    // Every panel back at its original size and place, upright, shown, out
    // of the focus view, nothing selected, every remembered size forgotten:
    // one step. The view then frames the panels (not an undo step).
    const outcome = runPresentationCommand((inputs) => planResetLayout(inputs))
    if (!outcome.ok) {
      // Not continued after all: held again, so nothing is saved and the
      // stored board stays as the newer version left it.
      if (continuing && canvasBoardIdRef.current === held) setCompatibilityHold(editor, held)
      return
    }
    // Continued: saved at once with what this version writes, the reset
    // board and its (empty) presentation facts in one record, even when the
    // layout was already the original one and nothing on the canvas moved.
    if (continuing) persistCanvasRef.current?.request()
    setSelectedPanelId(null)
    fitBoundsInUsableViewport(editor, getPanelBounds(editor), chromeRectRef.current)
  }, [runPresentationCommand])

  // The same commands for myStates.dispatch (canvasApi.ts), so an agent's
  // focus view or hide goes through exactly what the menus do.
  apiPresentationRef.current = {
    setFocusView: (panelId, focusView) => {
      const shape = editorRef.current ? getPanelShape(editorRef.current, panelId) : undefined
      if (!shape || shape.props.focusView === focusView) return { ok: true, reason: 'unchanged' }
      return togglePanelFocusView(panelId)
    },
    setVisible: (panelId, visible) => (visible ? restorePanel(panelId) : hidePanel(panelId)),
  }
  if (import.meta.env.DEV) {
    panelCommandsForTestsRef.current = { togglePanelFullScreen, togglePanelFocusView, hidePanel, restorePanel, deletePanel, restorePanelDefaultSize: restorePanelDefaultSizeForId, resetSelectedPanel, resetPanelLayout, hideSearch, showSearch, clearMusic, expandPanelFromStartingHeight: expandPanelFromStartingHeightForId, isCompositionProtected, applyArrangement }
  }

  const togglePanMode = useCallback(() => {
    const editor = editorRef.current
    if (!editor) return

    const nextIsPanMode = editor.getCurrentToolId() !== 'hand'
    editor.setCurrentTool(nextIsPanMode ? 'hand' : 'select')
    setIsPanMode(nextIsPanMode)
  }, [])

  const handleChromeMeasure = useCallback((rect: AppChromeRect) => {
    chromeRectRef.current = rect
    if (toolbarFlushHeight.get() !== rect.flushHeight) toolbarFlushHeight.set(rect.flushHeight)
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
    layouts: {
      available: availableLayouts,
      boardId: boards.activeBoard?.id ?? null,
      readInputs: readLayoutInputs,
      describePanel: describeLayoutPanel,
      apply: applyLayout,
      disabled: isCanvasReadonly,
    },
  }

  // One board is one page, so tldraw's "Move to page" has nowhere to move a
  // panel to. Declaring the limit hides that submenu instead of leaving a
  // dead end in the menu.
  // createTextOnCanvasDoubleClick: tldraw makes an empty text shape, already
  // being edited, when the canvas is double-clicked -- including a double-click
  // (or two quick clicks) on a panel's title, which tldraw reads as the canvas.
  // That hidden editor then took the keyboard: Delete no longer reached the
  // selected panel, and typing left stray text on a canvas meant to hold only
  // panels (see uiOverrides below; P2F).
  const editorOptions = useMemo(() => ({ maxPages: 1, createTextOnCanvasDoubleClick: false }), [])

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
      <PanelCommandsProvider commands={{ hidePanel, deletePanel, togglePanelFullScreen, restorePanelDefaultSize: restorePanelDefaultSizeForId, isPanelFullScreen: (panelId) => panelId === fullScreenPanelId, togglePanelFocusView, expandPanelFromStartingHeight: expandPanelFromStartingHeightForId, hideSearch, showSearch, clearMusic, isSearchCollapsed: (panelId) => collapsedSearches.has(panelId), isCompositionProtected, registerFitMeasurer, reportPanelFit: maintainPanelFit, menuLayer: canvasMenuLayer }}>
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
      {momentView.isOn ? <p className="moment-view-hint" role="status">Drag the picture to choose what shows, scroll to zoom. Take your screenshot, then press <kbd>Esc</kbd> to go back</p> : null}
      <ThemeCredit url={appearance.effective.definition.inspiredBy} fullScreen={Boolean(fullScreenPanelId)} />
      {displayedArchitectureReport ? <PanelArchitectureReportView report={displayedArchitectureReport} onClose={() => setArchitectureReport(null)} /> : null}
      {isWelcomeVisible ? <WelcomeCard onClose={closeWelcome} onOpenHelp={openHelpFromWelcome} /> : null}
      <HelpAbout isOpen={isHelpAboutOpen} onClose={closeHelpAbout} returnFocusRef={helpAboutReturnFocusRef} onShowWelcome={showWelcomeAgain} />
      <AppSettings isOpen={isSettingsOpen} onClose={closeSettings} returnFocusRef={settingsReturnFocusRef} onOpenArchitectureReport={openArchitectureReport} onOpenLayoutAuthoring={import.meta.env.DEV ? () => setIsLayoutAuthoringOpen(true) : undefined} />
      {LayoutAuthoringDialog && isLayoutAuthoringOpen && editorRef.current ? (
        <Suspense fallback={null}>
          <LayoutAuthoringDialog editor={editorRef.current} applyArrangement={applyArrangement} onClose={() => setIsLayoutAuthoringOpen(false)} />
        </Suspense>
      ) : null}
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

function fitBoundsInUsableViewport(editor: Editor, bounds: ReturnType<typeof getPanelBounds>, chromeRect: AppChromeRect | null) {
  const viewport = editor.getViewportScreenBounds()
  return fitEditorToBounds(
    editor,
    bounds,
    getChromeAwareInsets(chromeRect?.bottom, { x: viewport.x, y: viewport.y, w: viewport.w, h: viewport.h }),
  )
}

/**
 * After a command, a classification of Music rectangles -- set by hand
 * (handSizedRef) or protected composition (composedRef) -- follows each
 * rectangle through it: onto a remembered rectangle taken from a marked
 * record; onto a record that keeps a marked record's size, or is given back
 * a marked remembered rectangle; and onto a remembered rectangle the command
 * re-created unchanged.
 *
 * For composition (`composition` given): protection does not survive the
 * panel's music changing, by a command or beneath it; a remembered rectangle
 * is given back protected only for the choice of music it was composed
 * with (`composition.identities`, `composition.intentOf`); and nothing is carried onto the panels of a
 * command that sets a new size on the person's request (`released`).
 */
function carryMarks(
  prepared: PreparedPresentation,
  hand: { has(record: object): boolean; add(record: object): unknown },
  seen: WeakSet<object>,
  composition?: { identities: WeakMap<object, object>; released: ReadonlySet<string>; intentOf: (record: object) => object },
  arranged: ReadonlySet<string> = new Set(),
) {
    const restoresOf = (meta: unknown, panelId: string): object[] => {
      const facts = (meta as Record<string, unknown> | undefined)?.[restoration.PRESENTATION_META_KEY] as { fullScreen?: { panelId?: string; restore?: object }; focus?: Record<string, { restore?: object }> } | undefined
      const found: object[] = []
      if (facts?.fullScreen?.panelId === panelId && facts.fullScreen.restore) found.push(facts.fullScreen.restore)
      const focus = facts?.focus?.[panelId]?.restore
      if (focus) found.push(focus)
      return found
    }
    // A command reads the facts afresh (parseRestorationState), so an entry it
    // did not change is published as a new object holding the same rectangle:
    // a hand-set rectangle beneath focus view, re-created when full screen is
    // entered on top, for example. The mark follows the remembered rectangle
    // in its place -- the same kind of entry, for the same panel, with the
    // same values -- never a different rectangle and never one never marked.
    const slotsOf = (meta: unknown) => {
      const facts = (meta as Record<string, unknown> | undefined)?.[restoration.PRESENTATION_META_KEY] as { fullScreen?: { panelId?: string; restore?: object }; focus?: Record<string, { restore?: object }> } | undefined
      const slots = new Map<string, object>()
      if (facts?.fullScreen?.panelId && facts.fullScreen.restore) slots.set(`full-screen:${facts.fullScreen.panelId}`, facts.fullScreen.restore)
      for (const [panelId, entry] of Object.entries(facts?.focus ?? {})) if (entry?.restore) slots.set(`focus:${panelId}`, entry.restore)
      return slots
    }
    const sameRect = (left: object, right: object) => {
      const a = left as Record<string, unknown>
      const b = right as Record<string, unknown>
      return (['x', 'y', 'w', 'h', 'rotation'] as const).every((key) => a[key] === b[key])
    }
    const released = composition?.released ?? new Set<string>()
    const beforeSlots = slotsOf(prepared.originalPageState.meta)
    for (const [slot, rect] of slotsOf(prepared.pageState.meta)) {
      if (released.has(slot.slice(slot.indexOf(':') + 1))) continue
      const earlier = beforeSlots.get(slot)
      if (earlier && earlier !== rect && hand.has(earlier) && sameRect(earlier, rect)) {
        hand.add(rect)
        const identity = composition?.identities.get(earlier)
        if (identity !== undefined) composition!.identities.set(rect, identity)
      }
    }
    for (const next of prepared.shapes) {
      if (next.props.panel.type !== 'spotify') continue
      const previous = prepared.originals.get(next.id)!
      seen.add(next)
      // A panel a layout arrangement placed has a rectangle the arrangement
      // chose, not one given back: a size set by hand stays only where the
      // arrangement kept that same size; nothing remembered is given back.
      if (arranged.has(next.props.panelId)) {
        if (!composition && next.props.w === previous.props.w && next.props.h === previous.props.h && hand.has(previous)) hand.add(next)
        continue
      }
      if (released.has(next.props.panelId)) continue
      // Composition protection outlasts the music, as a size set by hand
      // does: a command that clears the music leaves it.
      const before = restoresOf(prepared.originalPageState.meta, next.props.panelId)
      const after = restoresOf(prepared.pageState.meta, next.props.panelId)
      if (hand.has(previous)) for (const rect of after) {
        if (before.includes(rect)) continue
        hand.add(rect)
        composition?.identities.set(rect, composition.intentOf(previous))
      }
      const sameSize = next.props.w === previous.props.w && next.props.h === previous.props.h
      const givenBack = before.filter((rect) => !after.includes(rect)).some((rect) => {
        const r = rect as { x: number; y: number; w: number; h: number }
        // Composition: only for the music it was composed with. Music changed
        // beneath the presentation leaves the rectangle as it was, for undo,
        // and gives it back unprotected.
        if (composition && composition.identities.get(rect) !== composition.intentOf(next)) return false
        return hand.has(rect) && r.x === next.x && r.y === next.y && r.w === next.props.w && r.h === next.props.h
      })
      if ((sameSize && hand.has(previous)) || givenBack) hand.add(next)
    }
}
