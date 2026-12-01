# Stage 1, step 1 — pre-commit clarification

Evidence labels: **[S]** verified in source, **[D]** verified by a diagnostic run, **[I]** inferred, **[P]** proposed, not verified, **[N]** not assessable here. Diagnostics: `docs/diagnostics/step1-precommit/precommit.spec.ts` (15 tests, all run in fresh browser contexts against the real app; board writes counted and failed at IndexedDB itself).

## A. Executive summary

- **Suitable to commit after bounded corrections.** None of the findings is a data-integrity defect in the helper itself, and unsafe mode cannot currently be reached by users: the helper has no production caller, only the development hook. But the step's report claims requirement 9 ("fallback implemented and verified") is met, and two reachable gaps in the fallback contradict that claim. They should be closed before the checkpoint is committed with that claim.
- **Save-before-publication is justified only for one rare case, and is not the simplest form.** It is necessary when rollback cannot be confirmed: without it, an earlier unsaved valid change was lost [D: stored y −300 instead of −283]. In every other case it adds one extra IndexedDB board write per grouped change (2 writes instead of 1) [D]. A capture-only version (snapshot taken, enqueued only on that rare failure) gives the same protection with no extra write on the success path. **Recommended correction.**
- **Unsafe restrictions protect board records, but not everything around them.** 19 mutation entry points tried while stopped (API commands, panel menus, keyboard, toolbar, Moment View, Editor mode) changed no document record [D]. However, app commands still change their own React state, refs and browser storage before their refused write. One of these crosses the controlled reload: a full-screen request made while stopped expanded the panel after reload, and the board saved that geometry [D]. **Recommended correction:** refuse the app's panel commands outright while stopped.
- **Board switching should not stay available.** It works, but the new board's Writing panel cannot open a note, the stopped state carries over, and the reload then reopens the new board rather than the one that failed [D]. **Recommend Alternative B** (block board operations while stopped).
- **Undo and redo are fully covered.** With undo history still present, the toolbar Undo and Redo buttons are absent, keyboard and Editor-mode shortcuts change nothing, and writing undo and redo still work [D]. Only the test needs strengthening.
- **No material blocker** once the corrections in section I are made. Committing *without* them would be acceptable only if the step report's requirement 9 claim is withdrawn (section K).

## B. Repository and scope

Branch `feature/canvas-layout-presets`, worktree `C:\local-dev\my-states-canvas-layout-presets`, HEAD `7f324914e7829c6a7c75f4d22870a626259d9ede`. Uncommitted step 1 changes: 7 modified files (`src/App.tsx`, `canvasPersistence.ts`, `global.d.ts`, `panelLayout.ts`, `panelStore.ts`, `spike/SpikeEditorLayer.tsx`, `utils.ts`) and new `src/canvasSafety.ts`, `src/presentationPublication.ts`, `src/presentationRules.test.ts`, `browser-tests/presentation-publication.spec.ts`. The source diff is byte-identical to the one recorded with the step report. **No production code was modified and nothing was committed in this assessment.** Added: `docs/diagnostics/step1-precommit/` and this report. Limits: Chromium only; no real Spotify; storage failure simulated by throwing `QuotaExceededError` from `IDBObjectStore.put`.

## C. Save-before-publication architecture

**Why it was added.** Requirement 6: if rollback cannot be confirmed, board saving is suspended, but earlier valid changes should be kept. Saving is suspended *after* the failure, so a valid change still waiting in the 300 ms debounce would then never be written.

**Actual sequence [S, D J]:**

```
publishPresentation (presentationPublication.ts:194)
 ├─ validatePresentation ............................... reads only (:148)
 ├─ isPresentationNoOp → return 'unchanged' ............ (:197)  ← rejections/no-ops stop here
 ├─ runtime.saveUnsavedBoardChanges() .................. (:200)
 │    App.tsx:337  if !tracker.hasUnsavedChanges() return
 │                 persist.cancel()                       (drop the pending debounce)
 │                 saveNow()                              App.tsx:215
 │                   if !canSaveCanvas() return          (:221)
 │                   getSnapshot(editor.store).document  ← 1. snapshot captured (synchronous)
 │                   boards.updateDocument(id, doc, cam) boardState.ts:208
 │                     if active board ≠ id return
 │                     saveQueue.enqueue('document:id')  ← 2. enqueued (replaces any older pending write for this board)
 │                       start() → drain() → write()     ← 3. IndexedDB write *started*; returns at first await
 │                   tracker.markSaved()                 (:224)  ← tracker reset at enqueue, not at durability
 ├─ markHistoryStoppingPoint; store.put ................ (:209–210)
 └─ afterPublish
                     … later, asynchronously …
                     saveBoardDocument: tx.store.put; await tx.done   ← 4. transaction complete = 5. durable
                     on failure: SaveQueue keeps the write pending, status shows "Not saved", retried on next enqueue or flush
```

