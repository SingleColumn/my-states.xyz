import { ChevronDown, ChevronRight, ChevronsDownUp, FolderOpen, GripVertical, Images, LayoutGrid, Maximize2, Pause, Play, RotateCcw, Shuffle, SkipBack, SkipForward, Square, Trash2 } from 'lucide-react'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { usePostHog } from '@posthog/react'
import { useAppState } from '../AppState'
import type { ImageItem, Panel } from '../types'
import { DEFAULT_SLIDESHOW_ZOOM } from '../storage'
import { useFeaturedImageCollections } from '../collectionSource'
import { PanelHeader, usePanelCommands } from '../PanelHeader'
import { useMomentView } from '../momentView'
import { usePanelSessionState } from '../panelSessionState'
import { ImageAttributionOverlay } from './imageAttribution'
import { ImageViewer } from './ImageViewer'
import { panelContentProps, panelFrameActionProps } from '../panelSurface'
import { notePictureOf, PICTURE_DRAG_TYPE } from './notePicture'
import { CollectionBrowser, shuffleCollectionOrder } from './CollectionBrowser'
import { selectImageCollection } from './collectionSelection'

const minSlideshowInterval = 250
const maxSlideshowInterval = 12000
const focusHintDurationMs = 3500

/* Escape has to reach exactly one panel. Several panels can be in focus view at
   once, and each listens on the window, so they share a stack and only the one
   entered most recently acts. */
const focusViewStack: string[] = []

/**
 * This panel follows the content-region rule in panelSurface.ts. It carries no pointer
 * handlers of its own and no pointer-events overrides: each region the
 * user operates -- the header actions, the picture, the controls, the footer
 * -- is declared with `panelContentProps`, and nothing else is.
 */
