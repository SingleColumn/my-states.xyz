import './test/setup'
import { afterEach, describe, expect, it } from 'vitest'
import { createTLStore, type TLInstance, type TLPage } from 'tldraw'
import { checkPanelGeometry } from './panelLayout'
import { visibilityPatch } from './panelStore'
import { deepEqual } from './utils'
import { createUnsavedCanvasTracker } from './canvasPersistence'
import { assertBoardsCanChange, canChangeCanvas, canSaveCanvas, enterUnsafeCanvasMode, getCanvasSafety, installCanvasSafetyGuard, resetCanvasSafetyForTests, subscribeCanvasSafety } from './canvasSafety'

describe('checkPanelGeometry', () => {
  const ok = { x: 0, y: 0, w: 460, h: 720 }

  it('accepts a rectangle at or above the panel minimum', () => {
    expect(checkPanelGeometry('notes', false, ok)).toBeNull()
    expect(checkPanelGeometry('notes', false, { ...ok, w: 320, h: 260 })).toBeNull()
  })

  it('rejects numbers that are not finite, sizes that are not positive and sizes below the minimum', () => {
    expect(checkPanelGeometry('notes', false, { ...ok, x: Number.NaN })).toBe('non-finite')
    expect(checkPanelGeometry('notes', false, { ...ok, h: Number.POSITIVE_INFINITY })).toBe('non-finite')
    expect(checkPanelGeometry('notes', false, { ...ok, w: -5 })).toBe('not-positive')
    expect(checkPanelGeometry('notes', false, { ...ok, w: 0 })).toBe('not-positive')
    expect(checkPanelGeometry('notes', false, { ...ok, w: 319 })).toBe('below-minimum')
    expect(checkPanelGeometry('video', false, { ...ok, w: 340 })).toBe('below-minimum')
  })

  it('lets a Music height fitted to its content go below the minimum only where asked, and only for Music', () => {
    // By default (arrangements, resizing rules) every minimum applies.
    expect(checkPanelGeometry('spotify', false, { ...ok, h: 160 })).toBe('below-minimum')
    expect(checkPanelGeometry('spotify', true, { ...ok, h: 120 })).toBe('below-minimum')
    // Presentation commands, maintenance and remembered rectangles (Step 4).
    expect(checkPanelGeometry('spotify', false, { ...ok, h: 160 }, { allowFittedHeight: true })).toBeNull()
    expect(checkPanelGeometry('spotify', true, { ...ok, h: 120 }, { allowFittedHeight: true })).toBeNull()
    // The width floor stays; other panels keep their height floor.
    expect(checkPanelGeometry('spotify', true, { ...ok, w: 300 }, { allowFittedHeight: true })).toBe('below-minimum')
    expect(checkPanelGeometry('notes', false, { ...ok, h: 210 }, { allowFittedHeight: true })).toBe('below-minimum')
  })
})

describe('visibilityPatch', () => {
  it('locks a hidden panel and unlocks a shown one', () => {
    expect(visibilityPatch(false)).toEqual({ isLocked: true, props: { visible: false } })
    expect(visibilityPatch(true)).toEqual({ isLocked: false, props: { visible: true } })
  })
})

describe('deepEqual', () => {
  it('compares plain records structurally', () => {
    expect(deepEqual({ a: 1, b: [1, { c: 'x' }] }, { b: [1, { c: 'x' }], a: 1 })).toBe(true)
    expect(deepEqual({ a: 1 }, { a: 1, b: undefined })).toBe(false)
    expect(deepEqual([1, 2], { 0: 1, 1: 2 })).toBe(false)
    expect(deepEqual({ a: null }, { a: {} })).toBe(false)
    expect(deepEqual(Number.NaN, Number.NaN)).toBe(true)
  })
})

describe('createUnsavedCanvasTracker', () => {
  it('knows at once that a board record changed, and forgets it once saved', () => {
    const store = createTLStore()
    const tracker = createUnsavedCanvasTracker(store)
    const page = store.schema.types.page.create({ name: 'Page', index: 'a1' }) as TLPage
    expect(tracker.hasUnsavedChanges()).toBe(false)
    store.put([page])
    expect(tracker.hasUnsavedChanges()).toBe(true)
    tracker.markSaved()
    expect(tracker.hasUnsavedChanges()).toBe(false)
    store.put([{ ...page, name: 'Renamed' }])
    expect(tracker.hasUnsavedChanges()).toBe(true)
    tracker.dispose()
  })

  it('ignores session-only records', () => {
    const store = createTLStore()
    const tracker = createUnsavedCanvasTracker(store)
    store.put([store.schema.types.pointer.create({}) as never])
    expect(tracker.hasUnsavedChanges()).toBe(false)
    tracker.dispose()
  })
})

describe('canvas safety', () => {
  afterEach(() => resetCanvasSafetyForTests())

  it('starts open and stops changes once judged unsafe', () => {
    const events: string[] = []
    const unsubscribe = subscribeCanvasSafety(() => events.push(getCanvasSafety().status))
    expect(canChangeCanvas()).toBe(true)
    enterUnsafeCanvasMode(null, 'history-not-cleared', false)
    expect(canChangeCanvas()).toBe(false)
    expect(canSaveCanvas()).toBe(true)
    expect(events).toEqual(['unsafe'])
    unsubscribe()
  })

  it('keeps saving suspended once suspended, even after a milder failure', () => {
    enterUnsafeCanvasMode(null, 'records-not-restored', true)
    expect(canSaveCanvas()).toBe(false)
    enterUnsafeCanvasMode(null, 'history-not-cleared', false)
    expect(canSaveCanvas()).toBe(false)
  })

  it('holds the instance record read-only while unsafe, whoever tries to lift it', () => {
    // The instance record cannot be built outside a browser here (it reads
    // the device pixel ratio), so the registered handler is called directly.
    // tests in browser-tests/presentation-publication.spec.ts cover the live editor.
    let handler: ((previous: TLInstance, next: TLInstance) => TLInstance) | undefined
    let removed = false
    const editor = { sideEffects: { registerBeforeChangeHandler: (type: string, fn: typeof handler) => { expect(type).toBe('instance'); handler = fn; return () => { removed = true } } } }
    const remove = installCanvasSafetyGuard(editor as never)
    const previous = { isReadonly: true, isFocused: false } as TLInstance
    const lifted = { isReadonly: false, isFocused: true } as TLInstance
    expect(handler!(previous, lifted)).toBe(lifted)
    enterUnsafeCanvasMode(null, 'history-not-cleared', false)
    expect(handler!(previous, lifted)).toEqual({ isReadonly: true, isFocused: true })
    remove()
    expect(removed).toBe(true)
  })
})

describe('board changes while the canvas is stopped', () => {
  afterEach(() => resetCanvasSafetyForTests())

  it('allows board changes normally and refuses them once stopped', () => {
    expect(() => assertBoardsCanChange()).not.toThrow()
    enterUnsafeCanvasMode(null, 'history-not-cleared', false)
    expect(() => assertBoardsCanChange()).toThrow(/Reload the page/)
  })
})