A snapshot is durable only at step 4/5; the helper never waits for it. The tracker says "saved" from step 2 onward. That is safe only because the SaveQueue keeps a failed write and retries it (verified in E1 and F below), not because the data is on disk.

**How "unsaved" is known:** after-create/change/delete handlers on board record types set a flag synchronously inside the store transaction (`canvasPersistence.ts`, `createUnsavedCanvasTracker`); `saveNow` clears it. A rolled-back change can leave it set (one harmless extra save).

**Necessity by case [D unless noted]:**
| Case | Without pre-save | Pre-save needed? |
|---|---|---|
| Successful publication | Normal debounce saves both changes in one write (1 write) | No. Current code: 2 writes |
| Rejection / no-op | Pre-save not reached; 1 normal write | No, and it does not run [D B] |
| Failure, rollback verified (contained) | Normal saving continues and saves the verified state including the earlier change | No |
| Failure, history not cleared | Saving not suspended; same as above | No |
| **Failure, rollback not verified** | Saving suspended; earlier change **lost** (stored y −300) | **Yes**: with pre-save it was kept (−283) |

So every successful grouped change with unsaved work pays one extra board write to protect against the rarest failure.

**Alternatives:**
| | A: current (save first) | B: capture first, save only on unverified failure | C: no pre-save | D |
|---|---|---|---|---|
| Earlier valid change kept | Yes [D] | Yes [P]: the captured snapshot is enqueued before suspension | **No** [D] | — |
| Rejected change persisted | No [D] | No | No | — |
| Extra snapshot | When unsaved | When unsaved (same) | None | — |
| Extra IndexedDB write | 1 per grouped change with unsaved work [D] | Only on the rare failure | None | — |
| Memory | None held | One document snapshot, released when publish returns | None | — |
| SaveQueue interaction | Normal enqueue | Same, only in the failure path | — | — |
| Async complexity | None added (fire and forget) | None added | — | — |
| Freshness | Unaffected (synchronous) | Unaffected | — | — |
| Maintenance | Tracker reset at enqueue | Tracker untouched by the helper | — | — |

No simpler alternative D exists. The unverified case by definition cannot trust the store afterwards, so the valid state has to be captured before writing.

**Recommendation: B.** Same protection, no extra write on the normal path, and the helper no longer resets the unsaved tracker.

## D. Freshness and persistence failures

**Asynchronous boundaries.** None between preparation (if done in the same call) and `store.put`. The pre-save is synchronous up to the first `await` inside the IndexedDB write. A diagnostic that listened to every store change during `publishPrepared` saw nothing before the call returned [D J]. Nothing between validation and the put can change the board, page, editor, records, selection, read-only state, gesture or unsafe state, so validation is still current at the put [S]. The ABA concern applies only to a caller that prepares, waits, and publishes later; the existing guidance stands: prepare again just before publishing. No generation tracking is needed.

**Rejections and no-ops [D B]:** with an unsaved change pending, a rejected request and a no-op triggered no snapshot, no queue submission, no extra write (1 write total = the normal debounce), and no tracker change.

**Persistence failure:**
| Scenario | Publishes? | Mark | Records | Result | Earlier change | Status shown | Evidence |
|---|---|---|---|---|---|---|---|
| Snapshot or enqueue throws synchronously | No | No | Unchanged | `rejected: save-failed` | Still in the debounce | — | [D E2] |
| IndexedDB write fails (quota) | Yes | Yes | Changed | `published` | Retried: the next normal save replaced the failed one and succeeded; final stored state includes both changes | "Not saved", then cleared | [D E1] |
| Write fails *and* rollback not verified | No (failure) | Yes | Rolled back | `unsafe` (saving suspended) | Not on disk while stopped ("Not saved"); **saved by the retry when "Reload page" flushes**; after reload the change is there | "Not saved" | [D F] |
| Save already in progress | Yes | Yes | Changed | normal | SaveQueue runs one write per board at a time; newer pending replaces older pending; in-flight write finishes first | normal | [S saveQueue.ts:29–70] |
| Board switched while pending | — | — | — | — | The queued write keeps its board id; `updateDocument` refuses to enqueue for a board that is no longer active | — | [S boardState.ts:211] |
| Unsafe begins while a save is in flight or queued | — | — | — | — | Already-queued snapshots (taken before the failure) still write; anything after is refused by `canSaveCanvas` | — | [S, D D-current] |

