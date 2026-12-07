# Persistence P3B: Canvas durability implementation report

> **R1 qualifications (added after commit `4f5eeb9`).** Four statements were narrowed: gesture cancellation (an intermediate state can remain if the page ends before the reverted capture commits), the WebKit window (not only the ~30 ms transaction), mutations M9 and M11 (survived without violating the safety invariants, but are not behaviourally equivalent), and scheduling (the 150 ms and 1 s values are targets, not durable-completion guarantees). The approved policy is unchanged.

## A. Executive summary

**What was implemented.** The P3A recommendations, with the owner's approved settings, and nothing else:

1. **Bounded scheduling.** The unbounded 300 ms trailing debounce is gone. A Canvas change is now captured:
   - 150 ms after the latest change;
   - and never later than 1 s after the first change not yet captured.

   The schedule starts at the synchronous dirty-state boundary (the board-record side effects), not at tldraw's animation-frame store listener.
2. **Prompt gesture-end capture.** A drag, resize or rotation that has just finished is captured and queued at once, through the existing `saveNow` path and its gate. This happens at the end of the current task, after the follow-up maintenance (fits, provenance) has settled.
3. **Prompt cancellation capture.** A gesture cancelled with Escape is captured at once in its reverted state, timed from the key press. That capture is queued after any intermediate capture, so the reverted state is the one left in storage.
4. **Truthful save status.**
   - The board label says **Saving** from the moment a Canvas change exists.
   - It says **Saved** only once nothing is left uncaptured and the latest capture has committed. An older commit cannot conceal newer work.
   - It says **Not saved** when persistence is suspended or a write has failed.
5. **Bounded automatic retry.**
   - A failed board write is retried by itself after 0.5, 1, 2 and 4 s; after that it waits for Retry save, a flush or a new capture.
   - A retry runs only the captures already queued. It never captures the live Canvas.
   - A save that meets a deleted board, or a board saved by a newer version, is rejected permanently: it is not retried, and the board is not recreated.

**P3A findings resolved:**

| P3A finding | Status |
|---|---|
| No maximum wait: sustained activity wrote nothing until it stopped | Resolved: a write about every 1.03 s during a sustained drag and a sustained pan |
| ~300 ms loss window after every change | Gestures: captured within ~8 ms of release (median, Chromium). Other changes: ~150 ms |
| Label said "Saved" while a Canvas change waited | Resolved. A permanent test covers it |
| No automatic retry for Canvas writes | Resolved, bounded, with permanent rejection |

**Not changed:**
- the coherent capture (`captureBoardSave`);
- the read-modify-write transaction;
- the safety gate;
- last-writer-wins;
- Writing scheduling (250 ms / 2 s);
- every storage, archive and recovery format.

No Canvas recovery copy was introduced.

**Remaining limitations**, all accepted by the owner:
- A change is lost if the page ends before its transaction commits. For a gesture that window is the page's own processing of the pointer release, the scheduling of the capture task, and the queue and transaction time: about 10–15 ms in Chromium, and in WebKit 24–99 ms before the write is even issued, plus about 31 ms of transaction (R1 qualification; section L). For other changes it is about 150 ms.
- `pagehide` still cannot complete a board write.

**Status:** **P3B is accepted with explicitly documented bounded limitations** (section R). Every material acceptance criterion is met. The limitations are the owner-accepted residual window, which in WebKit is wider than the transaction time because the page itself is slow to process a pointer release, and the scenarios that can only be exercised on the dev server.

## B. Repository and baseline

| Item | Value |
|---|---|
| Branch | `feature/canvas-layout-presets` |
| Worktree | `C:\local-dev\my-states-canvas-layout-presets` |
| Starting commit | `05bcc3f3a4025e78d8cbdfb6b62ca0d05351604c` (P3A documentation; production source identical to `6d2e2d6`) |
| Earlier checkpoints in ancestry | `ee8adda` (P2), `4a7b366` (P2F), `6d2e2d6` (Writing final corrections), `05bcc3f` (P3A) |
| Final checkpoint | the P3B commit "fix(persistence): bound canvas saves and retry failed writes" (hash in the final response; created after this report) |
| Dependencies (unchanged) | tldraw 3.15.6, React 18.3.1, Vite 5.4.21, Vitest 4.1.10, TypeScript 5.9.3, @playwright/test 1.63.0. `package.json` and lockfile untouched |
| Formats (unchanged) | IndexedDB `DB_VERSION = 3`; board archive `formatVersion` 3; Canvas local presentation recovery `version: 1`; Writing recovery v2 |
| Composition-preserving sharing | Still enabled (`SHARE_AS_COMPOSED_APPROVED = true`) |
| Original worktree `C:\local-dev\music-images-canvas` | Untouched: still only `m .worktrees/feature-user-auth`, `M src/styles/images.css` |

**Production files changed:**

| File | Change |
|---|---|
| `src/canvasSaveSchedule.ts` | New. The bounded scheduler |
| `src/noteSaveSchedule.ts` | `boundedSaveDelay` extracted. Writing's `captureDelay` uses it with its own 250 ms / 2 s |
| `src/canvasPersistence.ts` | The unsaved tracker reports changes as they happen (`onChange`) |
| `src/App.tsx` | Scheduler wiring, gesture-end and cancel trigger, capture sequence numbers, Canvas status |
| `src/boardState.ts` | Queue-level bounded retry; permanent rejection; `updateDocument` returns whether it queued |
| `src/AppState.tsx` | Interface of `updateDocument` |
| `src/storage.ts` | `BoardWriteRejected` for a missing or newer board (same messages as before) |

**Tests added:**
- `src/canvasSaveSchedule.test.ts`: 8 tests;
- `browser-tests/canvas-durability.spec.ts`: 24 tests;
- one test in `browser-tests/presentation-publication.spec.ts`.

**Diagnostics.** Preserved and uncommitted, under `docs/diagnostics/persistence-p3a/`: the P3A scripts, plus `p3b-perf.mjs`, `p3b-gesture.mjs`, `p3b-idle-writes.mjs`, `p3b-cancel-events.mjs` and their `results/*.jsonl`. Earlier reports are unchanged.

**Applicable baseline** (`6d2e2d6`, carried to `05bcc3f`, which changed no production source):

| Check | Result |
|---|---|
| TypeScript | Clean |
| Vitest | 935/935 |
| Script tests | 13/13 |
| Full Chromium | 509 passed, 13 failed (known), 1 skipped |
| Production Writing | 48/48 |

