import { DBSchema, deleteDB, openDB } from 'idb'
import type {
  CanvasCamera,
  CanvasState,
  Board,
  BoardDraft,
  BoardImage,
  BoardSummary,
  Note,
  Panel,
  PanelType,
  RecoveredFrom,
} from './types'
import { createId } from './utils'
import { createRevision } from './noteRevision'
import { getPanelDefinition } from './panelRegistry'
import { normalizeDraftPanel } from './panelInput'
import { documentFromDraft } from './panelStore'
import { BOARD_SCHEMA_VERSION } from './boardSchema'
import {
  emptyLocalPresentationRecovery,
  parseLocalPresentationRecovery,
  protectReceivedComposition,
  remapPortablePresentation,
  restorablePanelsOfDocument,
  validateRecoveryForPanels,
  type LocalPresentationRecovery,
  type PortableFraming,
  type PortablePresentation,
  type StoredRecoveryRead,
} from './presentationRecovery'
import { DEFAULT_MODE_PREFERENCE, DEFAULT_THEME_ID, isBuiltInThemeId } from './themes/registry'
import type { AppearanceSettings, StoredTheme, ThemeDefinition, ThemeModePreference } from './themes/types'
export { BOARD_SCHEMA_VERSION } from './boardSchema'
export { normalizeSlideshowSettings } from './panelRegistry'

export { DEFAULT_SLIDESHOW_ZOOM, defaultSlideshowSettings, defaultSpotifyPlaylistReference } from './panelRegistry'

/**
 * The my-states database. Version 1 (2026-09-13) read nothing written by
 * earlier builds: the decision was taken that saved work from before this
 * schema does not carry over, so there is no upgrade path from the earlier
 * `music-images-canvas` database, and a rollback finds that database exactly
 * as it left it (unless this build has already removed it, below).
 *
 * Version 2 (2026-09-15) adds the `themes` store and changes nothing else:
 * every version-1 store and record is kept as it was. A version-1 build
 * opening this database afterwards is refused by IndexedDB with a
 * VersionError, which the handler below turns into a message; nothing is
 * lost, but that build cannot read it.
 */
const DB_NAME = 'my-states'
const DB_VERSION = 3
const ACTIVE_BOARD_KEY = 'active-board-id'
const GLOBAL_THEME_KEY = 'global-theme-id'
const THEME_MODE_KEY = 'theme-mode-preference'
/** What earlier builds left in the browser, removed once by this one. */
const previousGeneration = {
  database: 'music-images-canvas',
  localStorageKeys: [
    'mic:canvas', 'mic:slideshow', 'mic:spotify-playlist', 'mic:last-note-id',
    // A Spotify sign-in from when the Music panel could connect an account
    // (see docs/spotify-sdk-approach.md). The tokens are no longer used, and a
    // token nothing uses should not sit in the browser.
    'mic:spotify-tokens', 'mic:spotify-code-verifier', 'mic:spotify-state',
  ],
}

export const boardLimits = {
  maxImageCount: 200,
  maxImageBytes: 25 * 1024 * 1024,
  maxTotalImageBytes: 250 * 1024 * 1024,
  maxArchiveBytes: 260 * 1024 * 1024,
} as const

interface BoardAssetRecord extends BoardImage {
  blob: Blob
}

interface PreferenceRecord {
  key: string
  value: string
}

export function createPanel<Type extends PanelType>(type: Type): Panel<Type> {
  return { id: createId('panel'), type, config: getPanelDefinition(type).createConfig(), visible: true, focusView: false } as Panel<Type>
}

// A new board keeps the established three-panel workspace. Optional panel
// kinds such as Video are added through the registry-driven Add panel menu.
const DEFAULT_PANEL_TYPES = ['slideshow', 'notes', 'spotify'] as const satisfies readonly PanelType[]

/** The core panels a brand-new board starts with. */
export function createDefaultPanels(): Panel[] {
  return DEFAULT_PANEL_TYPES.map((type) => createPanel(type))
}

export interface ImportedBoardContent {
  name: string
  /** The theme the archive pinned, installed or not; see `Board.themeId`. */
  themeId?: string
  panels: Panel[]
  canvas: CanvasState | null
  notes: Array<Pick<Note, 'id' | 'title' | 'content' | 'createdAt' | 'updatedAt'>>
  assets: Array<Omit<BoardImage, 'boardId'> & { blob: Blob }>
  /**
   * How the board was presented, under this content's own panel ids: carried
   * by a board shared as composed (Step 6B). Turned into the new board's
   * local recovery when it is imported; never stored as such.
   */
  presentation?: PortablePresentation
}

export interface ImportOptions {
  /**
   * The camera the new board opens with, from the sender's framing, worked
   * out for the viewport the board is received in (App.tsx). Written with
   * the board, so it is used exactly once: from then on the board's own
   * saved camera is the person's.
   */
  initialCamera?: (framing: PortableFraming) => CanvasCamera | null
}

/** What became of a received presentation. */
export type ImportedPresentation =
  /** Nothing was carried. */
  | 'none'
  /** Everything carried was restored. */
  | 'complete'
  /** Some of it could not be used; the rest was. */
  | 'partial'