A persistence failure before publication is never treated as history contamination [S]. Only exceptions from the mark or the put reach containment. One weakness: if the user closes the tab (instead of pressing Reload) while stopped with a failed pre-save write, the retry depends on the existing `pagehide` flush, which browsers may not complete [I].

**Queued and in-flight snapshots [S]:** one key per board (`document:<id>`), so an older pending snapshot is replaced by a newer one and cannot overwrite it; a failed write is kept only until a newer write for the same board is enqueued; the in-flight write is removed only if no newer one replaced it (`saveQueue.ts:70`). Snapshots captured before the failure are valid and stay eligible after suspension; none can be captured during the failed write (synchronous); after suspension `saveNow` refuses.

## E. Unsafe recovery lifecycle

**Scope.** The state is a module variable (`canvasSafety.ts`): it belongs to the browser page, not to a board or an editor instance. Page scope was chosen because the contaminated object is the editor's undo history, which lives as long as the page; a reload is the one reset known to be clean.

**Board switching while stopped and suspended [D H]:**
- Creating a board worked and opened Board B.
- Board B is read-only (stopped). Its panels cannot change (a move was refused).
- **Board B's Writing panel cannot be used.** It shows "No note selected": opening a board creates a blank note and records it as the active note through a panel configuration write (`notesState.ts:183`), which the read-only guard refuses.
- Board A: the earlier valid change and the pending writing were saved before the switch.
- **After reload, Board B opens, not Board A.**
- Board B is in fact clean (loaded from storage, history cleared), yet still treated as stopped.

| | A: current (page-lifetime, switching allowed) | **B: block board operations while stopped** | C: board-scoped recovery |
|---|---|---|---|
| Simplicity | as now | one guard | must reset the flag on clean load, handle `clearHistory` failing during restore, migrate refs |
| Predictability | poor: new board broken, wrong board after reload | clear: "reload to continue" | good if it works |
| Integrity | safe | safe | safe if correctly reset |
| Cross-board risk | none found | none | needs testing |
| Effort / tests | — | small | substantial |

**Recommend B.** Every action that puts another board on the canvas ends in `loadBoard` (`boardState.ts:125`): open (`:141`, board picker), create (`:146`), delete (`:184`, opens the next board), duplicate (`AppState.tsx:146`, opens the copy), archive import and shared-board import (`AppState.tsx` `importShared`, reached from `BoardShareReceiver.tsx:27` for incoming share links). Guard those public actions at entry (so nothing is created or deleted before the refusal), with `loadBoard` refusing as a second line. Do **not** guard the shared operation runner itself: export and share preparation also use it, and exporting a backup while stopped is useful and safe (it reads stored data after a flush that `canSaveCanvas` already restricts). Rename and board theme do not touch the canvas and may stay allowed.

## F. Unsafe mutation coverage

**What the mechanisms guarantee [S]:**
- `canChangeCanvas`: a flag; protects only code that checks it (the helper, Music growth and fit, the deferred-growth queue, undo/redo actions, Editor-mode undo).
- tldraw read-only: refuses `updateShapes`, `createShapes`, `deleteShapes` and the select tool's editing. It does **not** refuse `store.put`, `store.remove`, `loadSnapshot` or session changes (selection, camera).
- Instance guard: keeps read-only on, including against `withRestoreWriteAccess`, which the app uses for panel configuration writes and board restore.
- `canSaveCanvas`: blocks `saveNow` only (debounced saves, flushes, the hidden-tab save).

Live direct store writes in `src`: only the helper's `store.put` (guarded) and `loadSnapshot` in board restore (`App.tsx:164`, reachable only through board operations → section E).