## C. Architecture

**Unchanged pieces:**
- **The coherent capture.** `captureBoardSave(editor)` takes the document, camera and local presentation recovery from one moment. It is the only way a Canvas save captures anything.
- **The safety gate.** `saveNow` refuses to capture while `canSaveCanvas()` is false (an unverified rollback, Stage 1). It also refuses while a board is being loaded.
- **The queue and the transaction.** `boards.updateDocument` enqueues a job keyed `document:<boardId>`. The `SaveQueue` coalesces jobs per key, keeps a failed job pending, and runs one job at a time. `saveBoardDocument` reads the board and writes it back, keeping name and theme, in one transaction.

**New pieces:**
- **Dirty boundary.** The unsaved tracker's side-effect handlers run inside the store change. They now call `onChange(true)`, which starts the schedule and sets the status to pending in the same task as the change.
- **Scheduler.** `createCanvasSaveScheduler(due)` computes the next deadline from the trailing delay and the maximum wait. Its only action is `due()`, which is `saveNow()`.
- **Gesture trigger.** `editor.on('event')` notices when the select tool leaves a gesture state. A keydown re-check covers Escape, which tldraw handles without emitting an event. The trigger then calls `saveNow()` at the end of the task.
- **Durable acknowledgement.**
  - Each capture gets a sequence number.
  - The job's `onCommitted` (or `onRejected`) records it as settled.
  - The Canvas source of the board status is `pending` while anything is uncaptured or the latest capture has not settled.

**Shared with Writing:**
- the bounded-delay formula (`boundedSaveDelay`);
- the retry delays (`retryDelay`: 500, 1000, 2000, 4000 ms);
- the status precedence store (`createSaveStatusStore`: failed > pending > saving > saved).

**Canvas-specific:**
- the gesture trigger;
- the capture sequence;
- the queue-level retry timer;
- `BoardWriteRejected`.

```
change (store side effect, synchronous)
  ├─ tracker: unsaved = true ──► scheduler.change(inGesture)   status: pending
  │                                  │ 150 ms after latest (not in a gesture)
  │                                  │ ≤ 1 s after first uncaptured
  ▼                                  ▼
gesture ends (event / keydown) ─► setTimeout 0 ─► saveNow() ◄── flush / hidden / deadline
                                                    │ restoring? no board? gate closed? nothing new? → settle, stop
                                                    ▼
                                    captureBoardSave(editor)   seq = ++capturedSeq
                                    scheduler.settle(); tracker.markSaved()
                                                    ▼
                                    updateDocument → SaveQueue (key document:<id>)
                                                    ▼
                                    saveBoardDocument: read → BoardWriteRejected? → drop, Not saved
                                                    │ write (name/theme kept) → commit
                                                    ▼
                                    onCommitted → committedSeq = max(committedSeq, seq) → status
                                    (failure → queue keeps job → retry 0.5/1/2/4 s → Retry save)
```

## D. Save scheduling

**Trailing delay and maximum wait** (`src/canvasSaveSchedule.ts`):
- The first change not yet captured sets `unsavedSince`.
- Every change replaces the timer with `min(now + 150, unsavedSince + 1000) − now`.
- A change made while a gesture is in progress (`select.translating`, `select.resizing`, `select.rotating`, `select.dragging_handle`) uses only the maximum wait, `unsavedSince + 1000 − now`.

**Why gestures skip the trailing delay.** In WebKit, automated pointer moves arrive about 200 ms apart, so the 150 ms trailing delay saved a slow drag at every pause. A person hesitating mid-drag would see the same. Intermediate positions are not a finished action. The approved policy captures them "only through the maximum wait", and the completed gesture is saved at once.

**When an interval begins and ends.** It begins at the first change after a capture. It ends at each capture (`settle()`), whichever trigger caused it. The next change starts a new one.

**Scheduling origin.**
- `markUnsaved` runs in the board-record side effects, inside the store transaction.
- tldraw's `store.listen` callback now only counts `saveActivity.boardUpdates` for the Developer report. It no longer schedules anything.
- So the frame of delay P3A found before the debounce even started is gone. Hidden tabs, where animation frames do not run, schedule normally.

**Animation-frame listener.** It is not on the save path any more. A capture taken before the listener has heard of a change still contains it, because `captureBoardSave` reads the store, not the listener.

**Timer ownership.** One scheduler per mounted editor, created in `handleMount`:
- `persistCanvasRef` exposes `request()` (a forced save soon, for migrations and continued holds) and `cancel()`;
- unmount cancels it, removes the gesture listeners and clears the pending gesture timeout;
- `restoreCanvas` cancels it before every board load.

**Duplicate suppression.**
- `saveNow` returns without capturing when the tracker has nothing new, unless a forced save was requested.
- Every capture settles the scheduler.
- So a gesture-end capture followed by the 1 s deadline writes once. The permanent test "one completed drag is one write" counts exactly one write after `pointerup`.

**Explicit flush.** `registerCanvasFlush(() => saveNow())`:
- Board operations (switch, share, export, duplicate, Try again, Retry save) await `boards.flush()`. That captures anything uncaptured, then awaits the queue.
- The old `persist.cancel()` before the flush is now inside `saveNow` (`settle`).
- A flush with nothing new captures nothing. The tracker is synchronous, so "nothing new" is exact: the reason flush used to always take a fresh snapshot (the listener lagging by a frame) no longer applies.

**Board lifecycle.**
- A board switch flushes the outgoing board first (`loadBoard`), which settles the scheduler.
- `restoreCanvas` cancels any deadline before the replacement loads.
- Changes made by the load are fenced by `restoringCanvasRef`, and the tracker is marked saved after the load.

**Measured** (Chromium, dev server; `p3b-perf.mjs`, `p3b-gesture.mjs`; source = final P3B production code):

| Measurement | P3A (`05bcc3f`) | P3B |
|---|---|---|
| Command change → write issued (browser test B) | ~300 ms + a frame | 140–290 ms window asserted; ~150–160 ms observed |
| Writes during a 4 s continuous drag (3 / 40 panels) | 0 / 0 | 3 / 3, at 1015–1032 ms intervals |
| Writes during a 4 s continuous pan (3 / 40 panels) | 0 / 0 | 3 / 3, at 1018–1049 ms intervals |
| Completed drag: release → write issued (median / max, 7 gestures) | 311.8 / 320 ms | 7.5 / 10.5 ms |
| Completed drag: release → committed | 313.2 / 321.1 ms | 8.8 / 13.7 ms |
| Completed drag: release → label "Saved" | 322 ms | 22.4 ms |
| Writes per completed gesture | 1 | 1 |

