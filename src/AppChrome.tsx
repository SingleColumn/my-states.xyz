import { createContext, useContext, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import {
  DefaultActionsMenuContent, DefaultQuickActions, TldrawUiButtonIcon, TldrawUiMenuActionItem, TldrawUiMenuContextProvider,
  TldrawUiPopover, TldrawUiPopoverContent, TldrawUiPopoverTrigger, TldrawUiToolbar, TldrawUiToolbarButton,
  useCanRedo, useCanUndo, useEditor, usePassThroughWheelEvents, useReadonly, useValue,
} from 'tldraw'
import { AlignHorizontalDistributeCenter, Hand, Music, Pause, Play, Settings, Share2 } from 'lucide-react'
import { getHiddenMusic, subscribeHiddenMusic, toggleHiddenMusic } from './panels/SpotifyEmbedStrip'
import { LayoutPicker, type LayoutPickerProps } from './LayoutPicker'
import { BoardToolbar } from './BoardToolbar'
import { BoardShareDialog } from './BoardShareDialog'
import { useAppState } from './AppState'
import { BoardThemeSelect } from './BoardThemeSelect'
import type { PanelType } from './types'
import { SpikeModeSwitch } from './spike/SpikeModeSwitch'
import { getSpikeSnapshot, spikeState } from './spike/spikeFlag'

export interface AppChromeRect {
  top: number
  right: number
  bottom: number
  left: number
  width: number
  height: number
  /**
   * Its height as it is laid out across the top of a full-screen panel. The
   * floating toolbar loses only its top border and margin when it goes flush
   * (full-screen.css), so this is the height less the top border it has now;
   * when it is already flush that border is 0. One rule for every full-screen
   * calculation, so a panel is not laid out at one height and then refitted
   * at another once the toolbar has moved.
   */
  flushHeight: number
}

interface AppChromeProps {
  isCanvasReady: boolean
  isPanMode: boolean
  canUseSelectedPanel: boolean
  onTogglePanMode(): void
  onEnterMomentView(): void
  onFitAllPanels(): void
  onFitSelectedPanel(): void
  onResetSelectedPanel(): void
  onResetPanelLayout(): void
  onOpenHelpAbout(): void
  onOpenSettings(): void
  /** Named on the Settings button so the theme in use can be read from the chrome. */
  activeThemeName: string
  onMeasure(rect: AppChromeRect): void
  canHideSelectedPanel: boolean
  hiddenPanels: Array<{ id: string; type: PanelType }>
  onHideSelectedPanel(): void
  onRestorePanel(panelId: string): void
  onAddPanel(panelType: PanelType): void
  /** The Layouts picker (canvas only); left out when there is no layout to offer. */
  layouts: LayoutPickerProps
}

/** The name beside the logo at the far left; selecting either opens the guide. */
export const HELP_ABOUT_LABEL = 'my-states.xyz'

// Panel actions live on the panel itself. Keeping only history controls here
// avoids a distant Delete or Duplicate button whose target is easy to miss.
function UndoRedoQuickActions() {
  const canUndo = useCanUndo()
  const canRedo = useCanRedo()

  return (
    <>
      <TldrawUiMenuActionItem actionId="undo" disabled={!canUndo} />
      <TldrawUiMenuActionItem actionId="redo" disabled={!canRedo} />
    </>
  )
}

function ShareLauncher({ busy }: { busy: boolean }) {
  const { boards } = useAppState()
  const [open, setOpen] = useState(false)
  return <>
    <button className="board-share-launcher" type="button" aria-label="Share" title="Share this board"
      disabled={busy || !boards.activeBoard} onClick={() => setOpen(true)}>
      <Share2 size={16} aria-hidden="true" /><span>Share</span>
    </button>
    {open ? <BoardShareDialog onClose={() => setOpen(false)} /> : null}
  </>
}

/**
 * tldraw's arrange menu (align, distribute, stack, group…) with our own
 * trigger. tldraw's draws a vertical "⋮", which sat a few buttons away from
 * the board's "···" and read as a second, unexplained "more" menu. The
 * content and the read-only rule are tldraw's, copied from DefaultActionsMenu.
 */
function CanvasActionsMenu() {
  const editor = useEditor()
  const isReadonlyMode = useReadonly()
  const contentRef = useRef<HTMLDivElement | null>(null)
  usePassThroughWheelEvents(contentRef)
  const isInAcceptableReadonlyState = useValue('arrange menu in read-only', () => editor.isInAny('hand', 'zoom'), [editor])
  if (isReadonlyMode && !isInAcceptableReadonlyState) return null
  return (
    <span className="canvas-actions-menu">
      <TldrawUiPopover id="actions-menu">
        <TldrawUiPopoverTrigger>
          <TldrawUiToolbarButton type="icon" data-testid="actions-menu.button"
            aria-label="Canvas arrangement actions" title="Arrange selected panels">
            <TldrawUiButtonIcon icon={<AlignHorizontalDistributeCenter size={16} />} small />
          </TldrawUiToolbarButton>
        </TldrawUiPopoverTrigger>
        <TldrawUiPopoverContent side="bottom" sideOffset={6}>
          <TldrawUiToolbar ref={contentRef} label="Arrange selected panels" className="tlui-actions-menu tlui-buttons__grid" data-testid="actions-menu.content">
            <TldrawUiMenuContextProvider type="icons" sourceId="actions-menu">
              <DefaultActionsMenuContent />
            </TldrawUiMenuContextProvider>
          </TldrawUiToolbar>
        </TldrawUiPopoverContent>
      </TldrawUiPopover>
    </span>
  )
}

export function AppChrome({
  isCanvasReady,
  isPanMode,
  canUseSelectedPanel,
  onTogglePanMode,
  onEnterMomentView,
  onFitAllPanels,
  onFitSelectedPanel,
  onResetSelectedPanel,
  onResetPanelLayout,
  onOpenHelpAbout,
  onOpenSettings,
  activeThemeName,
  onMeasure,
  canHideSelectedPanel,
  hiddenPanels,
  onHideSelectedPanel,
  onRestorePanel,
  onAddPanel,
  layouts,
}: AppChromeProps) {
  const rootRef = useRef<HTMLDivElement | null>(null)
  const [boardBusy, setBoardBusy] = useState(false)
  // SPIKE: in Editor mode the canvas is hidden, so the controls that move or
  // arrange it would act on something nobody can see. They are left out
  // rather than greyed, because there is nothing for them to do there.
  const { editorMode } = useSyncExternalStore(spikeState.subscribe, getSpikeSnapshot)
  useLayoutEffect(() => {
    const element = rootRef.current
    if (!element) return
    // eslint-disable-next-line @typescript-eslint/no-use-before-define
    const measure = () => {
      element.classList.toggle('is-crowded', toolbarNeedsTwoRows(element))
      const rect = element.getBoundingClientRect()
      const root = element.closest<HTMLElement>('.app-root')
      root?.style.setProperty('--app-chrome-height', `${rect.height}px`)
      root?.style.setProperty('--app-board-text-left', `${boardTextLeft(element)}px`)
      const topBorder = Number.parseFloat(getComputedStyle(element).borderTopWidth) || 0
      onMeasure({ top: rect.top, right: rect.right, bottom: rect.bottom, left: rect.left, width: rect.width, height: rect.height, flushHeight: rect.height - topBorder })
    }
    measure()
    window.addEventListener('resize', measure)
    if (typeof ResizeObserver === 'undefined') {
      return () => window.removeEventListener('resize', measure)
    }
    // Observed changes are measured in the next frame: taking the two-row
    // layout resizes what is being observed, which, done inside the observer's
    // own callback, the browser reports as a ResizeObserver loop.
    let frame = 0
    const measureSoon = () => { if (!frame) frame = requestAnimationFrame(() => { frame = 0; measure() }) }
    const observer = new ResizeObserver(measureSoon)
    // The bar's own size does not change when a control inside it grows (a
    // theme's font loading, the hidden-music controls appearing), so the
    // controls are watched too, and watched again when they come and go.
    const observeControls = () => {
      observer.disconnect()
      for (const watched of [element, ...element.children, ...element.querySelectorAll(':scope > .app-chrome-boards > .board-toolbar > *')]) observer.observe(watched)
    }
    observeControls()
    const mutations = new MutationObserver(() => { observeControls(); measureSoon() })
    mutations.observe(element, { childList: true, subtree: true })
    return () => {
      cancelAnimationFrame(frame)
      mutations.disconnect()
      observer.disconnect()
      window.removeEventListener('resize', measure)
    }
  }, [onMeasure])

  return (
    <div ref={rootRef} className="app-chrome" onPointerDown={stopCanvasEvent} onMouseDown={stopCanvasEvent} onClick={stopCanvasEvent}>
      <div className="app-chrome-identity">
        <button
          className="app-chrome-brand"
          type="button"
          aria-label={`${HELP_ABOUT_LABEL}: how it works`}
          title="How it works"
          onClick={onOpenHelpAbout}
        >
          <img className="app-chrome-brand-logo" src="/favicon.svg" alt="" width={26} height={26} />
          <span className="app-chrome-brand-name">{HELP_ABOUT_LABEL}</span>
        </button>
        <SpikeModeSwitch />
      </div>
      <div className="app-chrome-boards">
        <BoardToolbar
          onBusyChange={setBoardBusy}
          isCanvasReady={isCanvasReady}
          editorMode={editorMode}
          canUseSelectedPanel={canUseSelectedPanel}
          canHideSelectedPanel={canHideSelectedPanel}
          hiddenPanels={hiddenPanels}
          onFitAllPanels={onFitAllPanels}
          onFitSelectedPanel={onFitSelectedPanel}
          onResetSelectedPanel={onResetSelectedPanel}
          onResetPanelLayout={onResetPanelLayout}
          onHideSelectedPanel={onHideSelectedPanel}
          onRestorePanel={onRestorePanel}
          onEnterMomentView={onEnterMomentView}
          onAddPanel={onAddPanel}
        />
      </div>

      <section className="app-chrome-canvas" aria-label={editorMode ? 'Panel controls' : 'Canvas view controls'}>
        {editorMode ? null : <button
          className="app-chrome-control app-chrome-pan-control"
          type="button"
          aria-label={isPanMode ? 'Exit pan mode' : 'Pan canvas'}
          aria-pressed={isPanMode}
          title={isPanMode ? 'Exit pan mode' : 'Pan canvas: drag to move the view'}
          onClick={onTogglePanMode}
        >
          <Hand size={16} aria-hidden="true" />
          <span className="canvas-control-label-long">{isPanMode ? 'Exit pan mode' : 'Pan canvas'}</span>
          <span className="canvas-control-label-short">{isPanMode ? 'Exit' : 'Pan'}</span>
        </button>}
        <TldrawUiToolbar className="app-chrome-tldraw-actions tlui-buttons__horizontal" label="Canvas actions">
          <DefaultQuickActions><UndoRedoQuickActions /></DefaultQuickActions>
          {editorMode ? null : <CanvasActionsMenu />}
        </TldrawUiToolbar>
        {editorMode ? null : <LayoutPicker {...layouts} disabled={layouts.disabled || !isCanvasReady} />}
      </section>

      <div className="app-chrome-spacer" aria-hidden="true" />

      <nav className="app-chrome-tldraw" aria-label="Board and application controls">
        <HiddenMusicControl onShow={onRestorePanel} />
        <ShareLauncher busy={boardBusy} />
        <BoardThemeSelect />
        <button
          className="app-chrome-control settings-launcher"
          type="button"
          aria-label="Settings"
          title={`Settings. Theme: ${activeThemeName}`}
          onClick={onOpenSettings}
        >
          <Settings size={16} aria-hidden="true" />
        </button>
        {/* Log in, and later the account menu, goes here when it exists. No
            space is held for it until then, so Settings sits at the right edge. */}
      </nav>
    </div>
  )
}

/**
 * Music from a hidden Music panel plays on (a layout without the panel, or the
 * panel hidden by hand), so the toolbar offers the way to pause it, and to
 * bring the panel back. Shown only while that is the case.
 */
function HiddenMusicControl({ onShow }: { onShow(panelId: string): void }) {
  const music = useSyncExternalStore(subscribeHiddenMusic, getHiddenMusic)
  if (!music) return null
  return (
    <div className="app-chrome-hidden-music" role="group" aria-label="Music from the hidden Music panel">
      <button
        className="app-chrome-control"
        type="button"
        aria-label={music.playing ? 'Pause the music' : 'Play the music'}
        title={music.playing ? 'The Music panel is hidden; its music is playing. Pause it.' : 'The Music panel is hidden; its music is paused. Play it.'}
        onClick={() => toggleHiddenMusic(music.panelId)}
      >
        {music.playing ? <Pause size={16} aria-hidden="true" /> : <Play size={16} aria-hidden="true" />}
        <span>{music.playing ? 'Music playing' : 'Music paused'}</span>
      </button>
      <button
        className="app-chrome-control"
        type="button"
        aria-label="Show the Music panel"
        title="Show the Music panel"
        onClick={() => onShow(music.panelId)}
      >
        <Music size={16} aria-hidden="true" />
        <span>Show</span>
      </button>
    </div>
  )
}

const AppChromePropsContext = createContext<AppChromeProps | null>(null)

export function AppChromePropsProvider({ value, children }: { value: AppChromeProps; children: ReactNode }) {
  return <AppChromePropsContext.Provider value={value}>{children}</AppChromePropsContext.Provider>
}

/**
 * A stable component reference for tldraw's `components.MenuPanel` slot. tldraw
 * unmounts and remounts that slot whenever the component reference changes, so
 * this reads AppChrome's props from context instead of closing over them
 * directly - closing over them would give a new function (and a lost AppChrome
 * state, e.g. the open menus) on every render that touched any prop.
 */
export function AppChromeMenuPanel() {
  const props = useContext(AppChromePropsContext)
  if (!props) return null
  return <AppChrome {...props} />
}

/**
 * Where the open board's name is laid out, measured from the toolbar's own
 * left edge.
 *
 * A panel at full screen puts its title directly beneath this, and two
 * bands of text stacked on each other have to share a left column or the
 * seam reads as careless. That column cannot be written in the stylesheet:
 * it is the toolbar's inset plus the picker's border and padding, each of
 * which a theme may change. So the name itself is measured here and handed
 * over as a custom property. Measuring from the toolbar rather than the
 * window also makes it the same number before and after the toolbar goes
 * flush to the window edge.
 */
const px = (value: string) => Number.parseFloat(value) || 0
const shown = (element: Element) => element.getClientRects().length > 0
const width = (element: Element) => element.getBoundingClientRect().width
// The spacer's least width (.app-chrome-spacer), kept so the right-hand controls never touch the canvas group.
const SPACER_MIN_WIDTH = 8

/**
 * Whether the toolbar's controls fit on one row with the board name cut to
 * its shortest. The CSS steps that shorten labels assume the default
 * lettering; a theme's wider font, or the Music controls shown while a hidden
 * Music panel plays, can make the row wider than the window at any width, and
 * the one-row bar then let its groups slide over one another (··· under Add
 * panel) or off the right edge. When they do not fit, the bar takes the
 * wrapping layout (.app-chrome.is-crowded), which never overlaps. Measured from
 * the controls themselves, whose widths do not depend on which layout is
 * drawn, so the answer cannot flip back and forth.
 */
function toolbarNeedsTwoRows(chrome: HTMLElement) {
  const style = getComputedStyle(chrome)
  const available = chrome.clientWidth - px(style.paddingLeft) - px(style.paddingRight)
  const gap = px(style.columnGap)
  let needed = SPACER_MIN_WIDTH
  for (const group of chrome.children) {
    if (group.classList.contains('app-chrome-spacer') || !shown(group)) continue
    needed += gap + (group.classList.contains('app-chrome-boards') ? boardsLeastWidth(group as HTMLElement) : width(group))
  }
  return needed > available + 0.5
}

/** The board group with its picker at its least width (the name gives way first). */
function boardsLeastWidth(group: HTMLElement) {
  const toolbar = group.querySelector<HTMLElement>(':scope > .board-toolbar')
  if (!toolbar) return width(group)
  const outer = getComputedStyle(group)
  const inner = getComputedStyle(toolbar)
  const controls = [...toolbar.children].filter(shown)
  let total = px(outer.paddingLeft) + px(outer.paddingRight) + px(outer.borderLeftWidth) + px(outer.borderRightWidth)
    + px(inner.paddingLeft) + px(inner.paddingRight) + px(inner.columnGap) * Math.max(0, controls.length - 1)
  for (const control of controls) {
    total += control.classList.contains('board-picker') ? Math.min(width(control), px(getComputedStyle(control).minWidth) || 48) : width(control)
  }
  return total
}

function boardTextLeft(chrome: HTMLElement) {
  const name = chrome.querySelector('.board-picker-name')
  if (!name) return 0
  return name.getBoundingClientRect().x - chrome.getBoundingClientRect().x
}

function stopCanvasEvent(event: React.SyntheticEvent) {
  ;(event as unknown as { isKilled?: boolean }).isKilled = true
  ;(event.nativeEvent as unknown as { isKilled?: boolean }).isKilled = true
  event.stopPropagation()
}
