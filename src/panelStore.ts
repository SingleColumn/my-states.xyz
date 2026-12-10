import { T, createShapeId, createTLStore, getIndices, type Editor, type TLPage, type TLShape, type TLShapePartial, type TLStoreSnapshot } from 'tldraw'
import type { CanvasCamera, BoardDraft, Panel, PanelConfigs, PanelLayout, PanelType } from './types'
import { PANEL_SHAPE_TYPE } from './panelShapeTypes'
import { documentSchema, panelShapeProps, type PanelShape, type PanelShapeProps } from './panelShapeSchema'
import { getPanelDefinition } from './panelRegistry'
import { createId } from './utils'

/**
 * Every read and write of a panel goes through here. tldraw's store is the
 * record of truth for a panel: its geometry, its order, whether it is shown,
 * and its configuration all live on the shape, so tldraw validates them,
 * persists them with the document, and undoes them together.
 *
 * Reads return a `Panel`, a plain view of the shape's props that components
 * can render. Writes take a patch and go through one function,
 * `writePanelShape`, which is where the choice of whether a write belongs in
 * the undo history is made. A user's edit is history; a write the app makes
 * on its own behalf (a lookup that fills in artwork, a normalisation on
 * load, a timer) is not, and passes `history: 'ignore'`.
 */

export function isPanelShape(shape: TLShape | undefined | null): shape is PanelShape {
  return !!shape && shape.type === PANEL_SHAPE_TYPE
}

const panelViews = new WeakMap<PanelShapeProps, Panel>()

/**
 * The panel a shape describes. tldraw keeps a shape's props object when only
 * its geometry changes, so the view is cached on the props: a drag does not
 * hand components a new panel object.
 */
export function panelFromShape(shape: PanelShape): Panel {
  const cached = panelViews.get(shape.props)
  if (cached) return cached
  const panel = {
    id: shape.props.panelId,
    type: shape.props.panel.type,
    config: shape.props.panel.config,
    visible: shape.props.visible,
    focusView: shape.props.focusView,
  } as Panel
  panelViews.set(shape.props, panel)
  return panel
}

/** Panel shapes in stacking order, hidden ones included. */
export function listPanelShapes(editor: Editor): PanelShape[] {
  return editor.getCurrentPageShapesSorted().filter(isPanelShape)
}

export function listPanels(editor: Editor): Panel[] {
  return listPanelShapes(editor).map(panelFromShape)
}

export function getPanelShape(editor: Editor, panelId: string): PanelShape | undefined {
  return listPanelShapes(editor).find((shape) => shape.props.panelId === panelId)
}

export function getPanel(editor: Editor, panelId: string): Panel | undefined {
  const shape = getPanelShape(editor, panelId)
  return shape ? panelFromShape(shape) : undefined
}

export interface PanelWriteOptions {
  /**
   * 'record' (the default) puts the write in the undo history, which is
   * right for anything the user did. 'ignore' keeps it out, for writes the
   * app makes by itself.
   */
  history?: 'record' | 'ignore'
  /**
   * For a configuration write that is a genuine new choice of content (music
   * chosen): a panel still at its short starting height grows to its default
   * height in the same write, so one undo takes back the choice and the
   * growth together. Never set for content that arrives by itself (a board
   * opening, artwork filled in, undo or redo).
   */
  expandFromStartingHeight?: boolean
}

export type PanelShapePatch = Partial<Pick<PanelShape, 'x' | 'y' | 'rotation' | 'isLocked'>> & {
  props?: Partial<PanelShapeProps>
}

const propsValidator = T.object(panelShapeProps)

let editDepth = 0

/**
 * Several writes that the user experiences as one action (leave focus view
 * and give the panel its size back; reset every panel's layout) are one undo
 * step: one stopping point before, and the writes inside share it.
 */
export function withPanelEdit<Result>(editor: Editor, name: string, fn: () => Result, options: PanelWriteOptions & { ignoreShapeLock?: boolean } = {}): Result {
  const history = options.history ?? 'record'
  if (history === 'record' && editDepth === 0) editor.markHistoryStoppingPoint(name)
  editDepth += 1
  try {
    let result!: Result
    editor.run(() => { result = fn() }, { history, ignoreShapeLock: options.ignoreShapeLock })
    return result
  } finally {
    editDepth -= 1
  }
}

