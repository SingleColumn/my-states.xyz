import { useEffect, useRef, useSyncExternalStore, type ComponentType, type CSSProperties } from 'react'
import {
  BaseBoxShapeUtil,
  HTMLContainer,
  RecordProps,
  Rectangle2d,
  useEditor,
} from 'tldraw'
import type { PanelType } from './types'
import { getPanelMinimumSize } from './panelLayout'
import { SpotifyPanel } from './panels/SpotifyPanel'
import { SlideshowPanel } from './panels/SlideshowPanel'
import { NotesPanel } from './panels/NotesPanel'
import { VideoPanel } from './panels/VideoPanel'
import { PANEL_SHAPE_TYPE } from './panelShapeTypes'
import { panelShapeMigrations, panelShapeProps, type PanelShape } from './panelShapeSchema'
import { createPanelProps, panelFromShape } from './panelStore'
import { isInsidePanelContent, isTextInputTarget, markPointerEventHandled, panelScrollSelector } from './panelSurface'
import { usePanelCommands } from './PanelHeader'
import { useMomentView } from './momentView'
import { getSpikeSnapshot, spikeState } from './spike/spikeFlag'

export { PANEL_SHAPE_TYPE } from './panelShapeTypes'
export type { PanelShape } from './panelShapeSchema'

/**
 * The component that renders each kind of panel. This is the one place a
 * panel type meets React; the rest of what a type is lives in
 * panelRegistry.ts. Typed as a record over PanelType so that a type added to
 * the registry without a renderer is a compile error here.
 */
export const panelComponents: { readonly [K in PanelType]: ComponentType<{ panelId: string }> } = {
  spotify: SpotifyPanel,
  slideshow: SlideshowPanel,
  notes: NotesPanel,
  video: VideoPanel,
}

export function getPanelIdFromShape(shape: PanelShape) {
  return shape.props.panelId
}

export class PanelShapeUtil extends BaseBoxShapeUtil<PanelShape> {
  static override type = PANEL_SHAPE_TYPE
  static override props: RecordProps<PanelShape> = panelShapeProps
  static override migrations = panelShapeMigrations

  override getDefaultProps(): PanelShape['props'] {
    return createPanelProps('slideshow')
  }

  // A hidden panel keeps its shape (and so its place and configuration) but
  // draws nothing and, being locked, is not selectable, movable or deletable
  // from the canvas. Showing it again is a single write to the shape.
  override hideSelectionBoundsBg(shape: PanelShape) {
    return !shape.props.visible
  }

  override hideSelectionBoundsFg(shape: PanelShape) {
    return !shape.props.visible
  }

  // Deliberately NOT editable, and panel selection deliberately does not set
  // tldraw's `editingShapeId`. Both look tempting as a way to stop tldraw
  // treating Delete/Ctrl+C as canvas shortcuts while someone types in a note,
  // and an earlier version did exactly that -- but `editingShapeId` is not a
  // passive flag. tldraw's default side effects put the select tool into
  // `select.editing_shape` whenever it is set, and that state ignores
  // pointer-down on the edited shape and hides every resize handle, so panels
  // could no longer be dragged or resized.
  //
  // It was also unnecessary. Every handler it was meant to stand down already
  // checks the focused element instead: the canvas keydown handler via
  // `activeElementShouldCaptureKeys`, native copy/cut/paste via its own
  // `areShortcutsDisabled`, and the UI action hotkeys via hotkeys-js's default
  // filter. All three ignore keys typed into a contenteditable or input, which
  // is exactly where a panel's text lives. Wheel is the one thing they do not
  // cover -- see useNativeWheelScrollScope below.

  override component(shape: PanelShape) {
    const editor = useEditor()
    const wheelScopeRef = useNativeWheelScrollScope()
    // Marked on the shell rather than read from the root, so the treatments
    // that square a full-screen panel leave the panels behind it alone --
    // they are visible again the board the canvas is panned.
    const commands = usePanelCommands()
    const momentView = useMomentView()
    // SPIKE: in Editor mode the panels are drawn by the front-of-canvas layer instead.
    const spike = useSyncExternalStore(spikeState.subscribe, getSpikeSnapshot)
    if (!shape.props.visible) return null
    if (spike.editorMode) return null

    return (
      <HTMLContainer
        className={`canvas-panel-shell${commands.isPanelFullScreen(shape.props.panelId) ? ' is-full-screen' : ''}`}
        // In a moment no press belongs to a panel: none selects it, and none
        // is kept from the canvas, so a drag starting on a note still pans.
        onPointerDownCapture={momentView ? undefined : (event) => selectPanelOnPointerDown(editor, shape.id, event)}
        onTouchStartCapture={momentView ? undefined : (event) => selectPanelOnPointerDown(editor, shape.id, event)}
        onPointerDown={momentView ? undefined : claimPointerDownForContent}
        onTouchStart={momentView ? undefined : claimPointerDownForContent}
        onContextMenu={momentView ? undefined : (event) => handlePanelContextMenu(editor, shape.id, event)}
        style={{
          width: shape.props.w,
          height: shape.props.h,
        }}
      >
        <div ref={wheelScopeRef} className="canvas-panel-wheel-scope" data-panel={shape.props.panel.type} style={panelIdentityStyle(shape.props.panel.type)}>
          <PanelContent shape={shape} />
        </div>
      </HTMLContainer>
    )
  }