/**
 * A board as this browser stores it: the application's `Board` plus what is
 * local to this device (Stage 1, Step 5). `local` never leaves storage.ts as
 * part of a `Board`: reads strip it at run time (a structural type alone
 * would not), and the board's portable content (archives, duplicates) is
 * built from the document, not from this record.
 */
interface StoredBoardRecord extends Board {
  local?: {
    /**
     * The board's temporary presentation, captured with the document it goes
     * with and written in the same put (presentationRecovery.ts). Absent on a
     * board saved before Step 5 (not yet migrated); a valid value with no
     * facts means nothing is active.
     */
    presentationRecovery?: unknown
  }
}

/** The application-facing board: the stored record without what is local to this device. */
function toBoard(record: StoredBoardRecord): Board {
  const { local: _local, ...board } = record
  return board
}

/**
 * What was stored beside each board as it was read, for the code that opens
 * it (App.tsx restoreCanvas). Keyed by the returned board object, so it
 * belongs to exactly that read; it is never written back from here.
 */
const recoveryByBoard = new WeakMap<Board, StoredRecoveryRead>()

/** The local presentation recovery stored with this board when it was read, or 'absent' for a board not read by getBoard. */
export function storedRecoveryOf(board: Board): StoredRecoveryRead {
  return recoveryByBoard.get(board) ?? { status: 'absent' }
}

function withStoredRecovery(record: StoredBoardRecord): Board {
  const board = toBoard(record)
  recoveryByBoard.set(board, parseLocalPresentationRecovery(record.local?.presentationRecovery))
  return board
}

/**
 * The same board with only metadata changed (a new name, a theme): it was
 * read from, and so goes with, the same stored document and recovery as
 * `source`. For the copies boardState.ts makes of the active board, so that
 * an object spread does not lose the association (storedRecoveryOf would
 * otherwise read 'absent': not migrated).
 */
export function withRecoveryOf<T extends Board>(copy: T, source: Board): T {
  const read = recoveryByBoard.get(source)
  if (read) recoveryByBoard.set(copy, read)
  return copy
}

interface MyStatesDb extends DBSchema {
  boards: {
    key: string
    value: StoredBoardRecord
    indexes: {
      'by-updated': number
    }
  }
  notes: {
    key: string
    value: Note
    indexes: {
      'by-board-updated': [string, number]
    }
  }
  assets: {
    key: string
    value: BoardAssetRecord
    indexes: {
      'by-board': string
    }
  }
  directoryHandles: {
    key: string
    value: {
      id: string
      boardId: string
      panelId: string
      name: string
      handle: FileSystemDirectoryHandle
    }
    indexes: {
      'by-board': string
    }
  }
  preferences: {
    key: string
    value: PreferenceRecord
  }
  themes: {
    key: string
    value: StoredTheme
  }
  shareImports: {
    key: string
    value: { shareId: string; boardId: string }
  }
}

let storageStatus: string | null = null
const storageStatusListeners = new Set<(status: string | null) => void>()
export const getStorageStatus = () => storageStatus
export function subscribeStorageStatus(listener: (status: string | null) => void) {
  storageStatusListeners.add(listener)
  listener(storageStatus)
  return () => { storageStatusListeners.delete(listener) }
}
function reportStorageStatus(status: string | null) {
  storageStatus = status
  storageStatusListeners.forEach((listener) => listener(status))
}

const dbPromise = openDB<MyStatesDb>(DB_NAME, DB_VERSION, {
  upgrade(db, oldVersion) {
    if (oldVersion < 1) {
      db.createObjectStore('boards', { keyPath: 'id' }).createIndex('by-updated', 'updatedAt')
      db.createObjectStore('notes', { keyPath: 'id' }).createIndex('by-board-updated', ['boardId', 'updatedAt'])
      db.createObjectStore('assets', { keyPath: 'id' }).createIndex('by-board', 'boardId')
      db.createObjectStore('directoryHandles', { keyPath: 'id' }).createIndex('by-board', 'boardId')
      db.createObjectStore('preferences', { keyPath: 'key' })
    }
    if (oldVersion < 2) {
      db.createObjectStore('themes', { keyPath: 'id' })
    }
    if (oldVersion < 3) {
      db.createObjectStore('shareImports', { keyPath: 'shareId' })
    }
  },
  blocking() {
    // A newer build in another tab is waiting to upgrade the database. Do
    // not close automatically: this page may have unsaved edits.
    reportStorageStatus('Another my-states version is waiting. Save or export your work here, then close this tab.')
  },
  terminated() {
    reportStorageStatus('The connection to your saved work was interrupted. Keep this tab open and export your work if possible.')
  },
})
void dbPromise.then(() => reportStorageStatus(null), (error: unknown) => {
  reportStorageStatus(error instanceof DOMException && error.name === 'VersionError'
    ? 'Your saved work needs a newer version of my-states. Open the latest version; do not clear your browser data.'
    : 'Could not open your saved work. Your browser data has not been removed.')
})

/**
 * Best effort, never awaited by anything the user waits on: the earlier
 * database can hold hundreds of megabytes of image bytes, and an old tab
 * that still has it open simply delays the deletion until it closes.
 */