export function SlideshowPanel({ panelId }: { panelId: string }) {
  const posthog = usePostHog()
  const { slideshow, panels } = useAppState()
  const commands = usePanelCommands()
  const found = panels.get(panelId)
  const panel = found?.type === 'slideshow' ? (found as Panel<'slideshow'>) : undefined
  const panelSettings = panel?.config ?? slideshow.settingsFor(panelId)
  const currentIndex = slideshow.currentIndexFor(panelId)
  // Focus view leaves the picture alone on the panel: every control is dropped,
  // including the header, so Escape is the only way back out.
  const focusView = panel?.focusView === true
  const momentView = useMomentView()
  const collectionSource = useFeaturedImageCollections()
  const panelImages = slideshow.imagesFor(panelId)
  const panelStatus = slideshow.statusFor(panelId)
  const panelError = slideshow.errorFor(panelId)
  const isPlaying = slideshow.isPlayingFor(panelId)
  const firstImage = panelImages[0]
  const currentImage = panelImages[currentIndex]
  const folderInputRef = useRef<HTMLInputElement | null>(null)
  // Kept per panel rather than in this copy of it, so they survive a switch
  // between the canvas and Editor mode (see panelSessionState).
  const [isImagePickerOpen, setIsImagePickerOpen] = usePanelSessionState(panelId, 'image-picker-open', false)
  const [isViewerOpen, setIsViewerOpen] = useState(false)
  // The three sliders are rarely touched once set, and they compete with the
  // picture, so they sit behind one row that also says what they are set to.
  // The buttons stay out. Kept per panel for the visit, so the canvas and
  // Editor mode agree on whether it is open.
  const [slidersOpen, setSlidersOpen] = usePanelSessionState(panelId, 'sliders-open', false)
  const [panelView, setPanelView] = usePanelSessionState<'slideshow' | 'browse-collections'>(panelId, 'view', () => (
    panelSettings.imageSource.type === 'none' ? 'browse-collections' : 'slideshow'
  ))
  const [collectionBrowserMode, setCollectionBrowserMode] = usePanelSessionState<'carousel' | 'grid'>(panelId, 'collection-browser-mode', () => (
    panelSettings.imageSource.type === 'none' ? 'grid' : 'carousel'
  ))
  const [gridCollectionIds, setGridCollectionIds] = usePanelSessionState<string[]>(panelId, 'grid-order', [])
  const sourceKey = panelSettings.imageSource.type === 'bundled'
    ? `bundled:${panelSettings.imageSource.collectionId}`
    : panelSettings.imageSource.type === 'curated'
      ? `curated:${panelSettings.imageSource.collectionSlug}`
      : panelSettings.imageSource.type
  const previousSourceKeyRef = useRef(sourceKey)
  const isBrowsingCollections = panelView === 'browse-collections' || panelSettings.imageSource.type === 'none'
  const collectionSourceKey = collectionSource.collections.map((collection) => collection.id).join('\u0000')
  const browserCollections = useMemo(() => {
    if (collectionBrowserMode !== 'grid' || !gridCollectionIds.length) return collectionSource.collections
    const collectionsById = new Map(collectionSource.collections.map((collection) => [collection.id, collection]))
    const ordered = gridCollectionIds
      .map((id) => collectionsById.get(id))
      .filter((collection): collection is NonNullable<typeof collection> => collection !== undefined)
    const includedIds = new Set(ordered.map((collection) => collection.id))
    return [...ordered, ...collectionSource.collections.filter((collection) => !includedIds.has(collection.id))]
  }, [collectionBrowserMode, collectionSource.collections, gridCollectionIds])
  const stageAspectRatio = firstImage?.width && firstImage.height ? `${firstImage.width} / ${firstImage.height}` : undefined
  const attribution = currentImage?.attribution ?? null
  const [isFocusHintVisible, setIsFocusHintVisible] = useState(false)
  const focusHintTimeoutRef = useRef<number | null>(null)
  // True while the hint shown on entering focus view is up. That showing runs
  // its full course: the instant the controls vanish, the browser reports the
  // pointer leaving the panel (the picture now under it is frame, not
  // content), which would otherwise dismiss the hint before anyone reads it.
  const focusHintIsEntryRef = useRef(false)

  // The stage is content whenever it holds something to operate: the collection
  // browser, or a picture a click must not drag. In focus view the
  // header that normally drags the panel is gone, so the picture becomes
  // frame and the whole panel can be moved by it.
  const stageIsContent = isBrowsingCollections || !(focusView && currentImage)

  // A source chosen through either the collection browser or the folder picker
  // closes browsing. Merely opening the browser leaves the source untouched.
  useEffect(() => {
    if (sourceKey === previousSourceKeyRef.current) return
    previousSourceKeyRef.current = sourceKey
    if (panelSettings.imageSource.type !== 'none') setPanelView('slideshow')
  }, [panelSettings.imageSource.type, sourceKey])

  useLayoutEffect(() => {
    if (!isBrowsingCollections || collectionBrowserMode !== 'grid') return
    setGridCollectionIds((current) => {
      const currentIds = new Set(current)
      const sourceIds = collectionSource.collections.map((collection) => collection.id)
      const hasCurrentSource = current.length === sourceIds.length
        && sourceIds.every((id) => currentIds.has(id))
      return hasCurrentSource
        ? current
        : shuffleCollectionOrder(collectionSource.collections, current).map((collection) => collection.id)
    })
  }, [collectionBrowserMode, collectionSource.collections, collectionSourceKey, isBrowsingCollections])

  function showCollectionGrid() {
    setIsImagePickerOpen(false)
    setGridCollectionIds((current) => (
      shuffleCollectionOrder(collectionSource.collections, current).map((collection) => collection.id)
    ))
    setCollectionBrowserMode('grid')
    setPanelView('browse-collections')
  }

  function showFocusHint(onEntry: boolean) {
    if (focusHintTimeoutRef.current !== null) window.clearTimeout(focusHintTimeoutRef.current)
    focusHintIsEntryRef.current = onEntry
    setIsFocusHintVisible(true)
    focusHintTimeoutRef.current = window.setTimeout(() => {
      focusHintIsEntryRef.current = false
      setIsFocusHintVisible(false)
    }, focusHintDurationMs)
  }

  function revealFocusHint() {
    // A pointer move during the entry showing neither restarts nor demotes it.
    if (focusHintIsEntryRef.current) return
    showFocusHint(false)
  }

  function hideFocusHint() {
    if (focusHintIsEntryRef.current) return
    if (focusHintTimeoutRef.current !== null) window.clearTimeout(focusHintTimeoutRef.current)
    setIsFocusHintVisible(false)
  }

  useEffect(() => {
    // While the board is a moment, Escape leaves the moment and nothing else.
    if (!focusView || momentView) return
    focusViewStack.push(panelId)

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key !== 'Escape') return
      if (focusViewStack[focusViewStack.length - 1] !== panelId) return
      // A dialog or a menu owns Escape for as long as it is open.
      if (document.querySelector('[role="dialog"], [role="menu"]')) return
      // Capture phase, and the canvas must not also see this: tldraw answers
      // Escape by clearing the selection, which swallowed the key whenever the
      // panel being focused was the selected shape.
      event.preventDefault()
      event.stopPropagation()
      commands.togglePanelFocusView(panelId)
    }

    const options = { capture: true } as const
    window.addEventListener('keydown', handleKeyDown, options)
    return () => {
      window.removeEventListener('keydown', handleKeyDown, options)
      const index = focusViewStack.lastIndexOf(panelId)
      if (index >= 0) focusViewStack.splice(index, 1)
    }
  }, [focusView, momentView, panelId, commands])

  // The hint names the only way out, so it shows on entry and whenever the
  // pointer is over a panel that has no visible controls.
  useEffect(() => {
    if (focusView) showFocusHint(true)
    return () => {
      if (focusHintTimeoutRef.current !== null) window.clearTimeout(focusHintTimeoutRef.current)
      focusHintIsEntryRef.current = false
      setIsFocusHintVisible(false)
    }
  }, [focusView])

  async function chooseFolder() {
    if (window.showDirectoryPicker) {
      const result = await slideshow.selectFolder(panelId)
      if (result === 'selected') {
        setPanelView('slideshow')
        return
      }
      if (result === 'cancelled') return
    }
    folderInputRef.current?.click()
  }

  async function importFolderFallback(files: FileList) {
    await slideshow.importFiles(files, panelId)
    setPanelView('slideshow')
  }

  async function chooseCollection(collectionId: string) {
    const collection = collectionSource.collections.find((candidate) => candidate.id === collectionId)
    if (!collection) return
    const selected = await selectImageCollection(
      collectionId,
      (selectedId) => collectionSource.sourceType === 'curated'
        ? slideshow.selectCuratedCollection(selectedId, collection.title, panelId)
        : slideshow.selectBundledCollection(selectedId, panelId),
      () => posthog.capture('image_collection_selected'),
    )
    if (!selected) return
    setPanelView('slideshow')
    // The source loader may have rendered between the async collection load
    // and this view switch. Reassert playback here so changing collections
    // never leaves the newly loaded slideshow looking paused.
    slideshow.setIsPlaying(true, panelId)
  }

  function togglePlayback() {
    slideshow.setIsPlaying(!slideshow.isPlayingFor(panelId), panelId)
  }

  return (
    <section
      className={`panel panel-slideshow-surface${focusView ? ' is-focus-view' : ''}${isBrowsingCollections ? ' is-collection-browser' : ''}${momentView && (isBrowsingCollections || !currentImage) ? ' is-moment-empty' : ''}`}
      onPointerMove={focusView ? revealFocusHint : undefined}
      onPointerLeave={focusView ? hideFocusHint : undefined}
    >
      {focusView ? null : (
      <PanelHeader
        panelId={panelId}
        panelType="slideshow"
        title="Images"
        // SPIKE: grouped like the Writing menu -- where the pictures come
        // from, how they are shown, then the panel (focus view joins the
        // Panel group, beside the other sizes) -- with the remove last in its group.
        menuSections={[{ heading: 'Pictures', items: [
          { id: 'choose-folder', label: 'Choose a local folder', icon: <FolderOpen size={17} aria-hidden="true" />, onSelect: () => void chooseFolder() },
          // Only a local folder has anything stored to remove. Clearing an online
          // collection would just forget it, which browsing the collections already does.
          ...(panelSettings.imageSource.type === 'session-assets'
            ? [{ id: 'clear', label: 'Remove local images', icon: <Trash2 size={17} aria-hidden="true" />, destructive: true, onSelect: () => void slideshow.resetFolder(panelId) }]
            : []),
        ] }, { heading: 'View', items: [
          {
            id: 'loaded-images',
            label: 'Show loaded images',
            icon: <Images size={17} aria-hidden="true" />,
            checked: isImagePickerOpen,
            onSelect: () => setIsImagePickerOpen((current) => !current),
          },
          {
            id: 'collection-view',
            kind: 'choices',
            label: 'Browse collections as',
            icon: <LayoutGrid size={17} aria-hidden="true" />,
            // Either one opens the collections, so it closes the menu to show them.
            closeOnSelect: true,
            options: [
              {
                id: 'carousel',
                label: 'Show collection carousel',
                content: 'Carousel',
                checked: isBrowsingCollections && collectionBrowserMode === 'carousel',
                onSelect: () => {
                  setIsImagePickerOpen(false)
                  setCollectionBrowserMode('carousel')
                  setPanelView('browse-collections')
                },
              },
              {
                id: 'grid',
                label: 'Show collection grid',
                content: 'Grid',
                checked: isBrowsingCollections && collectionBrowserMode === 'grid',
                onSelect: () => showCollectionGrid(),
              },
            ],
          },
          {
            id: 'focus-view',
            label: 'Focus view',
            icon: <ChevronsDownUp size={17} aria-hidden="true" />,
            checked: focusView,
            // Focus view is the picture on its own; with the collection browser open there is no picture,
            // and the header that holds the way back is hidden, so it is not offered.
            disabled: isBrowsingCollections && !focusView,
            onSelect: () => commands.togglePanelFocusView(panelId),
          },
        ] }]}
      >
        {isImagePickerOpen ? (
          <section className="slideshow-image-picker" id="loaded-images-picker" aria-label="Loaded images" {...panelContentProps}>
            <div className="slideshow-image-picker-heading"><span>Loaded images</span><span>{panelImages.length ? `${panelImages.length} total` : 'None yet'}</span></div>
            {panelImages.length ? (
              <div className="slideshow-image-picker-list">
                {panelImages.map((image, index) => (
                  <button className={`slideshow-image-thumbnail ${index === currentIndex ? 'is-current' : ''}`} type="button" key={image.id} aria-label={`Show ${image.name}`} aria-pressed={index === currentIndex} title={image.name} onClick={() => slideshow.updateSettings({ currentIndex: index }, panelId)}>
                    <img src={image.url} alt="" draggable={false} />
                  </button>
                ))}
              </div>
            ) : <p className="slideshow-image-picker-empty">{panelStatus}</p>}
          </section>
        ) : null}

        <input ref={folderInputRef} className="visually-hidden-file-input" type="file" accept=".jpg,.jpeg,.png,.webp,.gif,.avif,.bmp,.svg,image/jpeg,image/png,image/webp,image/gif,image/avif,image/bmp,image/svg+xml" multiple webkitdirectory="" directory="" onChange={(event) => { const files = event.target.files; if (files?.length) void importFolderFallback(files); event.currentTarget.value = '' }} />
      </PanelHeader>
      )}

      {/* Focus view drops the aspect-ratio box so the stage fills the panel and the
          picture, which is contained inside it, gets every pixel the panel allows. */}
      <div className="slideshow-stage card-content" style={{ aspectRatio: focusView || momentView || isBrowsingCollections ? undefined : stageAspectRatio }} {...(stageIsContent ? panelContentProps : {})}>
        {isBrowsingCollections ? (
          <CollectionBrowser
            collections={browserCollections}
            loading={collectionSource.loading}
            error={collectionSource.error}
            initialCollectionId={panelSettings.imageSource.type === 'bundled'
              ? panelSettings.imageSource.collectionId
              : panelSettings.imageSource.type === 'curated' ? panelSettings.imageSource.collectionSlug : undefined}
            viewMode={collectionBrowserMode}
            stateScope={panelId}
            onSelectCollection={(collectionId) => void chooseCollection(collectionId)}
            onRetry={collectionSource.retry}
          />
        ) : currentImage ? (
          <>
          <CrossfadeImage
            image={currentImage}
            transitionMs={panelSettings.transitionMs}
            zoom={panelSettings.zoom}
            onActivate={focusView && !momentView ? togglePlayback : undefined}
            activationLabel={focusView && !momentView ? (isPlaying ? 'Pause slideshow' : 'Start slideshow') : undefined}
          />
          {attribution ? <ImageAttributionOverlay attribution={attribution} /> : null}
          <button
            className="image-expand-button"
            type="button"
            title="View full screen"
            aria-label="View this image full screen"
            {...panelContentProps}
            onClick={() => setIsViewerOpen(true)}
          >
            <Maximize2 size={14} aria-hidden="true" />
          </button>
          {focusView ? (
            <p className={isFocusHintVisible ? 'focus-view-hint is-visible' : 'focus-view-hint'} role="status">
              Click the image to {isPlaying ? 'pause' : 'play'} · Press <kbd>Esc</kbd> to show the controls
            </p>
          ) : null}
          </>
        ) : (
          <div className="slideshow-source-status" role="status">{panelError ?? panelStatus}</div>
        )}
      </div>

      {focusView || isBrowsingCollections ? null : (
        <>
        <div className="panel-body slideshow-controls" {...panelContentProps} onDragStart={(event) => event.preventDefault()}>
          <div className="transport-row">
            <button className="card-icon-button" type="button" title="Previous image" aria-label="Previous image" onClick={() => slideshow.previous(panelId)}><SkipBack size={18} /></button>
            <button className="card-icon-button is-primary is-large" type="button" title="Start or pause" aria-label={isPlaying ? 'Pause slideshow' : 'Start slideshow'} onClick={togglePlayback}>{isPlaying ? <Pause size={20} /> : <Play size={20} />}</button>
            <button className="card-icon-button" type="button" title="Next image" aria-label="Next image" onClick={() => slideshow.next(panelId)}><SkipForward size={18} /></button>
            <button className="card-icon-button" type="button" title="Stop" aria-label="Stop slideshow" onClick={() => slideshow.stop(panelId)}><Square size={16} /></button>
            <button className={`card-icon-button ${panelSettings.shuffle ? 'is-active' : ''}`} type="button" title="Shuffle" aria-label="Shuffle images" aria-pressed={panelSettings.shuffle} onClick={() => slideshow.updateSettings({ shuffle: !panelSettings.shuffle }, panelId)}><Shuffle size={18} /></button>
            {/* The handle a note takes this picture by. The picture itself is
                not draggable (see CrossfadeImage), and the controls box above
                cancels native drags, so the handle stops the event there. The
                note keeps the picture, not a link back to this panel (see
                notePicture.ts). */}
            {currentImage && panel ? (
              <span
                className="card-icon-button slideshow-drag-handle"
                role="img"
                draggable
                title="Drag into a note to place this picture there"
                aria-label="Drag into a note to place this picture there"
                onDragStart={(event) => {
                  event.stopPropagation()
                  event.dataTransfer.effectAllowed = 'copy'
                  const picture = notePictureOf(currentImage)
                  event.dataTransfer.setData(PICTURE_DRAG_TYPE, JSON.stringify(picture))
                  // Plain text too, so a drop anywhere else gets the picture's name.
                  event.dataTransfer.setData('text/plain', picture.alt)
                }}
              >
                <GripVertical size={18} />
              </span>
            ) : null}
          </div>
          <button
            className="slideshow-settings-toggle"
            type="button"
            aria-expanded={slidersOpen}
            title="Show or hide the speed, fade and zoom sliders"
            onClick={() => setSlidersOpen((open) => !open)}
          >
            {slidersOpen ? <ChevronDown size={16} aria-hidden="true" /> : <ChevronRight size={16} aria-hidden="true" />}
            <span className="slideshow-settings-summary">{settingsSummary(panelSettings)}</span>
          </button>
          {slidersOpen ? (
          <>
          <div className="range-grid">
            <label><span>Speed <output className="slideshow-control-value">{panelSettings.intervalMs} ms</output></span><input type="range" min={minSlideshowInterval} max={maxSlideshowInterval} step={250} value={panelSettings.intervalMs} onChange={(event) => slideshow.updateSettings({ intervalMs: Number(event.target.value) }, panelId)} /></label>
            <label><span>Fade <output className="slideshow-control-value">{panelSettings.transitionMs} ms</output></span><input type="range" min={0} max={4000} step={50} value={panelSettings.transitionMs} onChange={(event) => slideshow.updateSettings({ transitionMs: Number(event.target.value) }, panelId)} /></label>
          </div>
          <div className="zoom-row">
            <label><span>Zoom <output className="slideshow-control-value">{Math.round(panelSettings.zoom * 100)}%</output></span><input type="range" min={0.5} max={2.4} step={0.05} value={panelSettings.zoom} onChange={(event) => slideshow.updateSettings({ zoom: Number(event.target.value) }, panelId)} /></label>
            <span className="zoom-readout">{Math.round(panelSettings.zoom * 100)}%</span>
            <button className="card-icon-button" type="button" title="Reset zoom" aria-label="Reset zoom" onClick={() => slideshow.updateSettings({ zoom: DEFAULT_SLIDESHOW_ZOOM }, panelId)}><RotateCcw size={17} /></button>
          </div>
          </>
          ) : null}
        </div>

        <footer className="card-footer" {...panelContentProps}>
            <span className="card-footer-meta">{currentImage?.name ?? panelStatus}</span>
          <div className="card-footer-status">
            {panelError ? <span className="error-text">{panelError}</span> : <span>{panelImages.length ? `${currentIndex + 1} / ${panelImages.length}` : '0 / 0'}</span>}
          </div>
        </footer>
        </>
      )}
      {isViewerOpen && panelImages.length ? (
        <ImageViewer images={panelImages} startIndex={currentIndex} onClose={() => setIsViewerOpen(false)} />
      ) : null}
    </section>
  )
}