## E. Gesture completion and cancellation

**The completion boundary.**
- tldraw 3.15.6 emits `editor.on('event')` after `root.handleEvent` has run the tools.
- A `pointer_up` that ends a translate or resize finds the select tool back in `select.idle` (or `pointing_*`), no longer in a gesture state.
- The trigger records that a gesture was in progress. On the first event that finds none, it schedules `saveNow()` with `setTimeout(0)`.

**Final-state ordering.**
- Translate and resize complete synchronously inside `pointer_up`: final position and size, history mark, and the `onTranslateEnd` / `onResizeEnd` handlers.
- The app's own reactions are queued as microtasks or run in the same task: hand-sizing provenance, Music fit maintenance, composition protection. They have all run before a `setTimeout(0)` callback.
- So the capture includes the final geometry and its provenance together. Permanent test "A: a completed resize is saved at once" checks:
  - the stored size;
  - the stored provenance entry for that panel (`local.presentationRecovery.provenance`);
  - the reopened size.

**Prompt capture.**
- The trigger saves only if the tracker reports a change. A click, a selection or a hover enters no gesture state and writes nothing (permanent test "clicks, selection and hover").
- A completed gesture with no net change writes nothing either.

**Cancellation.**
- Escape during a translate or resize runs `cancel()` → `bailToMark`, inside tldraw's own key handling. This emits no event, and the next event is `key_up:Escape` (`p3b-cancel-events.mjs`).
- The trigger therefore also re-checks after every keydown (capture listener, `setTimeout(0)`).
- The reverted records are a store change like any other. The tracker marks them unsaved, and the save is issued promptly: under 100 ms from the in-page keydown, asserted. In Chromium it is a few milliseconds.

**Intermediate captured states.** During a long gesture the 1 s maximum wait captures intermediate geometry. The reverted capture is queued after it in the same ordered key (`document:<id>`). The queue coalesces a pending older job with the newer one, and an in-flight job is followed by the newer one. So once the reverted capture commits, an intermediate capture can no longer be the latest stored state. If the page ends before the reverted capture commits, the earlier intermediate state may remain in storage: that is the accepted asynchronous durability limitation, not a guarantee (R1 qualification).

**Permanent tests:**
- "D: a long drag saved part-way and then cancelled with Escape…" checks:
  - an intermediate position committed;
  - the reverted write issued <100 ms after the keydown;
  - storage back to the original;
  - the reopened board.
- "D: a cancel while the intermediate save is still in flight…" holds the intermediate write open, cancels, releases, and asserts that the reverted position is what remains.

**History.** Cancellation uses tldraw's own `bailToMark`, unchanged. Undo and redo of a hand resize are covered by "E: a hand resize of Music, undone and redone with the keyboard": storage follows each step, with size and provenance together.

## F. Save status

| State | Canvas source of the board status |
|---|---|
| Change made, not captured | `pending` (set synchronously from the dirty boundary) |
| Captured, queued or in flight | `pending` until that capture's transaction commits; the queue's own `saving` also applies |
| Latest capture committed, nothing new | `saved` |
| Older capture committed, newer one queued or uncaptured | `pending` (`committedSeq < capturedSeq` or tracker dirty) |
| A board write failed (any key) | `failed` from the queue source until a later write succeeds |
| Persistence suspended (unsafe state) | `failed`: the label says Not saved beside the containment notice |
| Newer-version compatibility hold, nothing captured | `saved` (the board is intentionally not written; the hold notice explains) |
| Board unmounted | Canvas source reset to `saved` |

**Combined status.**
- The board label shows the worst of all sources, in precedence order failed > pending > saving > saved. The sources are each Writing note, the queue, and the Canvas.
- A Writing change pending while the Canvas is saved shows Saving, and the reverse also shows Saving.
- Name and theme writes go through the same queue under their own keys, so their failures and retries show in the same label.

**Wording.** No user-facing wording changed. The label still reads Saving…, Saved in this browser, or Not saved, and the error banner messages are the existing ones.

**The 800 ms anti-flicker.** Writing's label has a rule: a 'saving' status that resolves within 800 ms keeps showing "Saved" (`BoardSaveStatus`). The Canvas source uses `pending`, not `saving`, so a Canvas change always shows Saving until committed. That is what P3A asked for. Permanent tests:
- "B" (Saving at 20 ms after a change);
- "C" (never Saved while storage lags the live position during a sustained drag);
- "F" (an older commit does not make a newer change look saved).

## G. Automatic retry

**Schedule.**
- On a failed queue job, `onError` marks the status failed, shows the error, and increments `retry.attempt`.
- It sets one timer for `retryDelay(attempt)`: 500, 1000, 2000, 4000 ms. After the fourth there is no further timer.
- The timer runs `queue.flush()`, which re-runs the queue's pending jobs.

**Ownership.**
- One retry state per `useBoardState`, which is one per tab.
- The queue owns the pending jobs. The timer only asks the queue to run them.
- The attempt counter resets:
  - when the queue empties without a pending failure;
  - on an explicit `flush()` once retries have stopped (Retry save, a board operation);
  - on a new capture once retries have stopped.

**Failure classification.**

| Failure | Classified as | Behaviour |
|---|---|---|
| Board missing (deleted in another tab) | `BoardWriteRejected('board-missing')` | Dropped, not retried, not recreated; message "This board no longer exists. Your changes have not been saved."; status failed |
| Board saved by a newer version | `BoardWriteRejected('newer-version')` | Same; never downgraded |
| Anything else (transaction abort, I/O error, quota) | Transient | Retried on the schedule |

**Queue interaction and supersession.**
- Jobs are keyed per board document. A new capture for the same board replaces the pending failed one.
- The retry then writes the newest capture, not the obsolete one. The obsolete capture is never written after a newer one, because jobs for one key run in order.
- **Captured-payload identity.** A retry re-runs the job closure holding the captured document, camera and local presentation, with its board id. It never captures the live Canvas.

