import { describe, expect, it } from 'vitest'
import {
  calculateFitCamera,
  FALLBACK_CHROME_HEIGHT,
  getChromeAwareInsets,
  getCollectiveBounds,
  getSelectedPanelBounds,
  getUsableViewport,
  isWithinUsableViewport,
} from './canvasView'

const viewport = { x: 0, y: 0, w: 1720, h: 940 }

describe('canvas view calculations', () => {
  it('calculates the usable viewport below the measured chrome', () => {
    const insets = getChromeAwareInsets(76, viewport, 16)
    expect(getUsableViewport(viewport, insets)).toEqual({ x: 16, y: 92, w: 1688, h: 832 })
  })

  it('supports asymmetric insets', () => {
    expect(getUsableViewport(viewport, { top: 80, right: 30, bottom: 20, left: 10 }))
      .toEqual({ x: 10, y: 80, w: 1680, h: 840 })
  })

  it('uses a safe chrome fallback', () => {
    expect(getChromeAwareInsets(undefined, viewport, 16).top).toBe(FALLBACK_CHROME_HEIGHT + 16)
  })

  it('selects bounds only for exactly one selected panel', () => {
    const panels = [{ id: 'one', bounds: { x: 1, y: 2, w: 3, h: 4 } }, { id: 'two', bounds: { x: 5, y: 6, w: 7, h: 8 } }]
    expect(getSelectedPanelBounds(panels, ['two'])).toEqual(panels[1].bounds)
    expect(getSelectedPanelBounds(panels, [])).toBeNull()
    expect(getSelectedPanelBounds(panels, ['one', 'two'])).toBeNull()
  })

  it('calculates collective bounds without altering source panel data', () => {
    const panels = [{ x: -10, y: 20, w: 30, h: 40 }, { x: 50, y: -5, w: 20, h: 10 }]
    const snapshot = structuredClone(panels)
    expect(getCollectiveBounds(panels)).toEqual({ x: -10, y: -5, w: 80, h: 65 })
    expect(panels).toEqual(snapshot)
  })

  it('fits width-limited and height-limited bounds', () => {
    expect(calculateFitCamera({ x: 0, y: 0, w: 2000, h: 500 }, viewport, { top: 0, right: 0, bottom: 0, left: 0 }, 0.1, 8)?.z).toBeCloseTo(0.86)
    expect(calculateFitCamera({ x: 0, y: 0, w: 500, h: 2000 }, viewport, { top: 0, right: 0, bottom: 0, left: 0 }, 0.1, 8)?.z).toBeCloseTo(0.47)
  })

  it('centres content in a top-inset and asymmetrically inset workspace', () => {
    const camera = calculateFitCamera({ x: 0, y: 0, w: 1200, h: 1500 }, viewport, { top: 100, right: 40, bottom: 20, left: 20 }, 0.1, 8)
    expect(camera).not.toBeNull()
    const visibleCentreY = (750 + camera!.y) * camera!.z
    expect(visibleCentreY).toBeCloseTo(510)
    const visibleCentreX = (600 + camera!.x) * camera!.z
    expect(visibleCentreX).toBeCloseTo(850)
  })

  it('clamps zoom and handles missing or invalid bounds', () => {
    expect(calculateFitCamera({ x: 0, y: 0, w: 10, h: 10 }, viewport, { top: 0, right: 0, bottom: 0, left: 0 }, 0.25, 4)?.z).toBe(4)
    expect(calculateFitCamera({ x: 0, y: 0, w: 100000, h: 100000 }, viewport, { top: 0, right: 0, bottom: 0, left: 0 }, 0.25, 4)?.z).toBe(0.25)
    expect(calculateFitCamera(null, viewport, { top: 0, right: 0, bottom: 0, left: 0 }, 0.25, 4)).toBeNull()
    expect(calculateFitCamera({ x: 0, y: 0, w: 0, h: 10 }, viewport, { top: 0, right: 0, bottom: 0, left: 0 }, 0.25, 4)).toBeNull()
  })
})

describe('whether panels are wholly on screen', () => {
  // The measured case: the default board fitted at 0.68 in a 1024x768 pane,
  // then the square Classic layout (1200 tall) arranged around its centre.
  const pane = { x: 0, y: 0, w: 1024, h: 768 }
  const insets = getChromeAwareInsets(52, pane)
  const camera = { x: 744, y: 543, z: 0.6794520547945205 }

  it('a 1200-tall square layout does not fit where the 720-tall default panels did', () => {
    expect(isWithinUsableViewport({ x: -720, y: -300, w: 1460, h: 720 }, camera, pane, insets)).toBe(true)
    expect(isWithinUsableViewport({ x: -590, y: -540, w: 1200, h: 1200 }, camera, pane, insets)).toBe(false)
  })

  it('every edge counts: under the toolbar, past either side, below the bottom; nothing at all fits', () => {
    const at = (x: number, y: number, w = 100, h = 100) => isWithinUsableViewport({ x, y, w, h }, { x: 0, y: 0, z: 1 }, pane, insets)
    expect(at(100, 100)).toBe(true)
    expect(at(100, 40)).toBe(false)
    expect(at(10, 100)).toBe(false)
    expect(at(1000, 100)).toBe(false)
    expect(at(100, 700)).toBe(false)
    // Within a pixel of the edge is on screen (rounding).
    expect(at(16.5, insets.top - 0.5)).toBe(true)
    expect(isWithinUsableViewport(null, { x: 0, y: 0, z: 1 }, pane, insets)).toBe(true)
  })

  it('the fit that follows brings it wholly on screen', () => {
    const bounds = { x: -590, y: -540, w: 1200, h: 1200 }
    const fit = calculateFitCamera(bounds, pane, insets, 0.1, camera.z)!
    expect(fit.z).toBeLessThan(camera.z)
    expect(isWithinUsableViewport(bounds, fit, pane, insets)).toBe(true)
  })
})
