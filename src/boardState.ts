import { useCallback, useEffect, useRef, useState } from 'react'
import { type TLStoreSnapshot } from 'tldraw'
import type { CanvasCamera, Board, BoardSummary } from './types'
import {
  createBoard as createStoredBoard,
  deleteBoard as deleteStoredBoard,
  getBoard,
  withRecoveryOf,
  getBoardSummaries,
  initializeBoards,
  renameBoard,
  BoardWriteRejected,
  saveBoardDocument,
  setBoardTheme,
  subscribeStorageStatus,
  setActiveBoardId,
} from './storage'
import { SaveQueue } from './saveQueue'
import { retryDelay } from './noteSaveSchedule'
import type { PortableFraming } from './presentationRecovery'

/** See registerCanvasFraming. Both null when the view cannot be measured. */
export interface CanvasFraming {
  regionFor(camera: CanvasCamera | null): PortableFraming | null
  cameraFor(framing: PortableFraming): CanvasCamera | null
}
import { assertBoardsCanChange } from './canvasSafety'
import { forgetFullScreen } from './fullScreenMemory'
import { createSaveStatusStore } from './saveStatus'
import { deleteSavedWordGraph } from './wordGraph/wordGraphStorage'
import { BoardOperation } from './boardOperation'
import type { LocalPresentationRecovery } from './presentationRecovery'

