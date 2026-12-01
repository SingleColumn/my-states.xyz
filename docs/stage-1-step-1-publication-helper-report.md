# Stage 1, step 1 — presentation publication helper and unsafe-canvas fallback

Implements section M of `stage-1-publication-safety-assessment.md` under the approved exceptional failure contract, with the six corrections approved after `stage-1-step-1-pre-commit-clarification.md`. No layout presets, no restoration-metadata migration, and no existing presentation operation uses the helper yet.

## What was built

| File | Change |
|---|---|
| `src/presentationPublication.ts` (new) | `preparePresentation`, `validatePresentation`, `isPresentationNoOp`, `publishPresentation`, and containment. One history mark, then one `store.put`; no `editor.run` |
| `src/canvasSafety.ts` (new) | Page-lifetime "stopped canvas" state: `canChangeCanvas`, `canSaveCanvas`, `enterUnsafeCanvasMode`, `assertBoardsCanChange`, the shared refusal message, and a store guard that holds tldraw's read-only mode on while stopped |
| `src/panelLayout.ts` | `checkPanelGeometry` (finite, positive, at least the panel's minimum, focus-aware) |
| `src/panelStore.ts` | `visibilityPatch`, now also used by `setPanelVisible` (same behaviour) |
| `src/canvasPersistence.ts` | `createUnsavedCanvasTracker`: knows immediately whether the board has an unsaved change |
| `src/utils.ts` | `deepEqual` for no-op and rollback checks |
| `src/App.tsx` | Board saving skipped while saving is suspended; unsaved tracker; safety guard installed; runtime for the helper (board id, capture of unsaved work, selection reconciliation, message); app panel commands refused while stopped (hide, delete, full screen, focus view, restore size, restore hidden panel, reset panel, reset layout, add panel); undo/redo actions refused; automatic Music growth and fitting refused; contained-failure message; stopped-canvas notice with a **Reload page** button; development-only `window.__presentation` test hook |
| `src/canvasApi.ts` | `myStates.dispatch` refuses every command that would change the board or a panel's settings while stopped; writing in the open note, slideshow playback and appearance stay allowed |
| `src/boardState.ts`, `src/AppState.tsx` | Opening, creating, deleting, duplicating and importing boards refused while stopped (each action, plus `loadBoard`). Export, share preparation, rename and board theme stay allowed |
| `src/notesState.ts` | Creating, opening and deleting notes refused while stopped (they record the panel's note on the canvas); typing in the open note continues |
| `src/spike/SpikeEditorLayer.tsx` | Editor mode's own undo/redo shortcut refused while stopped |
| `src/global.d.ts` | Type of the development hook |
| `src/presentationRules.test.ts` (new) | 11 unit tests |
| `browser-tests/presentation-publication.spec.ts` (new) | 8 Chromium tests |

## How the approved contract is met

| # | Requirement | Implementation | Verified |
|---|---|---|---|
| 1 | Validation failures and no-ops change neither state nor history | All checks run before the mark: board/page/editor identity, read-only, select tool idle, record freshness, missing/duplicate panel, nested, rotated, geometry, hidden-lock rule, live-schema validation. No-op returns before the mark. Neither triggers any board save | Browser: 10 rejection kinds and a no-op leave records, selection, metadata and history unchanged. Diagnostic: no extra board write |
| 2 | Unexpected exceptions during marking or publication may clear Canvas history | Any exception from the mark or the put enters containment, which clears history | Browser: after-change failure → history empty, rejected change never returns through undo or redo |
| 3 | Resume only after rollback verified, history cleared, derived state reconciled | Containment order: check every prepared record and the page state against what was read → `clearHistory` (and confirm undo/redo are empty) → recompute the toolbar's selected panel → resume. Any step failing → stopped canvas | Browser: records equal the pre-failure state; toolbar selection matches the store again |
| 4 | Failures after a successful write handled separately | `afterPublish` runs outside the guarded block; its error is returned with `status: 'published'` | Browser: change kept, undo step intact, canvas not stopped |
| 5 | Stopped: no native interactions, presentation operations, automatic geometry, or undo/redo | tldraw read-only mode held on by a guard on the instance record; app panel commands, API commands, note create/open/delete and board operations refused at entry, before touching any other state; helper refuses `canvas-unsafe`; Music growth/fit refuse and queue nothing; undo/redo actions overridden; Editor-mode shortcut guarded | Browser: drag changes nothing; read-only cannot be lifted; toolbar Undo/Redo absent (present before the failure); Ctrl+Z, Ctrl+Shift+Z, Editor-mode Ctrl+Z/Ctrl+Y change nothing; full screen refused and not remembered, nothing applied after reload; API move and new note refused; board creation refused; Music growth does not happen. Diagnostic: 19 entry points, no document change |
| 6 | Suspend unsafe board saving; keep earlier valid changes | If rollback cannot be confirmed, saving is suspended for the page. Before each grouped write, a copy of the board is taken in memory if it has unsaved work; that copy is handed to storage only in this case, just before saving stops | Browser: earlier valid change stored; no board write after the failure; after **Reload page** the board shows the earlier change and not the rejected one. Successful grouped change: one board write in total (no extra write) |
| 7 | Writing unaffected | Containment and the stopped canvas leave typing, note saving and the writing editor's undo alone. Creating, opening or deleting a note waits for the reload, because which note a panel shows is canvas state | Browser: text typed inside the 500 ms save delay saved after containment; writing saved while stopped; writing undo works while stopped |
| 8 | Inform the user; controlled reload only | Contained: toast naming Canvas undo, and saying writing undo is unaffected. Stopped: alert with a **Reload page** button that saves notes first; refused actions say why; no automatic reload; tldraw's `hardReset` not used | Browser: messages and the button shown; reload restores a working canvas on the same board |
| 9 | Fallback implemented and verified before integration | Done in this step; no existing operation calls the helper | As above |
| 10 | Not an approval of the automatic-resizing policy | Unchanged: automatic writes still ignore history | — |

## Deviations from the section M specification

- **New file instead of `panelStore.ts`.** The helper lives in `src/presentationPublication.ts`, keeping `panelStore.ts` focused on single-panel writes.
- **`checkPanelGeometry` is not used by `panel.resize`.** That command clamps to the minimum; the helper rejects. Replacing one with the other would change existing behaviour.
- **No crash-state check in containment.** `editor.getCrashingError()` is internal to tldraw. The bare `store.put` path never sets it; a crash through `editor.run` already replaces the canvas with tldraw's error screen.
- **Capture of unsaved work before a grouped write.** Not in section M; added for requirement 6. Takes a document snapshot only when there is unsaved work; writes it only if rollback cannot be confirmed. (An earlier version saved it every time, adding one board write per grouped change; replaced after the pre-commit review.)
- **Board operations, note create/open/delete, app panel commands and API commands refused while stopped.** Added after the pre-commit review (approved).

## Verification

| Check | Result |
|---|---|
| `tsc -b --noEmit` (app and browser tests) | Clean |
| Full Vitest | **78 files, 695/695 passed** (including 11 new) |
| New Chromium spec | **8/8 passed** |
| Pre-commit diagnostics re-run (`docs/diagnostics/step1-precommit/`) | 14 of 15 passed with the expected results; G2 now stops at the new refusal of `note.create`, which is correction 4 working |
| Wider Chromium regression (undo, boards, full-screen, moment-view, notes-editor, editor-mode-zoom, toolbar, toolbar-layout, music-discovery, keyboard validation, board-share-receiver, new spec) | **136 passed, 1 skipped, 13 failed**. All 13 failures also fail on the unmodified code: the known `editor-mode-zoom.spec.ts:178` focus-size test; 11 `music-discovery.spec.ts` tests (checked earlier with these changes removed); and `notes-editor.spec.ts:295` (picture from the Images panel), which passed in the run before the corrections but fails three times out of three now, and fails the same way with all Step 1 changes removed, so it depends on the test environment, not on this step. The skip is the known `boards.spec.ts:373` fixme |
| Production build | Built after the corrections; no trace of the development hook; the stopped-canvas notice is present |

## Limitations

- **What still works on a stopped canvas.** Selecting, panning and zooming (session state and camera only). Controls *inside* panels that change a panel's settings (choosing an image collection, music, a video) stay clickable but their change is refused by read-only mode; the notice explains why.
- **Storage failure without a newer save.** If the one board save after a change fails, the app shows "Not saved" and keeps the write for the existing **Retry save** button or the next save. This is existing behaviour, unchanged by this step.
- **Hidden-lock rule.** An intentional lock on a hidden panel cannot be told apart from the visibility lock; such a panel would be unlocked when a grouped change reveals it (as manual Restore already does).
- **Deferred requests.** Anything that prepares a change and publishes it after a wait must prepare again just before publishing; record identity cannot detect an edit that was undone in between (documented on `preparePresentation`).
- **Existing bugs found, not fixed.** Two quick clicks in an empty Writing panel crash its toolbar. 11 `music-discovery` browser tests and `notes-editor.spec.ts:295` fail identically on the unmodified code.

## Next step

Step 2: move full-screen and pre-focus restoration facts into `instance_page_state.meta`, derived reactively, with hydration and retirement on board open, delete and switch.