function discardPreviousGeneration() {
  for (const key of previousGeneration.localStorageKeys) window.localStorage.removeItem(key)
  void deleteDB(previousGeneration.database).catch(() => {})
}

/**
 * A board has its document from creation: the draft (a new board's
 * defaults, or an imported archive) is normalised, then built into a real
 * tldraw document directly, with no editor and no intermediate stored
 * shape. The canvas loads it exactly as it would one of its own saves.
 */
function makeBoard(name: string, draft: BoardDraft = { panels: createDefaultPanels(), canvas: null }, themeId?: string): StoredBoardRecord {
  const now = Date.now()
  const normalized = { ...draft, panels: draft.panels.map(normalizeDraftPanel) }
  return {
    // A new board (created, imported, duplicated or received) starts with
    // nothing temporary, said explicitly so it is never read as a board
    // saved before Step 5.
    local: { presentationRecovery: emptyLocalPresentationRecovery() },
    id: createId('board'),
    name: normalizeBoardName(name),
    schemaVersion: BOARD_SCHEMA_VERSION,
    createdAt: now,
    updatedAt: now,
    camera: normalized.canvas?.camera ?? null,
    document: documentFromDraft(normalized),
    ...withThemeId(themeId),
  }
}

/** `themeId` is present only when set: a board that follows the global theme stays byte-identical to one written before themes existed. */
function withThemeId(themeId: string | null | undefined): Pick<Board, 'themeId'> {
  return themeId ? { themeId } : {}
}

let initialization: Promise<{ boards: BoardSummary[]; activeBoardId: string }> | null = null

/**
 * Runs once per page. The work below is check-then-create, and React's
 * development double-invoke of effects (or two callers in one page) would
 * otherwise both find no boards and both create "A new board". One
 * promise is shared; a failure clears it so a reload can retry.
 */
export function initializeBoards() {
  if (!initialization) {
    initialization = runInitialization().catch((error) => {
      initialization = null
      throw error
    })
  }
  return initialization
}

async function runInitialization() {
  const db = await dbPromise
  discardPreviousGeneration()

  let boards = await getBoardSummaries()
  if (!boards.length) {
    const board = await createBoard('A new board')
    boards = [board]
  }

  const activePreference = await db.get('preferences', ACTIVE_BOARD_KEY)
  const activeBoardId = boards.some((board) => board.id === activePreference?.value)
    ? activePreference?.value ?? boards[0].id
    : boards[0].id

  if (activePreference?.value !== activeBoardId) {
    await db.put('preferences', { key: ACTIVE_BOARD_KEY, value: activeBoardId })
  }

  return { boards, activeBoardId }
}

export async function getBoard(boardId: string) {
  const db = await dbPromise
  const record = await db.get('boards', boardId)
  return record ? withStoredRecovery(checkBoardSchema(record) as StoredBoardRecord) : undefined
}

export async function createBoard(name: string) {
  const db = await dbPromise
  const record = makeBoard(name)
  await db.put('boards', record)
  return withStoredRecovery(record)
}

/**
 * A board-document save that can never succeed by trying again (P3B): the
 * board is gone, or was saved by a newer version of the app. A retry must
 * not repeat it, and nothing may recreate or downgrade the board.
 */
export class BoardWriteRejected extends Error {
  readonly name = 'BoardWriteRejected'
  constructor(readonly reason: 'board-missing' | 'newer-version', message: string) {
    super(message)
  }
}

/**
 * The canvas has produced the document for a board; the draft has done its
 * job. Read and replace in one transaction so a slow save cannot overwrite a
 * rename or a deletion that landed in between.
 */
/**
 * `localPresentation` is the board's presentation recovery captured with this
 * document (App.tsx saveNow): written in the same record put, so the stored
 * document and what it needs to be read correctly never disagree. Undefined
 * keeps whatever the record has (a recovery written by a newer build is not
 * replaced).
 */
export async function saveBoardDocument(boardId: string, document: Board['document'], camera: Board['camera'], localPresentation?: LocalPresentationRecovery) {
  const db = await dbPromise
  const tx = db.transaction('boards', 'readwrite')
  // Observe tx.done even if an individual request rejects first.
  const done = tx.done
  void done.catch(() => {})
  const current = await tx.store.get(boardId)
  if (!current) throw new BoardWriteRejected('board-missing', 'This board no longer exists. Your changes have not been saved.')
  if (current.schemaVersion > BOARD_SCHEMA_VERSION) throw new BoardWriteRejected('newer-version', 'This board needs a newer version of my-states.')
  // Every field the record has is named here: a field left out would be
  // dropped by the next canvas save, silently, moments after any drag.
  const local = localPresentation ? { ...current.local, presentationRecovery: localPresentation } : current.local
  const next: StoredBoardRecord = {
    id: current.id, name: current.name, createdAt: current.createdAt,
    schemaVersion: BOARD_SCHEMA_VERSION, document, camera, updatedAt: Date.now(),
    ...withThemeId(current.themeId),
    ...(local ? { local } : {}),
  }
  await tx.store.put(next)
  await done
  return withStoredRecovery(next)
}

/** Rename only metadata, in the same transaction as its read. A slow rename
 * must never replace a newer canvas with an older whole-board object. */