/** The open board and the board list: loading, saving the canvas, and the operations that change which board is open. */
export function useBoardState() {
  const [boards, setBoards] = useState<BoardSummary[]>([])
  const [activeBoard, setActiveBoard] = useState<Board | null>(null)
  const [isReady, setIsReady] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const activeBoardRef = useRef<Board | null>(null)
  const [saveStatus] = useState(createSaveStatusStore)
  // Bounded automatic retry of failed board writes (P3B), as Writing has
  // (noteSaveSchedule.ts): the queue is tried again after 0.5, 1, 2 and 4 s,
  // then waits for Retry save, a flush or a new capture. One timer for the
  // queue: a retry runs the queue's pending writes -- the captures already
  // taken, each for its own board -- and never captures the live canvas. A
  // write that can never succeed (the board is gone, or newer) is not left
  // pending at all (updateDocument), so it is never retried.
  const [retry] = useState(() => ({ attempt: 0, timer: null as number | null }))
  const [boardWrites] = useState(() => saveStatus.source())
  // R1: a board-document write refused for good (the board is gone, or newer)
  // has not committed, and nothing later in the queue may make it look as if
  // it had. The refusal is kept per board, in a status source of its own that
  // only two things clear: a later document write for that board committing,
  // or another board (or the same one, freshly read) being loaded in its place.
  // Queue activity -- a rename, a theme, an empty flush -- does not.
  const [rejections] = useState(() => new Map<string, string>())
  const [rejectionStatus] = useState(() => saveStatus.source())
  const refreshRejection = useCallback(() => {
    const id = activeBoardRef.current?.id
    rejectionStatus.set(id !== undefined && rejections.has(id) ? 'failed' : 'saved')
  }, [rejectionStatus, rejections])
  const [saveQueue] = useState(() => {
    const queue: SaveQueue = new SaveQueue(
      (caught) => {
        boardWrites.markFailed()
        setError(caught instanceof Error ? caught.message : 'Could not save the board. Keep this tab open and try again.')
        if (retry.timer !== null) window.clearTimeout(retry.timer)
        retry.attempt += 1
        const delay = retryDelay(retry.attempt)
        retry.timer = delay === null ? null : window.setTimeout(() => {
          retry.timer = null
          void queue.flush().catch(() => {})
        }, delay)
      },
      (busy) => {
        boardWrites.markBusy(busy)
        // Emptied without a failure: the next failure starts a fresh set of retries.
        if (!busy && !queue.hasPending) retry.attempt = 0
      },
    )
    return queue
  })
  const [operation] = useState(() => new BoardOperation())
  const canvasFlushRef = useRef<(() => void | Promise<void>) | null>(null)
  const canvasRestoreRef = useRef<((board: Board) => (() => void)) | null>(null)

  const refreshSummaries = useCallback(async () => {
    setBoards(await getBoardSummaries())
  }, [])

  useEffect(() => subscribeStorageStatus((status) => { if (status) setError(status) }), [])

  useEffect(() => {
    let cancelled = false
    async function load() {
      try {
        const initial = await initializeBoards()
        let summaries = await getBoardSummaries()
        if (cancelled) return
        let board = await getBoard(initial.activeBoardId).catch(() => undefined)
        let openError: string | null = null
        // Listing is metadata-only and does not hit this, but opening the
        // remembered active board can still fail (schema mismatch, for
        // instance). Fall back to another board rather than stranding the
        // user on the loading screen with nothing to open; the unreadable
        // record is left untouched and stays listed for a build that can
        // read it.
        if (!board) {
          openError = 'Your last-opened board could not be read. Its stored data has not been changed.'
          for (const candidate of summaries) {
            if (candidate.id === initial.activeBoardId) continue
            board = await getBoard(candidate.id).catch(() => undefined)
            if (cancelled) return
            if (board) {
              await setActiveBoardId(candidate.id)
              break
            }
          }
        }
        if (!board) {
          // Every stored board failed to open, not only the active one (for
          // example, a schema version bump made all of them unreadable at
          // once): fall back exactly as if there were none, rather than
          // leaving nothing to open and no way to start one. Their records
          // are left untouched and stay listed.
          board = await createStoredBoard('A new board')
          if (cancelled) return
          summaries = await getBoardSummaries()
          await setActiveBoardId(board.id)
          openError = summaries.length > 1 ? 'None of your saved boards could be opened by this version. A new one has been started; their stored data has not been changed.' : null
        }
        if (cancelled) return
        setBoards(summaries)
        activeBoardRef.current = board
        setActiveBoard(board)
        setError(openError)
      } catch (caught) {
        if (!cancelled) setError(caught instanceof Error ? caught.message : 'Could not load your boards.')
      } finally {
        if (!cancelled) setIsReady(true)
      }
    }
    void load()
    return () => {
      cancelled = true
    }
  }, [])

  // The open canvas's view, for a board shared as composed (Step 6B): the
  // region a saved camera shows in this window, and the camera that shows a
  // received region here. Set by App.tsx while its editor is mounted.
  const canvasFramingRef = useRef<CanvasFraming | null>(null)
  const registerCanvasFraming = useCallback((framing: CanvasFraming) => {
    canvasFramingRef.current = framing
    return () => { if (canvasFramingRef.current === framing) canvasFramingRef.current = null }
  }, [])

  const registerCanvasFlush = useCallback((flush: () => void | Promise<void>) => {
    canvasFlushRef.current = flush
    return () => {
      if (canvasFlushRef.current === flush) canvasFlushRef.current = null
    }
  }, [])

  const registerCanvasRestore = useCallback((prepare: (board: Board) => (() => void)) => {
    canvasRestoreRef.current = prepare
    return () => { if (canvasRestoreRef.current === prepare) canvasRestoreRef.current = null }
  }, [])

  const flush = useCallback(async () => {
    // Invoke synchronously so visibility/pagehide captures changes even if
    // tldraw has not delivered its animation-frame listener yet.
    const canvasFlush = canvasFlushRef.current?.()
    await canvasFlush
    // An explicit flush (Retry save, a board operation) is a new attempt: once
    // the automatic retries are used up it may start them again.
    if (retry.timer === null) retry.attempt = 0
    await saveQueue.flush()
  }, [retry, saveQueue])

  const loadBoard = useCallback(async (boardId: string, flushCurrent = true) => {
    assertBoardsCanChange()
    const board = await getBoard(boardId)
    if (!board) throw new Error('The requested board no longer exists.')
    const restore = canvasRestoreRef.current?.(board)
    // Input is paused by the enclosing board operation. Take one final
    // snapshot before committing the active preference and ref handoff.
    if (flushCurrent) await flush()
    // Finish the editor handoff while the operation still owns the input
    // pause, not in a later React effect after input has been released.
    // The incoming board becomes the active one -- here, in React and as the
    // board a reload opens -- only once it is on the canvas: a restore that
    // fails (App.tsx restoreCanvas) leaves the outgoing board active, so the
    // canvas and the board its saves go to never disagree.
    const previous = activeBoardRef.current
    activeBoardRef.current = board
    // The board is read afresh: any refusal of earlier changes to it is over.
    rejections.delete(boardId)
    refreshRejection()
    try {
      restore?.()
    } catch (error) {
      activeBoardRef.current = previous
      throw error
    }
    setActiveBoard(board)
    setError(null)
    await setActiveBoardId(boardId)
  }, [flush, refreshRejection, rejections])

  const open = useCallback(async (boardId: string) => {
    assertBoardsCanChange()
    await flush()
    await loadBoard(boardId)
  }, [flush, loadBoard])

  const create = useCallback(async (name: string) => {
    assertBoardsCanChange()
    const board = await createStoredBoard(name)
    await refreshSummaries()
    await open(board.id)
  }, [open, refreshSummaries])

  const rename = useCallback(async (name: string) => {
    const current = activeBoardRef.current
    if (!current) return
    saveQueue.enqueue(`name:${current.id}`, async () => {
      const saved = await renameBoard(current.id, name)
      if (activeBoardRef.current?.id === saved.id) {
        activeBoardRef.current = withRecoveryOf({ ...activeBoardRef.current, name: saved.name, updatedAt: saved.updatedAt }, activeBoardRef.current)
        setActiveBoard((active) => active?.id === saved.id ? withRecoveryOf({ ...active, name: saved.name, updatedAt: saved.updatedAt }, active) : active)
      }
    })
    await saveQueue.flush()
    await refreshSummaries()
  }, [refreshSummaries, saveQueue])

  const setTheme = useCallback(async (themeId: string | null) => {
    const current = activeBoardRef.current
    if (!current) return
    saveQueue.enqueue(`theme:${current.id}`, async () => {
      const saved = await setBoardTheme(current.id, themeId)
      if (activeBoardRef.current?.id !== saved.id) return
      const { themeId: _previous, ...rest } = activeBoardRef.current
      activeBoardRef.current = withRecoveryOf({ ...rest, ...(saved.themeId ? { themeId: saved.themeId } : {}), updatedAt: saved.updatedAt }, activeBoardRef.current)
      setActiveBoard((active) => {
        if (active?.id !== saved.id) return active
        const { themeId: _stale, ...kept } = active
        return withRecoveryOf({ ...kept, ...(saved.themeId ? { themeId: saved.themeId } : {}), updatedAt: saved.updatedAt }, active)
      })
    })
    await saveQueue.flush()
    await refreshSummaries()
  }, [refreshSummaries, saveQueue])

  const remove = useCallback(async (boardId: string) => {
    assertBoardsCanChange()
    const removingActive = activeBoardRef.current?.id === boardId
    await deleteStoredBoard(boardId)
    // What this browser remembered about the board's full screen goes with it.
    forgetFullScreen(boardId)
    // A board's Word Graph is kept in its own database, so it is not removed with the board unless asked.
    // Failing to remove it must not leave the board half-deleted.
    await deleteSavedWordGraph(boardId).catch(() => undefined)
    if (removingActive) activeBoardRef.current = null
    const remaining = await getBoardSummaries()
    setBoards(remaining)
    if (!removingActive) return

    if (remaining[0]) {
      await loadBoard(remaining[0].id, false)
      return
    }

    const replacement = await createStoredBoard('A new board')
    setBoards(await getBoardSummaries())
    await loadBoard(replacement.id, false)
  }, [loadBoard])

  // The document changes on every drag and every edit, so it is kept on the
  // ref and in the database and not in React state: nothing renders from it,
  // and a state update here would re-render every panel on each change.
  // One captured state per write: the document, the camera and the board's
  // local presentation recovery were taken together (App.tsx saveNow) and
  // travel in one closure, so coalescing keeps a newer capture whole and a
  // retry writes the same coherent payload. `onCommitted` runs only after the
  // IndexedDB transaction has committed -- not when the write is queued.
  const updateDocument = useCallback((boardId: string, document: TLStoreSnapshot, camera: CanvasCamera, localPresentation?: LocalPresentationRecovery, onCommitted?: () => void, onRejected?: () => void): boolean => {
    // A delayed listener from the outgoing canvas must not save into the
    // destination, or resurrect a board the user has just removed.
    if (activeBoardRef.current?.id !== boardId) return false
    // A new capture after a failure deserves its own retries (one timer, still).
    if (retry.timer === null && retry.attempt > 0) retry.attempt = 0
    saveQueue.enqueue(`document:${boardId}`, async () => {
      let saved
      try {
        saved = await saveBoardDocument(boardId, document, camera, localPresentation)
      } catch (caught) {
        if (!(caught instanceof BoardWriteRejected)) throw caught
        // Permanent: the board is gone (deleted in another tab) or was saved by
        // a newer version. Not retried, not recreated, not downgraded: the
        // write is dropped, and the person is told. The status stays failed
        // until a later write succeeds.
        setError(caught.message)
        rejections.set(boardId, caught.message)
        refreshRejection()
        onRejected?.()
        return
      }
      if (rejections.delete(boardId)) refreshRejection()
      onCommitted?.()
      // This ref describes committed storage, not an optimistic snapshot.
      // The queue retains unsaved snapshots independently for retry.
      if (activeBoardRef.current?.id === saved.id) activeBoardRef.current = saved
      setError(null)
    })
    return true
  }, [refreshRejection, rejections, retry, saveQueue])

  /** Throws while the open board's latest changes were refused for good: they are not in storage (R1). */
  const assertNoRefusedChanges = useCallback(() => {
    const id = activeBoardRef.current?.id
    const message = id === undefined ? undefined : rejections.get(id)
    if (message !== undefined) throw new Error(message)
  }, [rejections])

  return {
    isReady,
    operation,
    boards,
    activeBoard,
    error,
    saveStatus,
    create,
    open,
    rename,
    setTheme,
    remove,
    refreshSummaries,
    updateDocument,
    getActiveBoardRecord: () => activeBoardRef.current,
    registerCanvasFlush,
    registerCanvasRestore,
    registerCanvasFraming,
    canvasFraming: () => canvasFramingRef.current,
    flush,
    assertNoRefusedChanges,
  }
}