**Inventory (stopped, history not cleared) [D G unless noted]:**
| Operation | Mutation path | Document changed? | Other state changed | Conclusion |
|---|---|---|---|---|
| Move / resize / show-hide / focus / bring to front / add / remove via `myStates.dispatch` | `writePanelShape`, `setPanelVisible`, `createShapes`, `deleteShapes` | No | none; calls return success | Protected; silent success |
| Panel config (`panel.update`, Images collection, Music choice, Video choice, note select/create) | `panels.updateConfig` → `withRestoreWriteAccess` → `updateShapes` | No | Images collection choice and `images.selectSampleCollection` refused | Protected; silent |
| Writing: new note | `createNote` (`notesState.ts:251`) saves the note, then `updateConfig` | No | **An empty note is created in storage; the panel keeps the old note** [D G2] | Protected but half-applied |
| Hide (panel menu) | `setPanelVisible` + `selectNone` | No | selection cleared | Protected |
| Full screen (panel menu) | refs + React state, `writePanelShape` | No | **`.is-full-screen` set and full-screen memory written to localStorage** | **Gap: applied after reload** [D G3] |
| Restore default size / focus view / delete / reset layout | refs and React state, then refused writes | No | refs and full-screen memory may be cleared | Protected; side state drifts |
| Delete key, Ctrl+D, grouping, reordering | tldraw actions (not read-only safe) | No | — | Protected |
| Native drag, resize, rotate | select tool | No | — | Protected |
| Music first-use growth, fit, zoom refit, deferred growth queue | guarded + read-only | No | — | Protected [D, previous step] |
| Full-screen refit effect | `withPanelEdit(history: ignore)` | No | — | Protected (read-only) |
| Moment View enter/exit | `updateInstanceState` | No | read-only held after exit | Protected |
| Editor mode round trip | Editor layer skips its geometry writes when read-only | No | — | Protected |
| Selection, pan, zoom | session records, camera | camera only | camera saved if saving allowed | Permitted (not board content) |
| Board operations | `loadSnapshot` | replaces the canvas | — | Permitted today → section E |
| Development hook `window.__presentation` | helper | guarded | — | Development builds only |

**Overall:** no document record changed through any of the 19 attempts [D G: `anyDocChangeOverall: false`].

**Pending operations [S, D]:** Music growth requests are refused and not queued; the deferred queue is cleared without running; Music fits and the refit effect are refused. The debounced save runs but `saveNow` refuses when suspended. **The one pending operation that escapes is browser-local full-screen memory: written while stopped, applied by board restore after the reload** (panel −220,−300,460×720 → −737,−397,1493×897, then saved) [D G3]. Music's remembered search height is page memory and is lost on reload [S].

**Misleading controls.** Panel menus, collection and music pickers, "New note", "Add panel" and API commands stay enabled and appear to succeed while doing nothing. The persistent notice explains the pause, which limits confusion, but the half-applied cases (full screen indicator, empty new note) are misleading.

**Minimum restrictions recommended:** refuse the app's panel commands (`hidePanel`, `deletePanel`, `togglePanelFullScreen`, `togglePanelFocusView`, `restorePanelDefaultSize`, reset layout, add panel, `restorePanel`) and `myStates.dispatch` mutations at their entry when `!canChangeCanvas()`, before they touch refs, React state or localStorage; refuse note create/select/delete in the same way (writing in the current note continues). Keep selection, pan, zoom, reading, writing in the open note, and writing saves.

## G. Undo and redo verification

With an earlier real change in history and clearing forced to fail (`canUndo: true`) [D I]:
- **Toolbar:** Undo and Redo buttons are **absent** (count 0 each). tldraw's `TldrawUiMenuItem` renders nothing in read-only mode unless the action is marked read-only-safe; undo and redo are not [S].
- **Keyboard:** Ctrl+Z, Ctrl+Shift+Z, Ctrl+Y on the canvas changed no document record. tldraw also disables these shortcuts in read-only mode, and the app's action override refuses them anyway [S, D].
- **Editor mode:** Ctrl+Z and Ctrl+Y changed nothing [D].
- **Context menu:** contains no undo or redo item [S].
- **Writing:** "Alpha. Beta." → Ctrl+Z → "Alpha." → Ctrl+Shift+Z → "Alpha. Beta."; canvas unchanged throughout [D].

No production change is needed. The step's browser test should assert that the buttons are absent instead of clicking them conditionally.

## H. Diagnostic results