export async function renameBoard(boardId: string, name: string) {
  const db = await dbPromise
  const tx = db.transaction('boards', 'readwrite')
  const done = tx.done
  void done.catch(() => {})
  const current = await tx.store.get(boardId)
  if (!current) throw new Error('This board no longer exists.')
  const next = { ...current, name: normalizeBoardName(name), updatedAt: Date.now() }
  await tx.store.put(next)
  await done
  return withStoredRecovery(next)
}

/**
 * Pins a theme to a board, or with null returns it to the global theme.
 * Metadata only, in the same transaction as its read, for the same reason
 * as rename. The id is stored whether or not the theme is installed.
 */
export async function setBoardTheme(boardId: string, themeId: string | null) {
  const db = await dbPromise
  const tx = db.transaction('boards', 'readwrite')
  const done = tx.done
  void done.catch(() => {})
  const current = await tx.store.get(boardId)
  if (!current) throw new Error('This board no longer exists.')
  const { themeId: _previous, ...rest } = current
  const next: StoredBoardRecord = { ...rest, ...withThemeId(themeId), updatedAt: Date.now() }
  await tx.store.put(next)
  await done
  return withStoredRecovery(next)
}

export async function setActiveBoardId(boardId: string) {
  const db = await dbPromise
  await db.put('preferences', { key: ACTIVE_BOARD_KEY, value: boardId })
}

export async function deleteBoard(boardId: string) {
  const db = await dbPromise
  const tx = db.transaction(['boards', 'notes', 'assets', 'directoryHandles', 'preferences'], 'readwrite')
  const noteIds = await tx.objectStore('notes').index('by-board-updated').getAllKeys(IDBKeyRange.bound([boardId, 0], [boardId, Number.MAX_SAFE_INTEGER]))
  const assetIds = await tx.objectStore('assets').index('by-board').getAllKeys(boardId)
  const handleIds = await tx.objectStore('directoryHandles').index('by-board').getAllKeys(boardId)

  await Promise.all([
    ...noteIds.map((id) => tx.objectStore('notes').delete(id)),
    ...assetIds.map((id) => tx.objectStore('assets').delete(id)),
    ...handleIds.map((id) => tx.objectStore('directoryHandles').delete(id)),
    tx.objectStore('boards').delete(boardId),
  ])

  const active = await tx.objectStore('preferences').get(ACTIVE_BOARD_KEY)
  if (active?.value === boardId) {
    await tx.objectStore('preferences').delete(ACTIVE_BOARD_KEY)
  }
  await tx.done
}