  override indicator(shape: PanelShape) {
    if (!shape.props.visible) return null
    return <rect width={shape.props.w} height={shape.props.h} rx={22} ry={22} />
  }

  override getGeometry(shape: PanelShape) {
    return new Rectangle2d({
      width: shape.props.w,
      height: shape.props.h,
      isFilled: true,
    })
  }

  override onResize(shape: PanelShape, info: Parameters<BaseBoxShapeUtil<PanelShape>['onResize']>[1]) {
    const resized = super.onResize(shape, info) as PanelShape
    const minimum = getPanelMinimumSize(shape.props.panel.type, shape.props.focusView)
    return {
      ...resized,
      props: {
        ...resized.props,
        w: Math.max(minimum.w, resized.props.w),
        h: Math.max(minimum.h, resized.props.h),
      },
    }
  }
}

/**
 * Lets a genuinely scrollable region inside a panel -- the Notes editor, in
 * particular -- own the wheel instead of the canvas panning underneath it.
 *
 * tldraw's own gesture handler has an escape hatch for this (`canScroll` on
 * the shape util), but it is gated on the shape being tldraw's "editing"
 * shape, which panels deliberately never are -- see the comment on the shape
 * util above. It also depends on tldraw's own pointer-position tracking,
 * which panel content starves: a click or drag on interactive/text content is
 * deliberately kept from reaching tldraw at all (see
 * handlePanelPointerDownCapture and canvasEventBlockerProps in NotesPanel),
 * so tldraw's tracked pointer position goes stale the board the cursor is
 * over that content -- exactly where a wheel-scroll fix is needed. Rather
 * than widen what reaches tldraw's pointer pipeline just to keep that
 * position fresh, this intercepts the wheel event directly.
 *
 * tldraw's canvas-pan/zoom listener is bound in bubble phase on an ancestor,
 * so a capture-phase listener here always runs first regardless of that
 * pointer state -- capture listeners along a path finish before any bubble
 * listener anywhere on it starts. The scroll itself is applied by hand rather
 * than left to the browser's default action: tldraw also registers a
 * non-passive wheel listener further up, and stopping propagation before a
 * non-passive listener gets to run leaves some browsers unable to resolve
 * whether the gesture was prevented, so the default scroll silently never
 * happens. Applying it directly removes that ambiguity.
 */
function useNativeWheelScrollScope() {
  const ref = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    const node = ref.current
    if (!node) return
    node.addEventListener('wheel', handleNativeWheel, { capture: true, passive: false })
    return () => node.removeEventListener('wheel', handleNativeWheel, { capture: true })
  }, [])

  return ref
}

function handleNativeWheel(event: WheelEvent) {
  // Ctrl/Cmd+wheel is a zoom gesture, not a scroll -- leave it for tldraw to
  // zoom the canvas even while the pointer is over scrollable content.
  if (event.ctrlKey || event.metaKey) return
  if (!(event.currentTarget instanceof Element) || !(event.target instanceof Node)) return
  const scrollable = findScrollableAncestor(event.target, event.currentTarget)
    ?? findDeclaredScroller(event.target, event.currentTarget)
  if (!scrollable) return
  event.preventDefault()
  event.stopPropagation()
  scrollable.scrollTop += event.deltaY
  scrollable.scrollLeft += event.deltaX
}

function findScrollableAncestor(start: Node, boundary: Element): HTMLElement | null {
  let node: Node | null = start
  while (node) {
    if (node instanceof HTMLElement) {
      const style = getComputedStyle(node)
      if (canScroll(node, style)) return node
    }
    if (node === boundary) break
    node = node.parentNode
  }
  return null
}

/**
 * The panel's own scrolling region, for a wheel that landed on content with
 * nothing scrollable above it.
 *
 * A note's title is the case this exists for. It is a field beside the
 * editor's scroll box rather than inside it -- and in a panel at its
 * ordinary size it is not even in the same content region -- so walking up
 * from it finds nothing that scrolls. Left at that, the wheel fell through
 * to the canvas: the panel stayed where it was and the view slid off it,
 * which is a hard place to come back from.
 *
 * Only for content. A wheel on the panel's frame is the canvas's, the same
 * as a drag there, and a panel that declares no scrolling region is left
 * exactly as it was.
 */