**Exhaustion.**
- After four retries the job stays pending and the label says Not saved. The live Canvas still holds the change.
- Retry save, a board operation's flush, or the next Canvas change runs it again.
- Permanent test "G: a failed board write is retried by itself; after the retries are used up the change is kept and Retry save works" checks:
  - automatic recovery from one abort;
  - exhaustion after six failures, with no further attempts for 2 s;
  - Retry save succeeding.

**Deleted-board safety.** Permanent test "H: a board deleted in another tab is not recreated by a stale tab's retry, and is not retried again":
1. A stale tab's retries run out.
2. The board is deleted elsewhere.
3. Retry save meets the missing board. The board stays absent, and **no further attempts** happen over 8 s (counted at the readwrite `get` every attempt starts with).

**Independent name and theme.** The transaction re-reads the record and writes the new document with the record's current name and theme. Permanent tests:
- "H: a retried geometry write keeps a rename made meanwhile in another tab";
- "H: a retried geometry write keeps a theme chosen meanwhile in another tab".

## H. Safety containment

**New triggers and the gate.** Every new trigger calls `saveNow`, never `captureBoardSave` directly:
- the trailing deadline;
- the maximum-wait deadline;
- gesture end;
- cancel;
- `request()`.

`saveNow` still checks, in order: a load in progress, no board, `canSaveCanvas()`. Only then does it check for changes and capture.

**Authorized earlier captures.** Retry operates on the queue, so it writes only captures taken while the gate was open. Permanent test "P3B: with board saving stopped, no deadline, hiding or flush writes the unverified canvas, the label says Not saved, and an earlier valid capture that failed is retried alone" (presentation-publication spec), using the Stage 1 injected-failure mechanism:
1. A valid capture fails to commit.
2. A presentation change then fails with an unverifiable rollback, which suspends persistence.
3. The test asserts:
   - exactly two board writes, carrying the same document and local payload (the valid capture and its automatic retry);
   - nothing more after a synthetic hide and 2.5 s (deadline, maximum wait and hidden-page flush all refused);
   - `.board-save-status.is-failed`;
   - the containment alert visible.

Existing Stage 1 containment scenarios A–F (`presentation-publication.spec.ts`, `canvasSafety` tests) pass unchanged, in the Canvas-related run and the full regression.

**Newer-version hold.**
- A board held for a newer version is never captured. `saveNow` is gated by the hold as before.
- A save that does reach a newer board is rejected permanently (`newer-version`), not retried.
- The status shows Saved while held with nothing captured, so a camera move on a held board does not read as "waiting to be saved".

## I. Lifecycle results

All Chromium runs were on the dev server, with genuine drags, an independent reader page, and the P1 tab-close methodology (`canvas-lifecycle.mjs`). Kept = the committed record equals the live position after the ending.

**Completed drag** (`p3b-final`, final source, 3 runs per cell, 27 in all; elapsed = test-side time from release to the ending):

| Ending | ~0 ms (13–29 ms actual) | ~100 ms (115–128 ms) | ~250 ms (266–278 ms) |
|---|---|---|---|
| Reload | 3 of 3 kept | 3 of 3 | 3 of 3 |
| Navigation away | 3 of 3 | 3 of 3 | 3 of 3 |
| Tab close | 3 of 3 | 3 of 3 | 3 of 3 |

27 of 27 kept. The same matrix at baseline `6d2e2d6` kept 4 of 27 (`results/canvas-lifecycle.jsonl`, labels `p3b-final` and `baseline-6d2e2d6`). **Production build** (`vite preview`, label `p3b-final-production`, 2 runs per cell): 18 of 18 kept. The label read "Saving…" immediately after release in every run; at baseline it read "Saved".

**Earlier results for comparison:**
- Baseline `6d2e2d6`: 0 of 24 kept for reload and navigation within ≤ 285 ms; 4 of 12 kept for tab close within ≤ 271 ms.
- The P3A prototype: 36 of 36 kept.

**Change with no gesture** (panel command, reload) at about 0, 100 and 200 ms: dev server: 0 of 3 kept at 20–26 ms, 0 of 3 at 112–118 ms, 3 of 3 at 213–227 ms; production: 0 of 2 at 10–25 ms, 2 of 2 at 211–222 ms. Expected: lost before ~150 ms plus the transaction time, kept after. Accepted by the owner.

**Sustained activity.** About one write per second during continuous drag and pan, with the end of a drag committed at once. Permanent test C asserts:
- 3–6 writes in 4.5 s;
- at least 3 distinct committed positions sampled during the drag;
- the label never Saved while storage lags the live position;
- the final position committed within 1 s of release.

**Cancelled gesture.** The reverted position is committed. Its write is issued <100 ms after the keydown, asserted in all three browsers (section L).

**Hidden page** (permanent test J, raw-CDP Chromium with a genuinely hidden tab):
1. A change with no gesture.
2. The tab is hidden within its 150 ms, with no `pagehide`.
3. The change is committed while hidden (`visibilitychange:hidden` observed, `pagehide` not).

**Capture versus commit.** Capture happens at the trigger. Commit follows by the transaction time:

| Browser | Transaction time |
|---|---|
| Chromium | ~1–2 ms |
| WebKit | ~31 ms (P3A) |

A page ending between the two loses the change. Abrupt termination was not newly exercised: P3A's results stand (a renderer crash or browser kill loses whatever has not committed).

## J. Presentation and Music integration

- **Automatic geometry** (Music fit, focus layout, full-screen restoration). These run through the same store and mark the board unsaved like any change, so they are saved by the 150 ms or 1 s deadline. Their grouped publication (Stage 1) is unchanged: a capture is either before or after a publication's records, and the gate covers failures. The existing automatic Music geometry, arrangement and layout suites pass (sections O, K).
- **Focus, full screen and search collapse.** The facts are saved with the board as before. `instance_page_state` presentation-fact changes now call `markUnsaved()`, which schedules, instead of only setting the flag.
- **Hand-sizing provenance.** Captured with the final rectangle (test A resize; test E undo and redo).
- **Composition protection.** The `composition-protection.spec.ts` suite passes unchanged: protected composition, hand resize, the resource-choice release, sharing as composed.
- **Layout application.** Saved by the 150 ms deadline, or by the flush if the person switches boards at once (test "K: a layout applied and an immediate board switch").
- **Undo and redo.** History is unchanged. Each step is saved (test E).
- **Reopened behaviour.** Tests A, D, E and L reopen the board and compare geometry, provenance and pictures.

