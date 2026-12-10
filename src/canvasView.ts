import type { Editor } from 'tldraw'
import { listPanelShapes } from './panelStore'

export interface ViewportInsets {
  top: number
  right: number
  bottom: number
  left: number
}

export interface ViewRect {
  x: number
  y: number
  w: number
  h: number
}

export interface FitCamera {
  x: number
  y: number
  z: number
}

export const DEFAULT_VIEW_MARGIN = 16
export const FALLBACK_CHROME_HEIGHT = 52

export function getChromeAwareInsets(chromeBottom: number | null | undefined, viewport: ViewRect, margin = DEFAULT_VIEW_MARGIN): ViewportInsets {
  const safeChromeBottom = Number.isFinite(chromeBottom) ? Math.max(viewport.y, chromeBottom as number) : viewport.y + FALLBACK_CHROME_HEIGHT
  return {
    top: Math.max(margin, safeChromeBottom - viewport.y + margin),
    right: margin,
    bottom: margin,
    left: margin,
  }
}

export function getUsableViewport(viewport: ViewRect, insets: ViewportInsets): ViewRect | null {
  const x = viewport.x + Math.max(0, insets.left)
  const y = viewport.y + Math.max(0, insets.top)
  const w = viewport.w - Math.max(0, insets.left) - Math.max(0, insets.right)
  const h = viewport.h - Math.max(0, insets.top) - Math.max(0, insets.bottom)
  return w > 0 && h > 0 ? { x, y, w, h } : null
}

export function calculateFitCamera(
  bounds: ViewRect | null,
  viewport: ViewRect,
  insets: ViewportInsets,
  minZoom: number,
  maxZoom: number,
): FitCamera | null {
  if (!bounds || bounds.w <= 0 || bounds.h <= 0) return null
  const usable = getUsableViewport(viewport, insets)
  if (!usable) return null

  const z = clamp(Math.min(usable.w / bounds.w, usable.h / bounds.h), minZoom, maxZoom)
  const targetScreenX = usable.x + usable.w / 2
  const targetScreenY = usable.y + usable.h / 2
  return {
    x: (targetScreenX - viewport.x) / z - (bounds.x + bounds.w / 2),
    y: (targetScreenY - viewport.y) / z - (bounds.y + bounds.h / 2),
    z,
  }
}

/**
 * Whether page-space bounds are wholly on screen inside the usable viewport
 * (below the toolbar, inside the margins) with the camera as it is. tldraw
 * maps a page point to the screen as (point + camera) * zoom + viewport origin.
 * `tolerance` (screen pixels) keeps rounding from counting as cut off.
 */
export function isWithinUsableViewport(bounds: ViewRect | null, camera: FitCamera, viewport: ViewRect, insets: ViewportInsets, tolerance = 1): boolean {
  if (!bounds) return true
  const usable = getUsableViewport(viewport, insets)
  if (!usable) return false
  const left = (bounds.x + camera.x) * camera.z + viewport.x
  const top = (bounds.y + camera.y) * camera.z + viewport.y
  const right = left + bounds.w * camera.z
  const bottom = top + bounds.h * camera.z
  return left >= usable.x - tolerance && top >= usable.y - tolerance
    && right <= usable.x + usable.w + tolerance && bottom <= usable.y + usable.h + tolerance
}

export function getCollectiveBounds(bounds: readonly ViewRect[]): ViewRect | null {
  if (!bounds.length) return null
  const minX = Math.min(...bounds.map((item) => item.x))
  const minY = Math.min(...bounds.map((item) => item.y))
  const maxX = Math.max(...bounds.map((item) => item.x + item.w))
  const maxY = Math.max(...bounds.map((item) => item.y + item.h))
  return { x: minX, y: minY, w: maxX - minX, h: maxY - minY }
}

export function getSelectedPanelBounds(
  panels: readonly { id: string; bounds: ViewRect | null }[],
  selectedIds: readonly string[],
): ViewRect | null {
  if (selectedIds.length !== 1) return null
  return panels.find((panel) => panel.id === selectedIds[0])?.bounds ?? null
}

export function getPanelBounds(editor: Editor): ViewRect | null {
  const bounds = getPanelBoundsWithIds(editor).map((panel) => panel.bounds)
  return getCollectiveBounds(bounds)
}

export function getSelectedPanelPageBounds(editor: Editor): ViewRect | null {
  const selectedIds = editor.getSelectedShapeIds().map(String)
  const selected = getSelectedPanelBounds(
    getPanelBoundsWithIds(editor).map(({ id, bounds }) => ({ id: String(id), bounds })),
    selectedIds,
  )
  return selected
}

export function fitEditorToBounds(editor: Editor, bounds: ViewRect | null, insets: ViewportInsets, options: { noZoomIn?: boolean } = {}): boolean {
  const viewport = editor.getViewportScreenBounds()
  const cameraOptions = editor.getCameraOptions()
  const baseZoom = editor.getBaseZoom()
  const maxZoom = cameraOptions.zoomSteps[cameraOptions.zoomSteps.length - 1] * baseZoom
  const camera = calculateFitCamera(
    bounds,
    { x: viewport.x, y: viewport.y, w: viewport.w, h: viewport.h },
    insets,
    cameraOptions.zoomSteps[0] * baseZoom,
    // Bringing something into view need not magnify it: never closer than now.
    options.noZoomIn ? Math.min(maxZoom, editor.getCamera().z) : maxZoom,
  )
  if (!camera) return false
  editor.setCamera(camera, { immediate: true })
  return true
}

function getPanelBoundsWithIds(editor: Editor) {
  // A hidden panel keeps its shape but takes no room on screen.
  return listPanelShapes(editor)
    .filter((shape) => shape.props.visible)
    .map((shape) => ({ id: shape.id, bounds: editor.getShapePageBounds(shape) }))
    .filter((item): item is { id: typeof item.id; bounds: NonNullable<typeof item.bounds> } => Boolean(item.bounds))
}

function clamp(value: number, minimum: number, maximum: number) {
  return Math.max(minimum, Math.min(maximum, value))
}