async function importBoardContentAtomic(content: ImportedBoardContent, shareId?: string, embeddedTheme?: ThemeDefinition, options: ImportOptions = {}) {
  if (shareId !== undefined && !/^[a-f0-9]{48}$/.test(shareId)) throw new Error('Invalid share ID.')
  validateAssets(content.assets)
  const sourceNoteIds = new Set<string>()
  for (const note of content.notes) {
    if (!note.id || sourceNoteIds.has(note.id)) throw new Error('The board bundle contains duplicate note IDs.')
    sourceNoteIds.add(note.id)
  }

  // Archive content is input, not trusted because it unpacked: every panel
  // is projected onto known keys and validated, and every identity is
  // reissued so an import can never collide with what is already stored.
  const sourcePanels = enforceSingletonPanels(content.panels.map(normalizeDraftPanel))
  const panelIdMap = new Map(sourcePanels.map((panel) => [panel.id, createId('panel')]))
  const noteIdMap = new Map(content.notes.map((note) => [note.id, createId('note')]))
  const panels = sourcePanels.map((panel): Panel => {
    const id = panelIdMap.get(panel.id)!
    if (panel.type !== 'notes') return { ...panel, id }
    // A Notes panel names its note by the note's new id; a reference to a
    // note the archive does not carry is dropped rather than kept dangling.
    const activeNoteId = panel.config.activeNoteId ? noteIdMap.get(panel.config.activeNoteId) ?? null : null
    return { ...panel, id, config: { activeNoteId } }
  })
  const tx = (await dbPromise).transaction(['boards', 'notes', 'assets', 'shareImports', 'themes'], 'readwrite')
  const done = tx.done
  void done.catch(() => {})
  try {
  let themeId = content.themeId
  let importedTheme: { name: string; outcome: ThemeImportOutcome } | undefined
  if (embeddedTheme) {
    const store = tx.objectStore('themes')
    let id = embeddedTheme.id
    let outcome: ThemeImportOutcome = 'added'
    for (let suffix = 2; ; suffix += 1) {
      const existing = isBuiltInThemeId(id) ? undefined : await store.get(id)
      if (!isBuiltInThemeId(id) && !existing) break
      if (existing && sameDefinition(existing.definition, embeddedTheme)) {
        themeId = existing.id
        importedTheme = { name: existing.name, outcome: 'existing' }
        break
      }
      id = `${embeddedTheme.id}-${suffix}`
      outcome = 'renamed'
    }
    if (!importedTheme) {
      const now = Date.now()
      const theme: StoredTheme = {
        id, name: embeddedTheme.name, version: embeddedTheme.version, schemaVersion: embeddedTheme.schemaVersion,
        source: 'imported', definition: id === embeddedTheme.id ? embeddedTheme : { ...embeddedTheme, id },
        createdAt: now, updatedAt: now,
      }
      await store.add(theme)
      themeId = id
      importedTheme = { name: theme.name, outcome }
    }
  }
  const record = makeBoard(content.name, { panels, canvas: remapLayouts(content.canvas, panelIdMap) }, themeId)
  // A board shared as composed brings how it was presented: put under the
  // new panel ids with the importer's own map (a panel left out has its
  // facts dropped, never moved), checked against the document just built,
  // and stored as the new board's recovery in this same put -- so the board
  // never exists without what undoes its presentation.
  let presentation: ImportedPresentation = 'none'
  if (content.presentation) {
    const remapped = remapPortablePresentation(content.presentation, panelIdMap)
    const checked = validateRecoveryForPanels(remapped.recovery, restorablePanelsOfDocument(record.document))
    const recovery: LocalPresentationRecovery = { version: 1, facts: checked.facts }
    if (Object.keys(checked.provenance).length) recovery.provenance = checked.provenance
    // Its Music arrives as composed, and stays so until the person changes
    // its size or its music (Policy B): protected from the app's own refits,
    // from the first moment the board exists.
    const composition = protectReceivedComposition(record.document, checked)
    if (Object.keys(composition).length) recovery.composition = composition
    record.local = { presentationRecovery: recovery }
    presentation = remapped.unmapped.length || checked.dropped.length ? 'partial' : 'complete'
    const camera = remapped.framing ? options.initialCamera?.(remapped.framing) : null
    if (camera && [camera.x, camera.y, camera.z].every(Number.isFinite) && camera.z > 0) record.camera = { x: camera.x, y: camera.y, z: camera.z }
  }
  const board = withStoredRecovery(record)
  // The unique share ID and board are committed together. A concurrent tab's
  // duplicate add aborts this entire transaction, including its new board.
  if (shareId) await tx.objectStore('shareImports').add({ shareId, boardId: board.id })
  await tx.objectStore('boards').put(record)

  for (const { recoveredFrom: _local, ...note } of content.notes as Note[]) {
    await tx.objectStore('notes').put({
      ...note,
      id: noteIdMap.get(note.id) ?? createId('note'),
      boardId: board.id,
      // A fresh version of its own: nothing of the source's local lineage comes along.
      revision: createRevision(note.content),
    })
  }

  for (const asset of content.assets) {
    const panelIds = asset.panelIds
      ?.flatMap((panelId) => panelIdMap.has(panelId) ? [panelIdMap.get(panelId)!] : [])
    await tx.objectStore('assets').put({
      ...asset,
      id: createId('image'),
      boardId: board.id,
      ...(asset.panelId && panelIdMap.has(asset.panelId) ? { panelId: panelIdMap.get(asset.panelId)! } : {}),
      ...(panelIds?.length ? { panelIds } : {}),
    })
  }

  await done
  return { board, importedTheme, presentation }
  } catch (error) {
    try { tx.abort() } catch { /* The transaction may already have aborted. */ }
    throw error
  }
}

export async function importBoardContent(content: ImportedBoardContent, shareId?: string) {
  return (await importBoardContentAtomic(content, shareId)).board
}

/** The same import, saying what became of a received presentation (Step 6B). */
export async function importBoardContentWithPresentation(content: ImportedBoardContent, shareId?: string, options: ImportOptions = {}) {
  return importBoardContentAtomic(content, shareId, undefined, options)
}

export async function importBoardContentWithTheme(content: ImportedBoardContent, shareId: string | undefined, embeddedTheme: ThemeDefinition, options: ImportOptions = {}) {
  return importBoardContentAtomic(content, shareId, embeddedTheme, options)
}

export async function getSharedBoardId(shareId: string): Promise<string | null> {
  if (!/^[a-f0-9]{48}$/.test(shareId)) return null
  const tx = (await dbPromise).transaction(['shareImports', 'boards'], 'readwrite')
  const mapping = await tx.objectStore('shareImports').get(shareId)
  if (!mapping) { await tx.done; return null }
  const board = await tx.objectStore('boards').get(mapping.boardId)
  if (!board) await tx.objectStore('shareImports').delete(shareId)
  await tx.done
  return board ? mapping.boardId : null
}

export async function getBoardSummaries(): Promise<BoardSummary[]> {
  // Listing is metadata-only. One damaged or newer unopened document must
  // not prevent a user from finding the other boards.
  const db = await dbPromise
  return (await db.getAllFromIndex('boards', 'by-updated'))
    .map(({ id, name, updatedAt, themeId }): BoardSummary => ({ id, name, updatedAt, ...withThemeId(themeId) }))
    .sort((left, right) => right.updatedAt - left.updatedAt)
}

export async function getNotes(boardId: string) {
  const db = await dbPromise
  const notes = await db.getAllFromIndex('notes', 'by-board-updated', IDBKeyRange.bound([boardId, 0], [boardId, Number.MAX_SAFE_INTEGER]))
  return notes.sort((a, b) => b.updatedAt - a.updatedAt)
}