function findDeclaredScroller(start: Node, boundary: Element): HTMLElement | null {
  if (!isInsidePanelContent(start)) return null
  const declared = boundary.querySelector(panelScrollSelector)
  if (!declared) return null
  for (const candidate of declared.querySelectorAll('*')) {
    if (!(candidate instanceof HTMLElement)) continue
    if (canScroll(candidate, getComputedStyle(candidate))) return candidate
  }
  return null
}

function canScroll(node: HTMLElement, style: CSSStyleDeclaration) {
  return (style.overflowY === 'auto' || style.overflowY === 'scroll') && node.scrollHeight > node.clientHeight
}

/**
 * The two tokens everything inside a panel derives its identity from. They
 * point at the theme's per-panel values on :root; set here, on the panel's
 * own wrapper, because a property declared on an element beats one
 * inherited from the root, so this is the one place the alias can live.
 * Adding a panel type needs no stylesheet rule for this.
 */
function panelIdentityStyle(type: PanelType): CSSProperties {
  return { '--accent': `var(--accent-${type})`, '--bg': `var(--bg-${type})` } as CSSProperties
}

function PanelContent({ shape }: { shape: PanelShape }) {
  const panel = panelFromShape(shape)
  const Component = panelComponents[panel.type]
  return <Component panelId={panel.id} />
}


/**
 * tldraw's canvas menu offers clipboard actions that operate on shapes, so its
 * Paste dropped the clipboard onto the canvas as a new shape instead of into
 * the note the user had right-clicked. Letting the event through unhandled
 * gives the browser's own menu, whose Cut/Copy/Paste act on the text selection
 * -- the same thing Ctrl+V already did.
 */
function handlePanelContextMenu(
  editor: ReturnType<typeof useEditor>,
  shapeId: PanelShape['id'],
  event: React.MouseEvent<HTMLDivElement>,
) {
  // On the frame, tldraw's menu and tldraw's selection, as for any shape.
  if (!isInsidePanelContent(event.target)) return
  if (isTextInputTarget(event.target)) {
    event.stopPropagation()
    return
  }
  editor.select(shapeId)
}

type PanelPressEvent = React.PointerEvent<HTMLDivElement> | React.TouchEvent<HTMLDivElement>

/**
 * Capture phase: a press anywhere on the panel selects it, before the content
 * underneath gets to react. Selection is all that happens here -- see
 * claimPointerDownForContent for why the "this press is the content's" mark
 * cannot be made in this phase.
 */
function selectPanelOnPointerDown(editor: ReturnType<typeof useEditor>, shapeId: PanelShape['id'], event: PanelPressEvent) {
  // A press on the frame is tldraw's, selection included: it reaches the
  // shell now (panel-shell.css), but selecting here would undo tldraw's own
  // choices -- several panels selected and dragged together, Shift to add.
  if (!isInsidePanelContent(event.target)) return
  const isRightClick = 'button' in event && event.button === 2

  // Selecting the panel here would pull focus out of the caret, and tldraw
  // would open its own menu over the text. Leave both alone.
  if (isRightClick && isTextInputTarget(event.target)) return

  if (!('button' in event) || event.button === 0 || isRightClick) {
    editor.select(shapeId)
  }
}

/**
 * Bubble phase, on the shell: the rule from panelSurface.ts applied once. A
 * press inside a declared content region is marked as handled so tldraw's
 * canvas handler, which runs later in this same phase, ignores it; every
 * other press falls through untouched and tldraw treats it as a press on the
 * shape.
 *
 * This has to be a bubble-phase handler, and the reason is worth knowing.
 * React dispatches its capture-phase and bubble-phase listeners from two
 * separate native listeners on the root, and builds a fresh synthetic event
 * for each, so a flag set on the synthetic event during capture is gone by
 * the time tldraw's bubble-phase `onPointerDown` on `.tl-canvas` reads it.
 * The version of this file on main marked the event in a capture handler and
 * relied, without saying so, on per-widget bubble handlers to do the real
 * work. Marking here shares the bubble-phase event with tldraw's handler.
 *
 * The event is marked rather than stopped so it still reaches the document,
 * where Radix's outside-click detection and tldraw's own menu-closing logic
 * listen.
 */
function claimPointerDownForContent(event: PanelPressEvent) {
  const isRightClick = 'button' in event && event.button === 2
  const target = event.target
  if (!(target instanceof Element)) return

  // A right-click on text is the browser's: its menu has Cut/Copy/Paste for
  // the selection, where tldraw's would paste onto the canvas.
  if (isRightClick) {
    if (isTextInputTarget(target)) markPointerEventHandled(event)
    return
  }

  if (isInsidePanelContent(target)) {
    markPointerEventHandled(event)
  }
}

