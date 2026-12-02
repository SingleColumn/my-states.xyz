import type { Panel, PanelLayout, PanelType } from './types'
import { getPanelDefinition } from './panelRegistry'

export { PANEL_TYPES } from './panelRegistry'

export function getCanonicalPanelLayout(panelType: PanelType): Omit<PanelLayout, 'panelId'> & { panelType: PanelType } {
  return { panelType, ...getPanelDefinition(panelType).defaultLayout }
}

/**
 * The smallest a panel can be resized to. In focus view a panel that has a
 * focus-view size may go down to that size: the focus view is drawn for it,
 * and a floor above it meant a panel resized once could never get back.
 */
export function getPanelMinimumSize(panelType: PanelType, focusView = false) {
  const { minimumSize, focusViewSize } = getPanelDefinition(panelType)
  if (!focusView || !focusViewSize) return minimumSize
  return { w: Math.min(minimumSize.w, focusViewSize.w), h: Math.min(minimumSize.h, focusViewSize.h) }
}

export type PanelGeometryProblem = 'non-finite' | 'not-positive' | 'below-minimum'

/**
 * Whether a rectangle is one this kind of panel can have. tldraw's schema
 * accepts any number for a width, including a negative one, so the app's
 * own floor is checked here. Null means the rectangle is fine.
 */
export function checkPanelGeometry(
  panelType: PanelType,
  focusView: boolean,
  rect: { x: number; y: number; w: number; h: number },
  /**
   * Accept a height the app fits to the panel's content (Music, see
   * heightFittedToContent) below the hand-resizing minimum. Only for writes
   * that give back or fit geometry the app itself produced: presentation
   * commands, their measured heights, maintenance, and remembered rectangles.
   * Arrangements (layout presets) and everything else keep the minimum.
   */
  options: { allowFittedHeight?: boolean } = {},
): PanelGeometryProblem | null {
  if (![rect.x, rect.y, rect.w, rect.h].every((value) => typeof value === 'number' && Number.isFinite(value))) return 'non-finite'
  if (rect.w <= 0 || rect.h <= 0) return 'not-positive'
  const minimum = getPanelMinimumSize(panelType, focusView)
  // A height the app fits to the panel's content may be below the minimum a
  // person can resize to (see heightFittedToContent); the width floor stays.
  const heightFloor = options.allowFittedHeight && getPanelDefinition(panelType).heightFittedToContent ? 0 : minimum.h
  if (rect.w < minimum.w || rect.h < heightFloor) return 'below-minimum'
  return null
}

/** Null when this kind of panel keeps its size in focus view. */
export function getPanelFocusViewSize(panelType: PanelType) {
  return getPanelDefinition(panelType).focusViewSize
}

export function isPanelInFocusView(panel: Pick<Panel, 'focusView'>) {
  return panel.focusView
}

export function isPanelVisible(panel: Pick<Panel, 'visible'>) {
  return panel.visible
}

export function resetPanelLayoutSize(layout: PanelLayout, panelType: PanelType): PanelLayout {
  const canonical = getCanonicalPanelLayout(panelType)
  return {
    ...layout,
    x: layout.x + (layout.w - canonical.w) / 2,
    y: layout.y + (layout.h - canonical.h) / 2,
    w: canonical.w,
    h: canonical.h,
  }
}

export function getCollectivePanelBounds(layouts: readonly PanelLayout[]) {
  if (!layouts.length) return null
  const minX = Math.min(...layouts.map((layout) => layout.x))
  const minY = Math.min(...layouts.map((layout) => layout.y))
  const maxX = Math.max(...layouts.map((layout) => layout.x + layout.w))
  const maxY = Math.max(...layouts.map((layout) => layout.y + layout.h))
  return { x: minX, y: minY, w: maxX - minX, h: maxY - minY }
}