/**
 * Note writes that must not create what they only mean to change (P2).
 *
 * An ordinary save from an editor is an update: the board and the note must
 * still exist, and the note must still belong to that board, all checked in
 * the same transaction as the write, so a deletion in another tab between
 * the check and the write is impossible. A plain `put` would quietly recreate
 * a note deleted elsewhere, or write a note for a board that no longer exists.
 *
 * Creation is its own operation and checks the board the same way.
 */
export class NoteWriteRejected extends Error {
  constructor(readonly reason: 'note-missing' | 'board-missing' | 'wrong-board' | 'note-exists', message: string) {
    super(message)
    this.name = 'NoteWriteRejected'
  }
}

const NOTE_GONE_MESSAGE = 'This note was deleted, so your latest writing in it cannot be saved. Copy anything you still need from it.'
const BOARD_GONE_MESSAGE = 'This board was deleted, so your latest writing on it cannot be saved. Copy anything you still need from it.'

/** Creates a note: its board must exist, and no note may already have its id. */
export async function createNoteRecord(note: Note) {
  const db = await dbPromise
  const tx = db.transaction(['boards', 'notes'], 'readwrite')
  const done = tx.done
  void done.catch(() => {})
  try {
    if (!(await tx.objectStore('boards').getKey(note.boardId))) throw new NoteWriteRejected('board-missing', BOARD_GONE_MESSAGE)
    if (await tx.objectStore('notes').getKey(note.id)) throw new NoteWriteRejected('note-exists', 'A note with this identity already exists.')
    await tx.objectStore('notes').add(note)
    await done
  } catch (error) {
    try { tx.abort() } catch { /* already finished */ }
    throw error
  }
}

/**
 * The page and editing lineage a save comes from, and the edit generation it
 * holds (P2F). Given, an update is refused when the stored note was put back
 * from a recovery copy of a later generation of this same lineage: the save is
 * older writing that recovery has already replaced.
 */
export interface NoteWriteOrigin { writerId: string; lineageId: string; generation: number }

export type NoteUpdateOutcome = { status: 'written' } | { status: 'superseded'; note: Note }

/** Updates an existing note: the board and the note must exist and belong together. Never creates. */
export async function updateNoteRecord(note: Note, origin?: NoteWriteOrigin): Promise<NoteUpdateOutcome> {
  const db = await dbPromise
  const tx = db.transaction(['boards', 'notes'], 'readwrite')
  const done = tx.done
  void done.catch(() => {})
  try {
    if (!(await tx.objectStore('boards').getKey(note.boardId))) throw new NoteWriteRejected('board-missing', BOARD_GONE_MESSAGE)
    const existing = await tx.objectStore('notes').get(note.id)
    if (!existing) throw new NoteWriteRejected('note-missing', NOTE_GONE_MESSAGE)
    if (existing.boardId !== note.boardId) throw new NoteWriteRejected('wrong-board', 'This note belongs to a different board.')
    const recovered = existing.recoveredFrom
    if (origin && recovered && recovered.writerId === origin.writerId && recovered.lineageId === origin.lineageId && recovered.generation >= origin.generation) {
      await done
      return { status: 'superseded', note: existing }
    }
    // An ordinary save is newer writing of its own: the recovery stamp goes.
    const { recoveredFrom: _cleared, ...written } = note
    await tx.objectStore('notes').put(written)
    await done
    return { status: 'written' }
  } catch (error) {
    try { tx.abort() } catch { /* already finished */ }
    throw error
  }
}

export type RecoveredNoteOutcome =
  | { status: 'applied'; note: Note }
  | { status: 'unchanged'; note: Note }
  | { status: 'conflict'; note: Note }
  | { status: 'note-missing' }
  | { status: 'board-missing' }

/**
 * Writes recovered content only if the committed note is still a version the
 * recovered writing was made from (`accepts`, decided by the caller from the
 * copy's lineage). Check and write are one transaction: a save from another
 * tab cannot land in between. A note or board that no longer exists is never
 * recreated. The written version records where it came from (`recoveredFrom`),
 * so an older save from the same editing cannot replace it afterwards.
 */
export async function applyRecoveredNote(recovered: { noteId: string; boardId: string; content: string; title: string; revision: string; recoveredFrom: RecoveredFrom; accepts: (committed: Note) => boolean }): Promise<RecoveredNoteOutcome> {
  const db = await dbPromise
  const tx = db.transaction(['boards', 'notes'], 'readwrite')
  const done = tx.done
  void done.catch(() => {})
  try {
    if (!(await tx.objectStore('boards').getKey(recovered.boardId))) { await done; return { status: 'board-missing' } }
    const existing = await tx.objectStore('notes').get(recovered.noteId)
    if (!existing || existing.boardId !== recovered.boardId) { await done; return { status: 'note-missing' } }
    // Already holds exactly this writing (a recovery applied before cleanup was interrupted, or saved normally).
    if (existing.content === recovered.content) { await done; return { status: 'unchanged', note: existing } }
    if (!recovered.accepts(existing)) { await done; return { status: 'conflict', note: existing } }
    // Written as Markdown, with no stored document: the editor reads the
    // Markdown, which carries everything the editor can hold (P2 report, G).
    const { document: _replaced, ...rest } = existing
    const note: Note = { ...rest, content: recovered.content, title: recovered.title, updatedAt: Date.now(), revision: recovered.revision, recoveredFrom: recovered.recoveredFrom }
    await tx.objectStore('notes').put(note)
    await done
    return { status: 'applied', note }
  } catch (error) {
    try { tx.abort() } catch { /* already finished */ }
    throw error
  }
}

