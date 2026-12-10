import type { TLStoreSnapshot } from 'tldraw'

/**
 * The configuration each kind of panel carries. This map is the one place a
 * panel type is declared for the type system; the registry in
 * panelRegistry.ts and the component table in PanelShape.tsx are both keyed
 * by it, so adding a key here is what makes the compiler ask for the rest.
 */
export interface PanelConfigs {
  spotify: { playlist: SpotifyPlaylistReference; track?: SpotifySavedTrack | null }
  slideshow: SlideshowSettings
  notes: { activeNoteId: string | null }
  video: { selectedVideoId: string | null }
}

export type PanelType = keyof PanelConfigs
export type PanelConfig<T extends PanelType = PanelType> = PanelConfigs[T]

/** A panel's type and configuration together, discriminated on `type`. */
export type PanelContent<T extends PanelType = PanelType> = { [K in PanelType]: { type: K; config: PanelConfigs[K] } }[T]

export interface PanelLayout {
  panelId: string
  x: number
  y: number
  w: number
  h: number
  rotation?: number
  order?: number
}

export interface CanvasState {
  camera: {
    x: number
    y: number
    z: number
  }
  panels: PanelLayout[]
}

export interface PanelBase {
  /** Stable application identity; notes, image assets and folder handles are keyed by it. */
  id: string
  visible: boolean
  /** True keeps the Music panel's playback controls only. */
  focusView: boolean
}

/**
 * A panel as the app reads it. The tldraw shape is the record of truth: this
 * is a view of the shape's props, produced by panelStore.ts, and a panel is
 * changed by writing the shape, never by writing one of these.
 */
export type Panel<T extends PanelType = PanelType> = PanelBase & PanelContent<T>

export interface SlideshowSettings {
  folderName: string | null
  imageSource: ImageCollectionSource
  currentIndex: number
  intervalMs: number
  transitionMs: number
  shuffle: boolean
  zoom: number
}

export type ImageCollectionSource =
  | { type: 'none' }
  | { type: 'session-assets' }
  | { type: 'bundled'; collectionId: string }
  | { type: 'curated'; collectionSlug: string }

export interface ImageMetadata {
  name: string
  size: number
  lastModified: number
  width: number | null
  height: number | null
}

export interface BoardImage extends ImageMetadata {
  id: string
  boardId: string
  panelId?: string
  /** Shared archive assets can belong to several Images panels without storing their bytes twice. */
  panelIds?: string[]
  filename: string
  mimeType: string
  attribution?: ImageAttribution
}

/** Who made a picture, and where the original can be seen. */
export interface ImageAttribution {
  creator: string
  creatorUrl?: string
  sourceUrl?: string
}

export interface ImageItem extends ImageMetadata {
  id: string
  boardId: string | null
  filename: string
  mimeType: string
  url: string
  urlKind: 'object-url' | 'static' | 'remote'
  /** Sample collections credit every image; a viewer's own folder cannot. */
  attribution?: ImageAttribution
}

export interface Note {
  id: string
  boardId: string
  title: string
  /** The note as Markdown: the export, the bundle format, and the form every note has. */
  content: string
  /**
   * The note as the editor's own structured document, when the editor has
   * written it. Absent on notes made before the editor kept one and on
   * notes written through the command surface, which speak Markdown; then
   * `content` is the truth and the editor reads it. When present it was
   * written together with `content` and is preferred on load, since it can
   * hold what Markdown cannot.
   */
  document?: NoteDocument
  createdAt: number
  updatedAt: number
  /**
   * Which committed version this record is: a fresh random token on every
   * write (noteRevision.ts). Absent on notes written before it existed. Local
   * to this browser: never exported, and reissued on import.
   */
  revision?: string
  /**
   * Set when this version was put back from a recovery copy (P2F): which page
   * wrote the copy, its editing lineage of the note, and the edit generation it
   * held. That page may still hold an older save of the same writing in its
   * queue; `updateNoteRecord` refuses such a save rather than let it replace
   * the newer recovered writing. Cleared by the next ordinary save. Local to
   * this browser, like `revision`: never exported.
   */
  recoveredFrom?: RecoveredFrom
}

export interface RecoveredFrom {
  writerId: string
  lineageId: string
  generation: number
}

export interface NoteDocument {
  /** Bumped when a stored document could no longer be read by the current editor schema. */
  schemaVersion: number
  doc: Record<string, unknown>
}

export interface SpotifyPlaylistReference {
  id: string | null
  uri: string | null
  name: string | null
  url: string | null
  /** Filled in by the artwork lookup after the playlist is chosen. */
  image?: string | null
}

/**
 * A song chosen in the Music panel, kept with the board like the playlist is,
 * so it is still there after a reload or an export. It is a whole description
 * rather than an id because the panel names the song when a board is opened,
 * without looking anything up on Spotify first. Absent
 * on every board saved before songs were kept, which means no song.
 */
export interface SpotifySavedTrack {
  id: string
  uri: string
  name: string
  artists: string
  album: string
  url: string
  image: string | null
  durationMs: number
}

export interface CanvasCamera {
  x: number
  y: number
  z: number
}

/**
 * A board's canvas in the app's own terms: its panels and where they sit,
 * rather than tldraw's document shape. This is the interchange format: a
 * new or imported board is built from one (storage turns it straight into
 * a document, with no editor involved), and the exported archive carries
 * one too, so the file format stays in the app's own vocabulary and a
 * change to tldraw's does not become a change to the file.
 */
export interface BoardDraft {
  panels: Panel[]
  canvas: CanvasState | null
}

export interface Board {
  id: string
  name: string
  schemaVersion: 2
  createdAt: number
  updatedAt: number
  camera: CanvasCamera | null
  /** tldraw's document: every panel shape with its geometry, order and configuration. */
  document: TLStoreSnapshot
  /**
   * The theme this board pins, by id. Absent means the board follows the
   * theme chosen in Settings, which is what every board written before
   * themes existed does. A pinned theme that is not installed is kept, not
   * cleared: the app falls back to the global theme and says so.
   */
  themeId?: string
}

export interface BoardSummary {
  id: string
  name: string
  updatedAt: number
  themeId?: string
}