const MAX_FRAMING_ZOOM = 5

/**
 * The screenshot view's crop. Zoom is a scale about the chosen point, clipped
 * back to the card's own edge, since the card (not the picture) is what is
 * being framed and a scaled picture would otherwise spill over its border.
 */
function framedStyle({ x, y, zoom }: { x: number; y: number; zoom: number }): React.CSSProperties {
  const style: React.CSSProperties = { objectPosition: `${x}% ${y}%` }
  if (zoom <= 1) return style
  const keep = 1 - 1 / zoom
  return {
    ...style,
    // Applies over the stylesheet's `transform: none` because it is `scale`, a separate property.
    scale: String(zoom),
    transformOrigin: `${x}% ${y}%`,
    clipPath: `inset(${y * keep}% ${(100 - x) * keep}% ${(100 - y) * keep}% ${x * keep}% round calc(var(--content-radius) / ${zoom}))`,
  }
}

function CrossfadeImage({
  image,
  transitionMs,
  zoom,
  onActivate,
  activationLabel,
}: {
  image: ImageItem
  transitionMs: number
  zoom: number
  onActivate?: () => void
  activationLabel?: string
}) {
  const [displayedImage, setDisplayedImage] = useState(image)
  const [outgoingImage, setOutgoingImage] = useState<ImageItem | null>(null)
  const displayedImageRef = useRef(image)
  const pressStartRef = useRef<{ pointerId: number, x: number, y: number } | null>(null)
  const onActivateRef = useRef(onActivate)
  onActivateRef.current = onActivate
  const momentView = useMomentView()
  // Which part of the picture shows when the screenshot view crops it to fit
  // the card, as object-position percentages. Never saved: like the rest of the
  // screenshot view it is only for framing the shot, so it starts centred each
  // time and each picture.
  // `zoom` is how far in the wheel has taken it beyond fitting the card (1 = not at all).
  const [framing, setFraming] = useState({ x: 50, y: 50, zoom: 1 })
  const framingDragRef = useRef<{ pointerId: number, x: number, y: number, startFraming: { x: number, y: number } } | null>(null)
  const framedImageRef = useRef<HTMLImageElement | null>(null)
  useEffect(() => { setFraming({ x: 50, y: 50, zoom: 1 }) }, [momentView, displayedImage.id])

  // Native rather than React's onWheel, which is passive and so cannot stop the
  // board zooming or scrolling underneath as well.
  useEffect(() => {
    const img = framedImageRef.current
    if (!momentView || !img) return
    const onWheel = (event: WheelEvent) => {
      event.preventDefault()
      event.stopPropagation()
      setFraming((current) => ({ ...current, zoom: Math.min(MAX_FRAMING_ZOOM, Math.max(1, current.zoom * Math.exp(-event.deltaY * 0.002))) }))
    }
    img.addEventListener('wheel', onWheel, { passive: false })
    return () => img.removeEventListener('wheel', onWheel)
  }, [momentView, displayedImage.id])

  function startFraming(event: React.PointerEvent<HTMLImageElement>) {
    if (!momentView || event.button !== 0) return
    // Keep the canvas from also treating this drag as moving the view.
    event.stopPropagation()
    event.currentTarget.setPointerCapture(event.pointerId)
    framingDragRef.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY, startFraming: framing }
  }

  function moveFraming(event: React.PointerEvent<HTMLImageElement>) {
    const drag = framingDragRef.current
    if (!drag || drag.pointerId !== event.pointerId) return
    const img = event.currentTarget
    // Measured on screen, and undone for the zoom, which scales the box too.
    const scaled = img.getBoundingClientRect()
    const box = { width: scaled.width / framing.zoom, height: scaled.height / framing.zoom }
    if (!img.naturalWidth || !img.naturalHeight || !box.width || !box.height) return
    // How far the cropped picture overhangs the card on each side, in screen
    // pixels (the card is zoomed with the board, so the box is measured on screen).
    const fit = Math.max(box.width / img.naturalWidth, box.height / img.naturalHeight)
    const overhangX = img.naturalWidth * fit - box.width
    const overhangY = img.naturalHeight * fit - box.height
    // Dragging moves the picture with the pointer, so the visible window moves the other way.
    // Zooming scales the crop's own overhang too, and adds a further
    // (zoom - 1) card-widths of picture to move across.
    const extra = framing.zoom - 1
    const next = (start: number, delta: number, overhang: number) =>
      overhang < 1 && extra === 0 ? 50 : Math.min(100, Math.max(0, start - (delta / overhang) * 100))
    setFraming((current) => ({
      ...current,
      x: next(drag.startFraming.x, event.clientX - drag.x, overhangX * framing.zoom + extra * box.width),
      y: next(drag.startFraming.y, event.clientY - drag.y, overhangY * framing.zoom + extra * box.height),
    }))
  }

  function endFraming(event: React.PointerEvent<HTMLImageElement>) {
    if (framingDragRef.current?.pointerId === event.pointerId) framingDragRef.current = null
  }

  // tldraw captures the pointer after the image's pointer-down so the panel
  // can be dragged. A browser click is therefore not reliable here. Observe
  // the captured gesture at the window instead and treat only a stationary
  // release as activation.
  useEffect(() => {
    if (!onActivate) return

    const finishPress = (event: PointerEvent) => {
      const start = pressStartRef.current
      if (!start || event.pointerId !== start.pointerId) return
      pressStartRef.current = null
      if (Math.hypot(event.clientX - start.x, event.clientY - start.y) > 6) return
      queueMicrotask(() => onActivateRef.current?.())
    }
    const cancelPress = (event: PointerEvent) => {
      if (pressStartRef.current?.pointerId === event.pointerId) pressStartRef.current = null
    }

    window.addEventListener('pointerup', finishPress, true)
    window.addEventListener('pointercancel', cancelPress, true)
    return () => {
      pressStartRef.current = null
      window.removeEventListener('pointerup', finishPress, true)
      window.removeEventListener('pointercancel', cancelPress, true)
    }
  }, [Boolean(onActivate)])

  useEffect(() => {
    if (image.id === displayedImageRef.current.id) return

    let cancelled = false
    let timeoutId: number | null = null
    const preload = new window.Image()

    async function showDecodedImage() {
      preload.src = image.url

      // A large image inserted before decoding has finished can visibly paint
      // from top to bottom. Decode it away from the stage first so the
      // crossfade always receives a complete frame.
      if (typeof preload.decode === 'function') {
        try {
          await preload.decode()
        } catch {
          // SVGs and a few browser/image combinations may reject decode even
          // though the image can still load normally. Wait for that fallback
          // below instead of leaving the slideshow stuck on the old image.
        }
      }

      if (!preload.complete) {
        await new Promise<void>((resolve) => {
          preload.addEventListener('load', () => resolve(), { once: true })
          preload.addEventListener('error', () => resolve(), { once: true })
        })
      }
      if (cancelled) return

      const previousImage = displayedImageRef.current
      displayedImageRef.current = image
      setOutgoingImage(transitionMs > 0 ? previousImage : null)
      setDisplayedImage(image)

      if (transitionMs > 0) {
        timeoutId = window.setTimeout(() => setOutgoingImage(null), transitionMs)
      }
    }

    void showDecodedImage()
    return () => {
      cancelled = true
      if (timeoutId !== null) window.clearTimeout(timeoutId)
    }
  }, [image])

  const imageStyle = { transform: `scale(${zoom})` }
  // The browser's own image drag would fight both the panel drag (focus view)
  // and the click that must not drag (full view); neither wants it.
  const preventNativeDrag = (event: React.DragEvent) => event.preventDefault()

  return (
    <>
      {outgoingImage ? (
        <img
          className="slideshow-image-layer slideshow-image-outgoing"
          src={outgoingImage.url}
          alt=""
          aria-hidden="true"
          draggable={false}
          onDragStart={preventNativeDrag}
          style={imageStyle}
        />
      ) : null}
      <img
        ref={framedImageRef}
        className={`slideshow-image-layer ${outgoingImage ? 'slideshow-image-incoming' : ''}`}
        key={displayedImage.id}
        src={displayedImage.url}
        alt={displayedImage.name}
        role={onActivate ? 'button' : undefined}
        tabIndex={onActivate ? 0 : undefined}
        aria-label={activationLabel}
        draggable={false}
        {...(onActivate ? panelFrameActionProps : {})}
        onDragStart={preventNativeDrag}
        onPointerDown={momentView ? startFraming : onActivate ? (event) => {
          pressStartRef.current = event.button === 0 ? { pointerId: event.pointerId, x: event.clientX, y: event.clientY } : null
        } : undefined}
        onClick={onActivate ? (event) => {
          // Pointer activation is handled above because tldraw owns that
          // gesture. A zero-detail click is synthesized by assistive tech.
          if (event.detail !== 0) return
          event.stopPropagation()
          onActivate()
        } : undefined}
        onKeyDown={onActivate ? (event) => {
          if (event.key !== 'Enter' && event.key !== ' ') return
          event.preventDefault()
          event.stopPropagation()
          onActivate()
        } : undefined}
        onPointerMove={momentView ? moveFraming : undefined}
        onPointerUp={momentView ? endFraming : undefined}
        onPointerCancel={momentView ? endFraming : undefined}
        style={{ ...imageStyle, animationDuration: `${transitionMs}ms`, ...(momentView ? framedStyle(framing) : {}) }}
      />
    </>
  )
}

/** What the sliders are set to, in a line: "Change every 4 s · Fade 0.5 s · Zoom 110%". */
function settingsSummary(settings: { intervalMs: number; transitionMs: number; zoom: number }) {
  const seconds = (ms: number) => `${Math.round(ms / 100) / 10} s`
  const fade = settings.transitionMs > 0 ? `Fade ${seconds(settings.transitionMs)}` : 'No fade'
  return `Change every ${seconds(settings.intervalMs)} · ${fade} · Zoom ${Math.round(settings.zoom * 100)}%`
}