/** One note as stored, read in its own transaction. */
export async function getNote(id: string) {
  const db = await dbPromise
  return db.get('notes', id)
}

/** Whether a board record exists. */
export async function boardExists(id: string) {
  const db = await dbPromise
  return (await db.getKey('boards', id)) !== undefined
}

export async function deleteNote(id: string) {
  const db = await dbPromise
  await db.delete('notes', id)
}

export async function getBoardAssets(boardId: string, panelId?: string) {
  const db = await dbPromise
  const assets = await db.getAllFromIndex('assets', 'by-board', boardId)
  return panelId
    ? assets.filter((asset) => asset.panelIds?.includes(panelId) || (!asset.panelIds?.length && (!asset.panelId || asset.panelId === panelId)))
    : assets
}

export async function saveBoardAssets(boardId: string, assets: Array<Omit<BoardImage, 'boardId'> & { blob: Blob }>, panelId?: string) {
  validateAssets(assets)
  const db = await dbPromise
  const tx = db.transaction('assets', 'readwrite')
  for (const asset of assets) {
    await tx.store.put({ ...asset, boardId, ...(panelId ? { panelId } : {}) })
  }
  await tx.done
}

export async function replaceBoardAssets(boardId: string, assets: Array<Omit<BoardImage, 'boardId'> & { blob: Blob }>, panelId?: string) {
  validateAssets(assets)
  const db = await dbPromise
  const tx = db.transaction('assets', 'readwrite')
  const existing = await tx.store.index('by-board').getAll(boardId)
  for (const asset of existing) {
    if (!panelId) {
      await tx.store.delete(asset.id)
      continue
    }
    if (asset.panelIds?.includes(panelId)) {
      const panelIds = asset.panelIds.filter((candidate) => candidate !== panelId)
      if (panelIds.length) await tx.store.put({ ...asset, panelIds })
      else await tx.store.delete(asset.id)
      continue
    }
    if (!asset.panelIds?.length && (!asset.panelId || asset.panelId === panelId)) await tx.store.delete(asset.id)
  }
  for (const asset of assets) {
    await tx.store.put({ ...asset, boardId, ...(panelId ? { panelId } : {}) })
  }
  await tx.done
}

/*
 * Themes. Built-ins live in the bundle (themes/registry.ts) and are never
 * written here; this store holds only what the user imported. A built-in id
 * is never written, so an import cannot shadow the library.
 */

export async function listStoredThemes(): Promise<StoredTheme[]> {
  const db = await dbPromise
  return (await db.getAll('themes')).sort((left, right) => left.name.localeCompare(right.name))
}

export async function getStoredTheme(id: string) {
  const db = await dbPromise
  return db.get('themes', id)
}

export type ThemeImportOutcome = 'added' | 'renamed' | 'existing'

/**
 * Stores an imported theme under an id that is free. The definition's own
 * id is used when nothing has it; a built-in id, or an id already taken by
 * a stored theme with different content, gets a numeric suffix. An identical
 * theme already stored is returned as it is, so importing the same archive
 * twice does not grow the library.
 */
export async function importStoredTheme(definition: ThemeDefinition, source: StoredTheme['source'] = 'imported'): Promise<{ theme: StoredTheme; outcome: ThemeImportOutcome }> {
  const db = await dbPromise
  const tx = db.transaction('themes', 'readwrite')
  const done = tx.done
  void done.catch(() => {})
  let id = definition.id
  let outcome: ThemeImportOutcome = 'added'
  for (let suffix = 2; ; suffix += 1) {
    const existing = isBuiltInThemeId(id) ? undefined : await tx.store.get(id)
    if (!isBuiltInThemeId(id) && !existing) break
    if (existing && sameDefinition(existing.definition, definition)) {
      await done
      return { theme: existing, outcome: 'existing' }
    }
    id = `${definition.id}-${suffix}`
    outcome = 'renamed'
  }
  const now = Date.now()
  const theme: StoredTheme = {
    id, name: definition.name, version: definition.version, schemaVersion: definition.schemaVersion,
    source, definition: id === definition.id ? definition : { ...definition, id },
    createdAt: now, updatedAt: now,
  }
  await tx.store.put(theme)
  await done
  return { theme, outcome }
}

export async function deleteStoredTheme(id: string) {
  if (isBuiltInThemeId(id)) throw new Error('Built-in themes cannot be deleted.')
  const db = await dbPromise
  const tx = db.transaction(['themes', 'preferences'], 'readwrite')
  await tx.objectStore('themes').delete(id)
  // The global choice must always name an installed theme.
  const global = await tx.objectStore('preferences').get(GLOBAL_THEME_KEY)
  if (global?.value === id) await writeGlobalThemeId(tx.objectStore('preferences'), DEFAULT_THEME_ID)
  await tx.done
}