/**
 * The one write path for panel shapes.
 *
 * The props are validated here, before tldraw sees them. tldraw validates
 * too, but a failure inside its transaction is treated as a crash of the
 * editor; checked first, a bad write is an ordinary error the caller gets
 * back (a command from an agent, say) and the canvas is untouched.
 *
 * A recorded write is its own undo step. tldraw merges consecutive changes
 * into one entry unless something marks a stopping point between them (its
 * own tools mark one at the start of every interaction), so without the mark
 * a config edit made right after a drag would undo together with the drag.
 */
export function writePanelShape(editor: Editor, panelId: string, patch: PanelShapePatch, options: PanelWriteOptions = {}) {
  const shape = getPanelShape(editor, panelId)
  if (!shape) return false
  const { props, ...rest } = patch
  const partial: TLShapePartial<PanelShape> = { id: shape.id, type: PANEL_SHAPE_TYPE, ...rest }
  if (props) partial.props = propsValidator.validate({ ...shape.props, ...props })
  const history = options.history ?? 'record'
  if (history === 'record' && editDepth === 0) editor.markHistoryStoppingPoint('panel write')
  editor.run(() => editor.updateShapes([partial]), { history })
  return true
}

export function updatePanelConfig<Type extends PanelType>(
  editor: Editor,
  panelId: string,
  patch: Partial<PanelConfigs[Type]>,
  options: PanelWriteOptions = {},
) {
  const shape = getPanelShape(editor, panelId)
  if (!shape) return false
  const panel = { type: shape.props.panel.type, config: { ...shape.props.panel.config, ...patch } } as PanelShapeProps['panel']
  const h = options.expandFromStartingHeight ? startingExpansionHeight(shape) : undefined
  return writePanelShape(editor, panelId, { props: h === undefined ? { panel } : { panel, h } }, options)
}

/**
 * A hidden panel keeps its shape, and with it its place and configuration,
 * so showing it again is one write. The shape is locked while hidden so
 * nothing on the canvas can select, move or delete what it cannot see.
 */
export function setPanelVisible(editor: Editor, panelId: string, visible: boolean, options: PanelWriteOptions = {}) {
  return withPanelEdit(editor, visible ? 'show panel' : 'hide panel', () => writePanelShape(editor, panelId, visibilityPatch(visible), options), { ...options, ignoreShapeLock: true })
}

/**
 * The two fields that say whether a panel is shown. They always change
 * together: a hidden panel is locked, a shown one is not. Shared by the
 * single-panel hide and show and by grouped presentation changes.
 */
export function visibilityPatch(visible: boolean): { isLocked: boolean; props: { visible: boolean } } {
  return { isLocked: !visible, props: { visible } }
}

export function setPanelFocusView(editor: Editor, panelId: string, focusView: boolean, options: PanelWriteOptions = {}) {
  return writePanelShape(editor, panelId, { props: { focusView } }, options)
}

/**
 * The height a panel still at its short starting height grows to when it is
 * first used (its default height, top edge kept), or undefined when it is not
 * eligible: resized already, never started short, locked or in focus view.
 */
export function startingExpansionHeight(shape: PanelShape): number | undefined {
  const definition = getPanelDefinition(shape.props.panel.type)
  if (shape.isLocked || definition.startingHeight === null || shape.props.focusView || shape.props.h !== definition.startingHeight) return undefined
  return definition.defaultLayout.h
}

export interface PanelPlacement {
  x: number
  y: number
  w?: number
  h?: number
  rotation?: number
}

/** The props a brand-new panel of a type starts with. */
export function createPanelProps<Type extends PanelType>(type: Type, panelId = createId('panel')): PanelShapeProps {
  const definition = getPanelDefinition(type)
  return {
    w: definition.defaultLayout.w,
    h: definition.defaultLayout.h,
    panelId,
    panel: { type, config: definition.createConfig() } as PanelShapeProps['panel'],
    visible: true,
    focusView: false,
  }
}