## K. Existing application workflows

| Workflow | Result |
|---|---|
| Board switch straight after a drag | Outgoing board keeps it; nothing reaches the other board (test K) |
| Board switch straight after a command change (A → B → A) | Each board keeps its own panels (test K) |
| Board switch straight after a layout | Outgoing board keeps the layout (test K) |
| Board deletion in another tab | Stale saves are dropped, never recreate it (test H) |
| Duplicate straight after a change (inside 150 ms) | Board and copy both hold it (test K) |
| Export straight after a drag | Archive, re-imported, holds the drag (test K) |
| Share straight after a drag | Uploaded archive, re-imported, holds the drag (test K) |
| Local imported pictures | Drag saved promptly, no picture data in the document, pictures back on reopen (test L, Chromium) |
| Recovery Try again with a dirty Canvas | Writing and Canvas committed before the reload (`writing-durability.spec.ts`, P3A Try again tests) |
| Writing persistence and recovery | Unchanged; full Writing suites pass (section O) |

## L. Cross-browser verification

**Browsers:** Chromium 153.0.8010.12, Firefox 155.0 and WebKit 26.6 (Playwright 1.63.0's own builds, already installed; nothing upgraded).

**Inventory:** `canvas-durability.spec.ts` (24 tests) plus the Writing durability, keyboard-and-focus and hidden-page specs, in Firefox and WebKit (`docs/diagnostics/persistence-p1/xbrowser/playwright.config.ts`).

**Results:** Final runs on the final test tree:

- **Canvas spec, Firefox and WebKit (one worker):** 43 passed, 5 skipped. The skips are L and J in both browsers, and Share in WebKit.
- **First full cross-browser run** (Writing specs plus the Canvas spec, two workers): 131 passed, 8 skipped, 5 failed, all in the WebKit Canvas spec. Firefox passed everything, and every Writing test passed in both browsers. The five failures:
  - **C** and **G** were load-related (1.8 GB free memory). Both pass when run alone: C 4/4 and 2/2, G 2/2.
  - **H (theme):** WebKit's ~2 s automated drag used up the injected failures part-way through the gesture, so the test now uses a panel command, as G does.
  - **E:** in WebKit, clicking a panel title leaves keyboard focus in the Writing note, so Ctrl+Z went to the note. The test now focuses the canvas before undoing. This is an existing WebKit behaviour: P3B changed no focus code. It was not compared on the baseline.
  - **K Share:** WebKit does not expose the upload body to request interception, so the test skips in WebKit. K Export covers the archive there.
- **C's label assertion was corrected.** WebKit's automated moves are ~200 ms apart, so a sample can fall after a capture has committed and before the next move, when "Saved" is true. The test now asserts the real property: whenever the label says Saved, storage holds the live position; otherwise it says Saving; and it says Saving at least once during the drag. Mutation M5 is still caught by B and C after this change.

**Skipped:**
- L (folder upload is automatable only in Chromium);
- J (drives a Chromium of its own over DevTools).

**Test adaptations.** Product assertions were not weakened.

| Test | Adaptation |
|---|---|
| A (one write) | Counts writes from `pointerup`: a slow automated drag may also have been saved part-way by the 1 s maximum wait |
| C | Samples by the clock, not by move count |
| D | Times the cancel from the in-page keydown, because delivery of the key can lag |
| G | Uses a panel command for exactly one write |
| A (resize) | Uses the left handle: at the window edge tldraw edge-scrolls and keeps resizing after release |

**Browser timing.**
- WebKit's automated pointer moves are ~200 ms apart. This led to the product change that applies only the maximum wait during a gesture (section D).
- WebKit transactions take ~31 ms, but the residual gesture window there is wider than the transaction time: it also includes the page's pointer-release processing and the scheduling of the capture task (measurements below).

**Final lifecycle matrix** (`canvas-lifecycle-xbrowser.mjs`, label `p3b-final`, 2 per cell):
- **Firefox:** 16 of 16 kept, at every delay from ~9 ms.
- **WebKit:** 13 of 16 kept. It lost both reloads at 12 and 28 ms and one tab close at 11 ms. Everything from ~100 ms was kept.

A focused WebKit sample measured the page's own timing (labels `p3b-final-webkit-window` and `p3b-final-*-timing`):

| Browser | First task able to run after release | Write issued after release |
|---|---|---|
| WebKit | 13–238 ms (an independent `setTimeout(0)` queued in a capture-phase `pointerup` listener) | 24–99 ms |
| Chromium | 9–12 ms | 10–14 ms |

So in WebKit the window is the page's own pointer-release processing and rendering, plus the ~31 ms transaction. It is not added scheduling delay: the trigger is the same end-of-task deferral as the P3A prototype, which kept 2 of 2 WebKit reloads at ~0 ms in a smaller sample, against 1 of 4 and 0 of 2 now. All the observed losses fall inside that measured window. Capturing synchronously inside the release event could gain a few milliseconds, but it would risk capturing before the provenance and fit maintenance has settled (section E). It was not done.

**Not verified:**
- Playwright WebKit is not Safari;
- back-forward cache restoration with pending work;
- browser tab discarding;
- whole-browser termination;
- OS shutdown and power loss.

## M. Performance

| Measure | P3A (`05bcc3f`) | P3B |
|---|---|---|
| Frame interval during a 4 s drag, 3 panels (median / p95 / max) | 16.7 / 16.8 / 16.8 ms | 16.7 / 16.8 / 16.8 ms |
| Frame interval during a 4 s drag, 40 panels | 16.7 / 16.7 / ≤ 33 ms | 16.7 / 16.7 / 33.4 ms, no frame > 50 ms |
| Frame interval during a 4 s pan, both fixtures | 16.7 ms median, none > 50 ms | same |
| Writes during 4 s sustained drag or pan | 0 | 3 |
| Capture interval during sustained activity | n/a | 1015–1049 ms |
| Commit duration (Chromium) | 0.6–1 ms | 1.0–1.8 ms |
| Capture and serialization | < 1 ms (P3A: 2.7 k–18 k characters, < 0.2 ms) | unchanged code |
| Queue delay | ~0 (single writer) | ~0 |
| Gesture end → issued / committed / label Saved | 312 / 313 / 322 ms | 7.5 / 8.8 / 22.4 ms |
| Writing | 250 ms / 2 s, unchanged | unchanged; Writing suites pass |

**Fixtures:** the default board (3 panels) and a 40-panel stress board, zoomed out so all panels render.

**Cost.** At most about one extra small write per second during sustained activity, at ~1–2 ms each, with no measurable frame impact.

## N. Future storage compatibility

- IndexedDB remains the authoritative local store. Every Canvas save is still one coherent captured payload written by one transaction.
- Scheduling decides when a capture is taken. Acknowledgement (`onCommitted`, the sequence numbers) decides when the UI may say saved. Retry belongs to the queue. These three are separate, so a future remote destination can:
  - reuse the capture and schedule;
  - acknowledge on its own commit;
  - classify its own permanent and transient failures (the `BoardWriteRejected` pattern).
- **Canvas recovery stays deferred.** The residual window is a few milliseconds to ~150 ms of geometry. Geometry loss is low-consequence and visible. A copy would bring revision, conflict and deleted-board machinery (P3A section T).
- **Conditions to reconsider:** evidence of real users losing geometry; remote storage with long commit latency; or a product need for offline-first multi-device editing.

## O. Final regression results

| Check | Result | Source |
|---|---|---|
| TypeScript (`tsc -b`) | Clean | final P3B source |
| Vitest | 943/943 (90 files) | final P3B source |
| Script tests | 13/13 | final P3B source |
| New Canvas browser tests, Chromium | All 24 Canvas-durability tests and the P3B publication test passed inside the complete regression run; the six added late passed 6/6 when run alone first | final P3B source |
| Complete Chromium regression | 548 tests: 534 passed, 13 failed, 1 skipped (30.8 min, 2 workers). The 13 failures are exactly the known baseline set (section O, failure classification) | final P3B source |
| Firefox / WebKit focused | Final runs on the final test tree:

- **Canvas spec, Firefox and WebKit (one worker):** 43 passed, 5 skipped. The skips are L and J in both browsers, and Share in WebKit.
- **First full cross-browser run** (Writing specs plus the Canvas spec, two workers): 131 passed, 8 skipped, 5 failed, all in the WebKit Canvas spec. Firefox passed everything, and every Writing test passed in both browsers. The five failures:
  - **C** and **G** were load-related (1.8 GB free memory). Both pass when run alone: C 4/4 and 2/2, G 2/2.
  - **H (theme):** WebKit's ~2 s automated drag used up the injected failures part-way through the gesture, so the test now uses a panel command, as G does.
  - **E:** in WebKit, clicking a panel title leaves keyboard focus in the Writing note, so Ctrl+Z went to the note. The test now focuses the canvas before undoing. This is an existing WebKit behaviour: P3B changed no focus code. It was not compared on the baseline.
  - **K Share:** WebKit does not expose the upload body to request interception, so the test skips in WebKit. K Export covers the archive there.
- **C's label assertion was corrected.** WebKit's automated moves are ~200 ms apart, so a sample can fall after a capture has committed and before the next move, when "Saved" is true. The test now asserts the real property: whenever the label says Saved, storage holds the live position; otherwise it says Saving; and it says Saving at least once during the drag. Mutation M5 is still caught by B and C after this change. | final P3B source |
| Production build | Succeeds (`npm run build`). No test hook (`__boardFault`, `__boardHold`, `__boardPuts`, `__boardAttempts`) is in the bundle. `window.__spike` is still present (known, separate) | final P3B source |
| Production lifecycle | Against `vite preview` on port 5199:

- **Canvas and Writing durability specs:** 58 of 59 passed. The one failure was the K layout test: production offers only approved layouts, none is approved yet, so there is no Layouts control. That test now skips when the control is absent, and passed on rerun as skipped.
- **Not runnable in production:**
  - the P3B containment test and `composition-protection.spec.ts`, which need the dev-only `window.__presentation` handle for fault injection and inspection (both pass on the dev server in the full regression);
  - L and J are covered on the dev server only.
- **Lifecycle sample:** 18 of 18 gestures kept; commands lost at ≤ 25 ms and kept at ~200 ms. | final P3B build |
| Fault and mutation checks | 9 of 11 properties caught by a permanent test; 2 survived (M9, M11), without violating the principal safety invariants (below) | final P3B source, each mutation restored |

**Mutation checks** (`mutate-p3b.py`, one at a time, restored after each; no `.bak` left, `src` diff unchanged afterwards):

| # | Mutation | Detected by |
|---|---|---|
| M1 | Maximum wait 1000 → 1 000 000 ms | `canvasSaveSchedule.test.ts`; browser C |
| M2 | Gesture-end trigger removed | A: drag then reload |
| M3 | Duplicate capture after a covering capture (no settle, no dirty check) | A: one completed drag is one write |
| M4 | No prompt save on cancel (keyboard events ignored) | D: cancelled with Escape |
| M5 | Saved while uncaptured (tracker ignored in status) | B; C |
| M6 | An older acknowledgement settles all captures | F |
| M7 | No automatic retry | G |
| M8 | Permanent rejection retried like a transient failure | H: board deleted (attempt counter) |
| M9 | A retry flushes (captures) the live Canvas first | Survived; safety invariants hold (below) |
| M10 | A new trigger bypasses the safety gate (gate only for forced saves) | P3B: with board saving stopped |
| M11 | An obsolete deadline survives a board load (`cancel()` removed; also with the dirty check removed, M11b) | Survived; safety invariants hold (below) |

**M9 survived; its narrower conclusion.** (R1 qualification: it is not behaviourally equivalent.) The mutation adds a live-Canvas capture before each retry, but that capture goes through `saveNow`:
- **While the gate is closed** (the P3B publication test), `saveNow` refuses. The retry writes only the earlier authorized capture, so the outcome is identical: exactly two writes, the same payload.
- **While the gate is open**, the live state is safe and authorized. A capture of it is what the next deadline would write anyway. It supersedes the failed one in the same key, which is the intended supersession.

What is established: the mutation can neither persist unsafe state nor write an obsolete capture after a newer one. It can, however, change which valid live state is captured and when (a retry would take a newer live capture earlier than the next deadline would). That is a behavioural difference, not a safety violation. The property it threatens, "retry never captures unsafe live state", is held by the gate, which M10 shows is tested.

**M11 survived; its narrower conclusion.** (R1 qualification: it is not universally equivalent.) For a stale deadline to capture the wrong board, a capture would have to pair one board's records with another's id. That cannot happen:
- Every capture reads the editor's current records and `canvasBoardIdRef` in the same synchronous call.
- During a load, `restoringCanvasRef` is set, and `saveNow` refuses.
- After a load, the tracker is marked saved, so a stale deadline finds nothing new and settles.
- Even with that check removed (M11b), a stale deadline writes the new board's own current state to the new board. That is a redundant write: correct in content, but an extra write the unmutated code does not make.
- Every board switch also flushes first, and every `saveNow` path settles the scheduler.

The permanent test "A, then B, then straight back to A" asserts each board's stored panels, and passes with and without the mutation, because the outcome is the same.

**Failure classification:**

| Test | Failed assertion | Reproducible | Baseline | P3B effect | Kind | Blocks P3B |
|---|---|---|---|---|---|---|
| 11 × `music-discovery.spec.ts` (88, 153, 207, 229, 260, 290, 307, 396, 414, 494, 511) | Music panel expectations (search layout, Spotify sign-in return) | Yes | Same 11 failed at `6d2e2d6` | None: no Music discovery code changed | Existing obsolete or unrelated tests | No |
| `editor-mode-zoom.spec.ts:178` | focus view offered in the ⋯ menu | Yes | Failed at `6d2e2d6` | None | Existing unrelated | No |
| `toolbar-menu-columns.spec.ts:59` | narrow-menu column layout | Yes | Failed at `6d2e2d6` | None | Existing unrelated | No |

No other failure occurred in the final Chromium run. The cross-browser failures and how each was resolved are listed in section L.

## P. Decisions made without explicit guidance

| Decision | Why needed | Alternatives | Chosen | Consequence | Owner approval? |
|---|---|---|---|---|---|
| During a gesture, only the maximum wait applies | WebKit (and a hesitating person) produced a save at every pause in a drag | Trailing delay throughout; no intermediate saves at all | Max wait only | ≤ 1 write/s during a gesture; matches "intermediate geometry only through the maximum wait" | No (within the approved policy) |
| Escape re-check on keydown | tldraw's cancel emits no event; waiting for `key_up` delayed the reverted save by the key's hold time | Wait for `key_up`; patch tldraw | Capture-phase keydown re-check | Reverted state saved within milliseconds | No |
| Canvas status is `pending` until commit, not the 800 ms `saving` grace | P3A: the label must not say Saved while Canvas work is pending | Reuse Writing's anti-flicker | `pending` | A short "Saving…" after each gesture (≈ 20 ms in Chromium) | No |
| Suspended persistence shows Not saved | The label said Saved beside the containment notice | Keep Saved; new wording | `failed` (existing "Not saved" wording) | Consistent with the notice | No |
| A newer-version hold shows Saved when nothing is captured | Holds are never written by design | Pending forever | Saved | No perpetual "Saving…" on a held board | No |
| Retry is queue-level (also retries name and theme writes) | One queue, one failure callback | Per-key retry for Canvas only | Queue-level, one timer | Name/theme failures also retry ≤ 4 times | No |
| Attempts reset on a new capture or an explicit flush once retries have stopped | A later change or Retry save deserves its own retries | Never reset; reset on every capture | Reset only when no retry timer is pending | Bounded: at most 4 automatic attempts per failure episode, no amplification | No |
| A permanently rejected write is dropped from the queue | Keeping it pending would retry it on every flush | Keep pending, flag it | Drop, show the error, status failed | Deleted board never recreated, never retried | No |
| Flush captures only when something changed | The tracker is now synchronous, so an always-fresh snapshot is redundant | Always capture | Capture when dirty or forced | Fewer redundant writes; same durability | No |

## Q. Remaining release considerations

All of these are outside P3B and were not worked on.

**Persistence limitations (accepted):**
- the residual asynchronous window (section I);
- `pagehide` cannot complete a board write;
- no Canvas recovery copy.

**Existing unrelated failures (known baseline):**
- eleven `music-discovery.spec.ts` tests;
- `editor-mode-zoom.spec.ts:178`;
- `toolbar-menu-columns.spec.ts:59`.

**Intermittent tests:** see section O.

**Browser verification gaps:**
- real Safari;
- back-forward cache with pending work;
- tab discarding;
- whole-browser kill;
- OS shutdown.

**Production hygiene.** The production `window.__spike` handle remains (a separate release-hygiene issue, **not** addressed by P3B). No new production diagnostic hook was added (section O).

**Deployed Preview verification:** not performed. Nothing was deployed.

**Manual release checks:**

| Browser | Check | Expected |
|---|---|---|
| Real Safari | Drag a panel, close the tab within a second, reopen | Position kept, except when the tab closes before the save has committed (in Playwright WebKit, up to ~100 ms after release) |
| Any | Drag, then press Escape before releasing | Panel returns and stays returned after reload |
| Any | DevTools → Application → IndexedDB → delete the `boards` record in one tab while another tab is moved | The other tab says the board no longer exists and does not bring it back |

## R. Final determinations

1. **P3B implementation status:** Implemented, verified and committed.
2. **Canvas durability acceptance:** Accepted with documented bounded limitations: the owner-accepted residual window, which is about 150 ms for changes with no gesture, and for gestures is the transaction time plus, in WebKit, the page's own release processing.
3. **Writing durability preservation:** Preserved. Writing timing is unchanged, and every Writing durability, keyboard-focus and hidden-page test passes in Chromium, Firefox and WebKit, and in production.
4. **Coherent persistence safety:** preserved. One capture path, gate on every trigger, retries of captured payloads only.
5. **Performance status:** acceptable. No frame-time regression, at most ~1 small write per second during sustained activity.
6. **Cross-browser verification status:** Representative Chromium, Firefox and WebKit verification complete. WebKit is Playwright's build, not Safari, and the skipped cases are listed in section L.
7. **Local persistence development closure:** Ready to close. No further local persistence architecture work is needed.
8. **Overall production-release readiness:** not determined by P3B. The release items in section Q remain, and local persistence acceptance is not deployment approval.

## Answers to the required architecture questions

1. **Canvas trailing debounce:** 150 ms after the latest change (`CANVAS_SAVE_DEBOUNCE_MS`), for changes made outside a gesture.
2. **Maximum scheduling wait:** 1 s (`CANVAS_SAVE_MAX_WAIT_MS`) from the first uncaptured change.
3. **When a maximum-wait interval begins:** at the first change after the last capture, reported synchronously from the store side effect.
4. **When a new interval begins after a capture:** at the next change. Every capture settles the scheduler.
5. **Animation-frame listener:** no longer on the save path. It only counts updates, and scheduling starts at the synchronous dirty boundary.
6. **A completed relevant gesture:** the select tool leaving `translating`, `resizing`, `rotating` or `dragging_handle`, observed on the next emitted editor event or after a keydown, provided the board changed.
7. **Final gesture state before capture:** the save runs in a `setTimeout(0)` after the event, once tldraw's synchronous gesture end and the app's microtask maintenance (provenance, fits, protection) have run.
8. **Cancellation:** tldraw reverts via `bailToMark`. The keydown re-check sees the gesture over and saves the reverted state at once, queued after any intermediate capture.
9. **Can an intermediate gesture capture remain authoritative?** No. The reverted capture is later in the same ordered key, and tests D (including with the intermediate write held in flight) assert the stored result.
10. **Duplicate triggers:** each capture settles the scheduler and clears the dirty flag. Later triggers with nothing new return without capturing.
11. **Obsolete timers and another board:** board loads cancel the scheduler. Loads are fenced, the tracker is clean after a load, switches flush first, and a capture always pairs the live records with the current board id (M11 analysis).
12. **Authoritative coherent capture:** `captureBoardSave(editor)`, unchanged.
13. **Uncaptured, captured, committed:**
    - uncaptured = tracker dirty;
    - captured = sequence number issued, job queued;
    - committed = that sequence acknowledged by `onCommitted`.
14. **When Saving shows:** from the change itself (tracker dirty) until the latest capture commits; also while any queued write runs.
15. **When Saved shows:** when nothing is uncaptured, the latest capture has committed, no Writing work is pending, and nothing has failed.
16. **Can an older acknowledgement conceal newer work?** No. `committedSeq` advances only to the acknowledged capture's own number (test F, mutation M6).
17. **Combined status:** the worst of every source (each note, queue, Canvas), by precedence failed > pending > saving > saved.
18. **Suspended and held states:** suspended shows Not saved (failed); held with nothing captured shows Saved; held with a capture in flight shows pending until it settles.
19. **Automatic retry policy:** after a failed board write, the queue is re-run after 0.5, 1, 2 and 4 s, then it waits for Retry save, a flush or a new capture. Permanent rejections are never retried.
20. **Obsolete failed captures:** a newer capture for the same board replaces the pending job, so a retry writes the newest.
21. **Uncontrolled retry loops?** No. There is one timer, at most four automatic attempts per failure episode, and a reset only after success, an explicit flush or a new capture once retries have stopped.
22. **Permanent failures:** `BoardWriteRejected` (board missing, or newer version), thrown at the transaction's read.
23. **Can a stale save or retry recreate a deleted board?** No. The read finds no board, and the write is rejected and dropped (test H, M8).
24. **Name and theme:** the transaction re-reads the record and keeps its current name and theme (tests H rename and theme).
25. **Earlier valid capture after suspension:** yes, it is retried. It was captured while the gate was open (P3B publication test).
26. **Can retry capture unsafe live state?** No. Retry runs queued payloads, and any live capture goes through the gate (M9 analysis, M10 detected).
27. **New triggers behind the gate?** Yes, all of them go through `saveNow` (M10).
28. **Gesture-end capture and commit:** issued 7.5 ms median (10.5 max), committed 8.8 ms median (13.7 max) after release, in Chromium.
29. **Non-gesture durability window:** about 150 ms plus transaction time. Observed: lost when the page ends at ≤ 118 ms (dev server) or ≤ 25 ms (production), kept after.
30. **Sustained dragging, resizing, panning:** about one capture per second while it lasts (1015–1049 ms intervals), and the end of a gesture at once. The queue stays bounded: one key, coalesced.
31. **WebKit versus Chromium:** WebKit transactions take ~31 ms, against ~1–2 ms, and its automated input is slower. Same product behaviour. In WebKit the page takes 13–238 ms before its first task after a release, so the gesture-end write is issued 24–99 ms after release (Chromium: 10–14 ms). Final matrix: 13 of 16 kept, with losses only when the page ended within ~30 ms of release (inside that measured window).
32. **Verified in Firefox:** The whole Canvas spec except L and J (Chromium-only): gestures, cancellation, the label, retry, deleted-board rejection, rename and theme, switching, export, share, duplicate, layout and undo/redo, all passing. The Writing specs also passed. Final lifecycle matrix: 16 of 16 kept.
33. **Hidden-page persistence:** preserved. Committed while genuinely hidden, with no `pagehide` (test J).
34. **Effect on automatic Music geometry:** it is saved by the same deadlines. Its semantics are unchanged, and its suites pass.
35. **Is the coherent pair recoverable from ordinary storage?** Yes. Each write is one record with document, camera and presentation recovery. Reopen tests confirm it.
36. **Manual-sizing provenance:** preserved, captured with the rectangle (tests A resize, E).
37. **Music composition protection:** preserved (`composition-protection.spec.ts` passes).
38. **Writing recovery:** preserved. Writing code is unchanged except for the shared delay helper, with identical timing, and the Writing suites pass.
39. **Does Try again protect current work?** Yes. It flushes Writing and Canvas, and reloads only once saved.
40. **Performance cost:** about one extra write per second during sustained activity, at ~1–2 ms each. No frame-time change.
41. **Residual Canvas loss:**
    - a gesture whose page ends before its transaction commits (about 10–15 ms in Chromium; in WebKit the release processing, task scheduling and ~31 ms transaction, observed up to ~100 ms or more);
    - a non-gesture change within ~150 ms plus transaction time;
    - anything uncommitted at a crash or kill.
42. **Why that risk is accepted:** the owner accepted it. The window is small, the loss is visible and low-consequence, and closing it would need a Canvas recovery system.
43. **Canvas recovery copies introduced?** No.
44. **Database or archive migration?** No. Versions remain 3, 3, 1 and v2.
45. **Later remote storage:** reuse the capture, schedule and sequence acknowledgement; add a destination with its own commit acknowledgement and failure classification.
46. **Another local persistence assessment necessary?** No.
47. **Ready to close local persistence development?** Yes. The bounded limitations are documented in sections I, L and Q.
48. **Unrelated release issues remaining:** see section Q: the known failing tests, the `window.__spike` handle, Safari and other browser lifecycle gaps, and deployed Preview verification.