/** Same theme apart from the id it was stored under. */
function sameDefinition(left: ThemeDefinition, right: ThemeDefinition) {
  return stableJson({ ...left, id: '' }) === stableJson({ ...right, id: '' })
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stableJson((value as Record<string, unknown>)[key])}`).join(',')}}`
  }
  return JSON.stringify(value)
}

const themeModePreferences = new Set<string>(['system', 'light', 'dark'])

/** The appearance settings, with the built-in defaults where nothing is stored. */
export async function getAppearanceSettings(): Promise<AppearanceSettings> {
  const db = await dbPromise
  const [theme, mode] = await Promise.all([db.get('preferences', GLOBAL_THEME_KEY), db.get('preferences', THEME_MODE_KEY)])
  return {
    globalThemeId: theme?.value || DEFAULT_THEME_ID,
    modePreference: mode && themeModePreferences.has(mode.value) ? mode.value as ThemeModePreference : DEFAULT_MODE_PREFERENCE,
  }
}

export async function setGlobalThemeId(themeId: string) {
  const db = await dbPromise
  const tx = db.transaction('preferences', 'readwrite')
  await writeGlobalThemeId(tx.store, themeId)
  await tx.done
}

/** The one write of the global theme choice; a caller with a transaction of its own (deleting a theme) passes its store. */
function writeGlobalThemeId(preferences: { put(value: PreferenceRecord): Promise<unknown> }, themeId: string) {
  return preferences.put({ key: GLOBAL_THEME_KEY, value: themeId })
}

export async function setThemeModePreference(preference: ThemeModePreference) {
  const db = await dbPromise
  await db.put('preferences', { key: THEME_MODE_KEY, value: preference })
}

function validateAssets(assets: Array<Omit<BoardImage, 'boardId'> & { blob: Blob }>) {
  if (assets.length > boardLimits.maxImageCount) {
    throw new Error(`A board can contain at most ${boardLimits.maxImageCount} images.`)
  }

  let total = 0
  for (const asset of assets) {
    if (asset.panelIds !== undefined && (!Array.isArray(asset.panelIds) || asset.panelIds.some((panelId) => typeof panelId !== 'string'))) {
      throw new Error(`${asset.filename} has invalid panel references.`)
    }
    if (asset.blob.size > boardLimits.maxImageBytes) {
      throw new Error(`${asset.filename} exceeds the ${formatBytes(boardLimits.maxImageBytes)} per-image limit.`)
    }
    total += asset.blob.size
  }

  if (total > boardLimits.maxTotalImageBytes) {
    throw new Error(`Images exceed the ${formatBytes(boardLimits.maxTotalImageBytes)} per-board limit.`)
  }
}

/**
 * Reading never rewrites a stored board. A board written by a newer build
 * is refused as such, so that build's data is left for it to read.
 */
function checkBoardSchema(board: Board): Board {
  if (board.schemaVersion > BOARD_SCHEMA_VERSION) throw new Error('This board needs a newer version of my-states. Its stored data has not been changed.')
  if (board.schemaVersion !== BOARD_SCHEMA_VERSION) throw new Error('This board has an unsupported format. Its stored data has not been changed.')
  return board
}

/** At most one panel of a singleton kind (the registry says which kinds are singleton); later ones are dropped. */
function enforceSingletonPanels(panels: Panel[]): Panel[] {
  const seen = new Set<PanelType>()
  return panels.filter((panel) => {
    if (!getPanelDefinition(panel.type).singleton) return true
    if (seen.has(panel.type)) return false
    seen.add(panel.type)
    return true
  })
}

const panelDirectoryKey = (boardId: string, panelId: string) => `${boardId}:${panelId}`

export async function savePanelDirectoryHandle(boardId: string, panelId: string, handle: FileSystemDirectoryHandle) {
  const db = await dbPromise
  await db.put('directoryHandles', { id: panelDirectoryKey(boardId, panelId), boardId, panelId, name: handle.name, handle })
}

export async function getPanelDirectoryHandle(boardId: string, panelId: string) {
  const db = await dbPromise
  return db.get('directoryHandles', panelDirectoryKey(boardId, panelId))
}

export async function clearPanelDirectoryHandle(boardId: string, panelId: string) {
  const db = await dbPromise
  await db.delete('directoryHandles', panelDirectoryKey(boardId, panelId))
}

/** Layouts follow their panels' reissued ids; a layout for no panel is dropped. */
function remapLayouts(canvas: CanvasState | null, panelIdMap: Map<string, string>): CanvasState | null {
  if (!canvas) return null
  return {
    camera: canvas.camera,
    panels: canvas.panels.flatMap((layout) => {
      const panelId = panelIdMap.get(layout.panelId)
      return panelId ? [{
        panelId,
        x: layout.x,
        y: layout.y,
        w: layout.w,
        h: layout.h,
        ...(typeof layout.rotation === 'number' && Number.isFinite(layout.rotation) ? { rotation: layout.rotation } : {}),
        ...(typeof layout.order === 'number' && Number.isFinite(layout.order) ? { order: layout.order } : {}),
      }] : []
    }),
  }
}

function normalizeBoardName(name: string) {
  return name.trim().slice(0, 80) || 'Untitled board'
}

function formatBytes(bytes: number) {
  return `${Math.round(bytes / 1024 / 1024)} MB`
}
