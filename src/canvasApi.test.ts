import './test/setup'
import { describe, expect, it, vi } from 'vitest'
import type { Editor, TLShape } from 'tldraw'
import { createCanvasApi } from './canvasApi'
import type { AppStateValue } from './AppState'
import { createPanelProps } from './panelStore'
import type { PanelType } from './types'

function makeShape(type: PanelType, panelId: string): TLShape {
  const props = createPanelProps(type, panelId)
  return {
    id: `shape:${panelId}`,
    type: 'music-panel',
    x: 0,
    y: 0,
    rotation: 0,
    index: 'a1',
    parentId: 'page:page',
    isLocked: false,
    opacity: 1,
    props,
    meta: {},
    typeName: 'shape',
  } as unknown as TLShape
}

function editorWith(...shapes: TLShape[]): Editor {
  return { getCurrentPageShapesSorted: () => shapes } as unknown as Editor
}

function fakeState(overrides: Partial<{ deleteNote: ReturnType<typeof vi.fn>; isOperationPending: boolean }> = {}) {
  const deleteNote = overrides.deleteNote ?? vi.fn().mockResolvedValue(undefined)
  const state = {
    boards: { isOperationPending: () => overrides.isOperationPending ?? false },
    notes: { deleteNote },
  } as unknown as AppStateValue
  return { state, deleteNote }
}

describe('canvasApi note.delete', () => {
  it('deletes the note by id through the notes state, keyed to the panel that dispatched it', async () => {
    const shape = makeShape('notes', 'panel-notes')
    const { state, deleteNote } = fakeState()
    const api = createCanvasApi(editorWith(shape), () => state)

    await api.dispatch({ kind: 'note.delete', panelId: 'panel-notes', noteId: 'note-1' })

    // R2A: nothing but the note itself unless recovered writing is explicitly given up.
    expect(deleteNote).toHaveBeenCalledWith('note-1', 'panel-notes', [])
  })

  it('discards recovered writing only when the command says so, and then exactly the copies of that note', async () => {
    const shape = makeShape('notes', 'panel-notes')
    const record = (noteId: string, captureId: string) => JSON.stringify({ version: 2, captureId, writerId: 'writer-other-tab', lineageId: 'l', boardId: 'b', noteId, baseRevision: 'r', pendingRevisions: [], generation: 1, capturedAt: 1, capturedOn: 'pagehide', title: 'T', markdown: `unsaved ${captureId}` })
    window.localStorage.setItem('mic:note-recovery:v2:note-1:writer-other-tab:c1', record('note-1', 'c1'))
    window.localStorage.setItem('mic:note-recovery:v2:note-2:writer-other-tab:c2', record('note-2', 'c2'))
    try {
      const { state, deleteNote } = fakeState()
      const api = createCanvasApi(editorWith(shape), () => state)
      await api.dispatch({ kind: 'note.delete', panelId: 'panel-notes', noteId: 'note-1' })
      expect(deleteNote).toHaveBeenLastCalledWith('note-1', 'panel-notes', [])
      await api.dispatch({ kind: 'note.delete', panelId: 'panel-notes', noteId: 'note-1', discardRecoveredWriting: false })
      expect(deleteNote).toHaveBeenLastCalledWith('note-1', 'panel-notes', [])
      await api.dispatch({ kind: 'note.delete', panelId: 'panel-notes', noteId: 'note-1', discardRecoveredWriting: true })
      expect(deleteNote).toHaveBeenLastCalledWith('note-1', 'panel-notes', ['mic:note-recovery:v2:note-1:writer-other-tab:c1'])
    } finally {
      window.localStorage.clear()
    }
  })

  it('rejects when the panel does not exist on the canvas, without calling deleteNote', async () => {
    const { state, deleteNote } = fakeState()
    const api = createCanvasApi(editorWith(), () => state)

    await expect(api.dispatch({ kind: 'note.delete', panelId: 'missing-panel', noteId: 'note-1' })).rejects.toThrow(
      'No panel has the id "missing-panel".',
    )
    expect(deleteNote).not.toHaveBeenCalled()
  })

  it('rejects while a board operation is pending, without calling deleteNote', async () => {
    const shape = makeShape('notes', 'panel-notes')
    const { state, deleteNote } = fakeState({ isOperationPending: true })
    const api = createCanvasApi(editorWith(shape), () => state)

    await expect(api.dispatch({ kind: 'note.delete', panelId: 'panel-notes', noteId: 'note-1' })).rejects.toThrow(
      'Please wait for the current board operation to finish.',
    )
    expect(deleteNote).not.toHaveBeenCalled()
  })
})

describe('canvasApi Video panel control', () => {
  it('rejects a selectedVideoId that is not an enabled catalogue entry', async () => {
    const shape = makeShape('video', 'panel-video')
    const { state } = fakeState()
    const api = createCanvasApi(editorWith(shape), () => state)

    await expect(api.dispatch({
      kind: 'panel.update',
      panelId: 'panel-video',
      config: { selectedVideoId: 'https://www.instagram.com/reel/not-a-catalogue-id/' },
    })).rejects.toThrow('curated catalogue')
  })
})