export function createPanelShape<Type extends PanelType>(
  editor: Editor,
  type: Type,
  placement?: PanelPlacement,
  options: PanelWriteOptions = {},
): PanelShape {
  const definition = getPanelDefinition(type)
  const id = createShapeId()
  const props = createPanelProps(type)
  const shape: TLShapePartial<PanelShape> = {
    id,
    type: PANEL_SHAPE_TYPE,
    x: placement?.x ?? definition.defaultLayout.x,
    y: placement?.y ?? definition.defaultLayout.y,
    rotation: placement?.rotation ?? 0,
    props: { ...props, w: placement?.w ?? props.w, h: placement?.h ?? props.h },
  }
  const history = options.history ?? 'record'
  if (history === 'record' && editDepth === 0) editor.markHistoryStoppingPoint('add panel')
  editor.run(() => editor.createShapes([shape]), { history })
  return editor.getShape(id) as PanelShape
}

/**
 * The shapes a draft's panels become. Every panel gets a shape, hidden ones
 * too (locked, so the canvas leaves them alone); a panel with no saved
 * layout takes its type's default place.
 */
export function shapesForDraft(draft: BoardDraft): TLShapePartial<PanelShape>[] {
  const ids = new Set(draft.panels.map((panel) => panel.id))
  if (ids.size !== draft.panels.length || ids.has('')) throw new Error('This board contains missing or duplicate panel identities. Its original data has been kept.')
  const layouts = new Map((draft.canvas?.panels ?? []).map((layout) => [layout.panelId, layout]))
  // A panel with no saved layout goes after every panel that has one.
  const orderOf = (panel: Panel) => layouts.get(panel.id)?.order ?? Number.MAX_SAFE_INTEGER
  const ordered = [...draft.panels].sort((left, right) => orderOf(left) - orderOf(right))
  return ordered.map((panel) => {
    const definition = getPanelDefinition(panel.type)
    const layout = layouts.get(panel.id)
    const visible = panel.visible
    const shape = {
      id: createShapeId(),
      type: PANEL_SHAPE_TYPE as typeof PANEL_SHAPE_TYPE,
      x: layout?.x ?? definition.defaultLayout.x,
      y: layout?.y ?? definition.defaultLayout.y,
      rotation: layout?.rotation ?? 0,
      isLocked: !visible,
      props: {
        w: layout?.w ?? definition.defaultLayout.w,
        // No saved layout means a brand-new board, where some panels start short.
        h: layout?.h ?? definition.startingHeight ?? definition.defaultLayout.h,
        panelId: panel.id,
        panel: { type: panel.type, config: panel.config } as PanelShapeProps['panel'],
        visible,
        focusView: panel.focusView,
      },
    }
    // Validate before entering editor.run: an exception inside a tldraw
    // transaction marks the editor as crashed, even if the caller catches it.
    T.object(panelShapeProps).validate(shape.props)
    T.number.validate(shape.x)
    T.number.validate(shape.y)
    T.number.validate(shape.rotation)
    return shape
  })
}

/**
 * A draft's shapes as a real tldraw document, built with no editor at all:
 * storage calls this so a board has its document from creation, rather
 * than waiting for the canvas to build one on first open. Uses only
 * documented store primitives (`RecordType.create`, `getIndices`), not the
 * editor's own internal bootstrap, since nothing here is ever shown on
 * screen directly.
 */
export function documentFromDraft(draft: BoardDraft): TLStoreSnapshot {
  const store = createTLStore({ schema: documentSchema })
  const page = documentSchema.types.page.create({ name: '', index: 'a1' as TLPage['index'] })
  const shapes = shapesForDraft(draft)
  const indices = getIndices(shapes.length)
  store.put([
    page,
    ...shapes.map((shape, order) => documentSchema.types.shape.create({ ...shape, parentId: page.id, index: indices[order] })),
  ])
  return store.getStoreSnapshot('document')
}

/**
 * A document as a draft, for the archive format and for anything that wants
 * panels without an editor. Order is stacking order.
 */
export function draftFromDocument(document: TLStoreSnapshot, camera: CanvasCamera | null): BoardDraft {
  const shapes = Object.values(document.store)
    .filter((record): record is PanelShape => record.typeName === 'shape' && (record as TLShape).type === PANEL_SHAPE_TYPE)
    .sort((left, right) => (left.index < right.index ? -1 : left.index > right.index ? 1 : 0))
  const panels = shapes.map(panelFromShape)
  const layouts: PanelLayout[] = shapes.map((shape, order) => ({
    panelId: shape.props.panelId,
    x: shape.x,
    y: shape.y,
    w: shape.props.w,
    h: shape.props.h,
    rotation: shape.rotation,
    order,
  }))
  return { panels, canvas: camera ? { camera, panels: layouts } : null }
}