| Test | Status | Result |
|---|---|---|
| A successful publication, current | Passed | 2 board writes (1 immediately) |
| A successful publication, without pre-save | Passed | 1 board write; same stored result |
| B rejection and no-op with unsaved change | Passed | 1 write (normal); no extra activity |
| C contained failure with unsaved change | Passed | Valid change stored; rejected change not stored |
| D unverified rollback, current | Passed | Valid change stored |
| D unverified rollback, without pre-save | Passed (shows need) | Valid change **lost** |
| E1 pre-save IndexedDB failure | Passed | Published; "Not saved", later cleared by the next save; final state stored |
| E2 pre-save throws synchronously | Passed | Rejected `save-failed`; records and history unchanged |
| F unverified rollback + failed pre-save, then Reload | Passed | Not stored while stopped; stored by the reload's retry |
| G 19 mutation entry points while stopped | Passed | No document change; full-screen indicator and memory set |
| G2 new note while stopped | Passed (shows gap) | Empty note created; panel keeps old note; typing goes to the old note |
| G3 full-screen request while stopped, then reload | Passed (shows gap) | Panel expanded after reload and saved |
| H board creation while stopped and suspended | Passed (shows gap) | Board B opens stopped with no usable note; reload reopens Board B; Board A's work saved |
| I undo/redo with history present | Passed | Buttons absent; shortcuts inert; writing undo/redo work |
| J synchronous publication | Passed | No store notification before return |
| Close tab instead of Reload with failed pre-save | Not executed | `pagehide` retry unverified [I] |
| Video panel choice, Music choice by UI | Not executed | Same `updateConfig` path as the collection choice [S] |

## I. Recommended corrections

| # | Problem | Evidence | Correction | Files | Size | Tests | Regression risk | Product decision? |
|---|---|---|---|---|---|---|---|---|
| 1 | Full-screen (and other app panel commands) change refs, React state and localStorage while stopped; full screen is applied after reload | [D G, G3] | Return early with a "canvas is paused" message in each App panel command and in `myStates.dispatch` mutations when `!canChangeCanvas()` | `App.tsx`, `canvasApi.ts` | small | Full-screen-while-stopped then reload; one API command | low (only affects stopped mode) | No |
| 2 | Board operations while stopped give a broken board and reopen the wrong board after reload | [D H] | Refuse board open, create, delete, duplicate and import while stopped (Alternative B), at each action's entry plus `loadBoard`; leave export, share preparation, rename and theme allowed | `boardState.ts`, `AppState.tsx`, `BoardShareReceiver.tsx` (message) | small | Board create/open refused while stopped; normal operations unaffected | low | **Yes** (Alternative B, your provisional preference) |
| 3 | Pre-save adds one IndexedDB write to every grouped change with unsaved work | [D A] | Alternative B: `captureUnsavedBoard()` returns a snapshot thunk when unsaved; containment enqueues it only before suspending saving | `presentationPublication.ts`, `App.tsx` | small | Rerun A, D, F | low | No (architectural, already in scope of requirement 6) |
| 4 | New note / note switch half-applied while stopped (orphan empty note) | [D G2] | Refuse note create/select/delete while stopped with a message; writing in the open note continues | `notesState.ts` | small | G2 inverted | low | Minor: confirms requirement 7 is met by keeping the open note writable |
| 5 | Step browser test clicks Undo only if present | [D I] | Assert absence of Undo and Redo while stopped | `browser-tests/presentation-publication.spec.ts` | trivial | itself | none | No |
| 6 | Step report overstates requirement 9 | this report | Update the report after corrections | `docs/stage-1-step-1-publication-helper-report.md` | trivial | — | — | No |

## J. Decisions requiring approval

- **Product:** block board operations while the canvas is stopped (correction 2).
- **Architectural:** replace save-first with capture-first (correction 3).
- **Technical detail (no decision needed):** corrections 1, 4, 5, 6.
- **Deviation 3 (no crash check):** tldraw emits a public `crash` event (`emit-types.ts:12`); the bare-put path never triggers it [D, previous step], and a crash through `editor.run` already replaces the canvas with tldraw's error screen. Its absence does not affect safe continuation; no change recommended. Deviations 1 and 2 stand.

## K. Commit readiness

**Ready to commit after the bounded corrections 1, 3, 4, 5 and 6, plus correction 2 subject to your approval of Alternative B.** Each is small, local to the stopped state or the helper, and testable with the diagnostics above.

If you prefer to commit the current code first as a checkpoint, that is low-risk *only* because no production code can enter unsafe mode yet. The step report's requirement 9 claim would then need to say the fallback is incomplete, and the corrections would become a precondition for integrating the helper into any existing operation.

Merging into main is a separate question and is not ready: the helper is not yet used by any operation, the restoration-metadata migration has not started, and the full regression has 12 pre-existing failures to be dealt with separately.

## Outcome (after review)

Both decisions were approved (block board operations while stopped; capture-first saving) and all six corrections were made. Re-running these diagnostics on the corrected code: a successful grouped change now makes one board write (A); an earlier valid change is still kept when saving stops (D, F); panel, API, note and board actions are refused while stopped and nothing is applied after the reload (G, G3, H); undo and redo unchanged (I). See `stage-1-step-1-publication-helper-report.md` for the final verification.
