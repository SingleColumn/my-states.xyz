# Persistence P3A: Canvas durability assessment

## A. Executive summary

**The problem.** A Canvas change is lost if the page ends within about 300 ms of it. Two root causes are confirmed:
- **The scheduling.** A 300 ms trailing debounce that every further change restarts, with **no maximum wait**. A 6-second continuous drag or pan wrote nothing until it stopped.
- **The lifecycle flush cannot complete.** The asynchronous flush on `pagehide` does not commit in Chromium, Firefox or WebKit. The board write reads before it writes, and that read does not survive the page ending; WebKit, which commits Writing's simpler write at `pagehide`, did not commit this one.

**A defect beside it.** The save label says **"Saved in this browser" while a Canvas change waits**: in all 63 lifecycle runs right after a drag, and throughout sustained activity. The board status follows only the save queue. Nothing marks the 300 ms wait, or the wait for an animation frame before it, as pending.

**Prior findings reproduced**, with genuine drags (`docs/diagnostics/persistence-p3a/results/canvas-lifecycle.jsonl`, source `6d2e2d6`, Chromium):

| Ending | Change ended within | Lost | Kept |
|---|---|---|---|
| Reload | ≤ 285 ms | 12 of 12 | 0 |
| Navigation away | ≤ 285 ms | 12 of 12 | 0 |
| Reload or navigation | ≥ 369 ms | 0 | 18 of 18 |
| Tab close | ≤ 132 ms | 5 of 9 | 4 of 9 |
| Tab close | about 265 ms | 3 of 3 | 0 |
| Tab close | ≥ 369 ms | 0 | 9 of 9 |

Firefox and WebKit show the same window (section O).

**Normal timeline:** change → listener on the next animation frame → 300 ms debounce → capture (well under 1 ms) → queue → IndexedDB transaction (0.3 ms in Chromium, about 31 ms in WebKit) → committed.

**What is already safe:**
- application-controlled transitions (board switch, share, export, Try again);
- a hidden tab: committed while hidden in 5 of 5 runs;
- stale writes to a deleted board (refused, never recreated);
- independent rename and theme changes (kept beside geometry);
- unsafe-state containment (`saveNow` refuses once persistence is suspended).

**Recommendation for P3B: scheduling, not recovery.** A temporary prototype was measured and then removed. It combined:
- a save as soon as a pointer gesture ends;
- a 150 ms trailing debounce;
- a 1-second maximum wait.

| Prototype result | |
|---|---|
| Chromium, gesture changes | 36 of 36 kept, at every ending down to 0 ms (formerly lost up to about 285 ms) |
| Firefox | all kept |
| WebKit | all kept except a tab close within about 30 ms of a gesture (its transaction time) |
| Changes with no pointer gesture | window about 150 ms, formerly about 300 ms |
| Sustained activity | a write about every 1.2 s, formerly none until it stopped |

Add truthful Canvas save status and automatic retry for Canvas writes. A synchronous Canvas recovery copy is technically cheap (captures of 2.7 k–18 k characters, under 0.2 ms), but would bring Writing-scale revision, conflict and deleted-board machinery for a residual window of about 150 ms of geometry. It is not recommended now, and is left as an owner decision (section T).

**Important differences from Writing:**
- a gesture has a natural completion point;
- a lost move is low-consequence and visible;
- a capture is tiny;
- the board record has other writers (name, theme) and a read-modify-write update;
- recovering a board would need structured conflict handling, not plain text.

**Is there enough evidence to specify P3B?** Yes, for the recommended scheduling, status and retry work.

## B. Repository and Writing closure

| Item | Value |
|---|---|
| Start | `4a7b366` (P2F) |
| Final Writing checkpoint | **`6d2e2d6`**, "fix(persistence): preserve recovery snapshots and protect recovery retry". Report: `docs/persistence-p2f-final-corrections-report.md`. |
| Branch / worktree | `feature/canvas-layout-presets` / `C:\local-dev\my-states-canvas-layout-presets` |
| Versions | tldraw 3.15.6; Milkdown 7.22.1; React 18.3; idb 8.0.3; Playwright 1.63 (Chromium 153.0.8010.12, Firefox 155.0, WebKit 26.6) |
| Formats | IndexedDB version 3; archive format 3; Canvas local presentation recovery version 1; Writing recovery records version 2, with version 1 still read |
| Production source after P3A | identical to `6d2e2d6`. The one temporary prototype (`src/App.tsx`) was restored, and `git status` shows no source change. |

## C. Current Canvas architecture

```
User gesture / command / automatic maintenance
  → tldraw store transaction (records: shapes, page, document, assets, camera;
    instance_page_state.meta for presentation facts)
  → [sync] createUnsavedCanvasTracker side effects: unsaved = true          (canvasPersistence.ts)
  → [next animation frame] editor.store.listen → diffChangesBoard / diffChangesPresentation
  → persist() = debounce(saveNow, 300)  — restarted by every change, no maximum  (App.tsx handleMount)
     (hidden tab: registerHiddenCanvasPersistence saves on operation complete, no frame needed)
  → saveNow(): refuses while loading, or if !canSaveCanvas() (unsafe, persistence suspended)
     → captureBoardSave(editor) [sync]: getSnapshot(store).document + camera
       + captureLocalPresentationRecovery(restoration facts, restorable panels,
         hand-sized and composed classifications)
     → boards.updateDocument(boardId, …) — refused if boardId is no longer the active board
     → unsavedCanvas.markSaved()   ← "saved" here means captured and queued
  → SaveQueue.enqueue('document:<boardId>', job) — the pending job for the key is replaced (coalesced)
  → saveBoardDocument [async, one readwrite transaction]: get current → refuse if missing or a newer
    schema → put {id, name, createdAt, themeId, local (+presentationRecovery), document, camera, updatedAt}
  → tx.done → onCommitted (legacy cleanup) → activeBoardRef = saved; error cleared
```

**Ownership:**
- the tldraw store is the authoritative live state;
- `App.tsx` owns scheduling and capture;
- `boardState.ts` owns the queue and status;
- `storage.ts` owns the transaction.

**Queue behaviour.** One queue is shared by the board's document, name and theme writes, and Writing has its own. On failure the job stays pending, the label shows "Not saved", and a "Retry save" toast appears. There is **no automatic retry** for Canvas, unlike Writing's four.

## D. Coherent persistence payload

`captureBoardSave` is the single authoritative capture. In one synchronous call it takes:
- the tldraw **document snapshot** (every document-scoped record);
- the **camera**;
- the **local presentation recovery**, version 1, which carries:
  - the restoration facts: full screen, focus and search collapse, with their remembered ordinary rectangles;
  - the restorable panels;
  - **manual-sizing provenance** and **Music composition protection**, classified from the live records. They are serialized as plain facts (`PanelProvenance`), never as WeakMap or WeakSet identities.

Nothing is read twice, and the queue keeps the closure intact.

**Stored outside the payload:**
- the **name** and **theme**, kept by the transaction's read-modify-write;
- **notes**, in their own store; panels hold only note ids;
- **images**, as `assets` records keyed by board and panel. The document holds only the image *source*: none, local images, a bundled collection id, or a curated collection slug. No image data was found: no data URLs in any fixture.

Any future recovery must reuse `captureBoardSave` (or the pre-change capture), never a second derivation.

## E. Scheduling and save status

| Question | Finding |
|---|---|
| Debounce | **300 ms trailing**, restarted by every board-record or presentation-fact change, delivered one animation frame late |
| Maximum wait | **none**. A 6 s continuous drag or pan wrote **0** times until it stopped (`canvas-continuous.jsonl`). |
| What schedules it | document records, the camera, presentation facts. Selection and hover do not. |
| Bypasses | the flush on hide and on `pagehide`, board operations, the pre-change capture-first save, migration |
| Captured versus committed | `unsavedCanvas` is cleared when a capture is **queued**. Commit is signalled separately (`onCommitted`), and the queue keeps failed jobs for retry. The tracker is right for its job (avoiding redundant captures, the capture-first check) but is not a durability indicator. |
| Status | the board status is the combined store. Its Canvas side is only the queue's busy or failed state. **"Saved" shows during the debounce and during sustained activity**, so the label is untruthful for Canvas. With Writing dirty, Writing's pending state wins (P2). When Canvas persistence is suspended, the containment notice says so, and the label does not. |
| Retry | none automatic; "Retry save" or the next flush |

## F. Experimental methodology

**Setup:**
- Development server at `6d2e2d6`.
- Isolated profiles: P1's persistent-profile harness in Chromium; a fresh browser context per run in Firefox and WebKit; a directly started Chromium over the raw DevTools protocol for genuine hidden tabs.
- **Genuine drags**: mouse pressed on the Images title, moved in 10 steps, released.
- Panel commands are used only for controlled comparisons and are labelled as such.
- The committed board record is read by a **separate same-origin page that never runs the app**. After a tab close, nothing new opens on the origin for 2 s (the P1 method).
- Elapsed time is measured in the page from `pointerup`.

**Repetitions:**
- 3 per cell in Chromium (63 baseline, 36 prototype, 18 command);
- 2 per cell in Firefox and WebKit (16 per browser, per variant).

**Fixtures** were synthetic boards. Diagnostics and results are in `docs/diagnostics/persistence-p3a/`.

**Limits:**
- one machine, under memory pressure (about 1.3 GB free of 16 GB);
- Chromium's `performance.now()` granularity of 0.1 ms; Firefox and WebKit report in whole milliseconds.

## G. Reproduction results

**Moves, all endings:** section A. The loss boundary sits between about 285 ms and 369 ms, consistent with P1's 300 ms.

**Navigation** behaves like reload. **Tab close** is intermittent below about 250 ms (4 of 9 kept at ≤ 132 ms), presumably because the closing page's write sometimes completes. That is consistent with P1's 4 of 9.

**Continuous interactions** (Chromium baseline):

| Activity, 6 s | Writes during | First write after it ends |
|---|---|---|
| Drag held in motion | 0 | 256 ms |
| Wheel pan | 0 | 273 ms |

**Temporary presentation, layout, undo and redo** use the same path. Presentation commands publish one store transaction, which schedules the debounce like any change, so their loss window is the same, as code inspection and the API comparison show. The full Chromium suite exercises their coherence after a save. **Camera-only** changes schedule the debounce too (the pan above).

## H. Canvas-specific coherence

- **The pair is coherent by construction.** The document and the presentation recovery come from one synchronous capture, in one queued closure and one transaction. A later capture replaces the whole pair.
- **Recovery would need the same unit.** A recovered geometry without its restoration facts could turn a temporary full-screen or focus rectangle into an ordinary one. Any recovery must store the whole `captureBoardSave` result.
- **Native gestures.** tldraw updates shape records on every pointer move, so a capture during a drag is a **coherent but intermediate** state: real records, not the completed action. Today such a capture happens only on hide. A maximum wait would make it routine during long drags.
  - **Recommended policy:** persist the *last completed action* promptly (save on gesture end), and allow an intermediate capture only from the maximum wait. It is coherent, and the gesture's completion overwrites it within the same session.
  - A cancelled gesture (Escape) reverts the records, and the next save records the reversion.
- **Undo and redo** are ordinary store changes. The latest history outcome is saved like any other; nothing prefers a larger or newer-looking state. History itself is not persisted (unchanged).
- **Manual sizing and composition protection** travel as plain facts and are re-associated on load by exact rectangle match (`reassociateHandSizes`). Stage 1 and 2 tests verify reopened Music geometry after an ordinary save. A recovery copy of the same capture would carry the same facts.
- **Assets.** The document never names an individual asset. Local images are stored before the panel switches to "local images" (`saveBoardAssets`), so a document cannot reference a specific missing asset.

## I. Unsafe-state containment

**Contract, from the source:**
- `saveNow` returns without capturing when `canSaveCanvas()` is false, that is, when the canvas is unsafe with persistence suspended, or held for a newer version.
- Before a grouped presentation change, `captureUnsavedBoard` takes the last valid capture. If the change then fails and persistence must stop, that earlier capture is queued, and nothing after it is.
- The lifecycle flush (`boards.flush` → canvas flush → `saveNow`) passes through the same gate, so **a pagehide or hide capture of an unverified canvas is impossible today.**

**Evidence:** `presentation-publication.spec.ts`, "when the rollback cannot be confirmed, board saving stops but earlier work is kept". It passed in the full Chromium run at `6d2e2d6`:
- the earlier valid change committed;
- nothing was written afterwards;
- Writing still saved;
- the reload brought back the last good board.

No new failure-injection prototype was needed for the recommended approach, which changes only *when* `saveNow` is called, never its gate.

**Invariant for P3B:** only `saveNow`, or the pre-change capture, may produce a persisted or recoverable Canvas state. Any new trigger (gesture end, maximum wait) must call `saveNow` rather than capture by itself. If a recovery copy were ever added, it would have to be written from the same capture, behind the same gate. A capture made while persistence is suspended would bypass containment, which is a material constraint.

## J. Lifecycle and concurrency

Two tabs of one profile; committed records read by a third page (`canvas-concurrency.jsonl`).

| Scenario | Result |
|---|---|
| Board deleted in tab A; tab B moves a panel; its debounce and write run | the deleted board is **not recreated**. Tab B shows "This board no longer exists. Your changes have not been saved." |
| Rename in A while B's geometry save is pending | both kept: the new name **and** B's position (the read-modify-write keeps name and theme) |
| A moves a panel and focuses it; then B moves another | last writer wins for the **whole record**: B's save removes A's move and focus. The result is B's own coherent pair. This is the approved policy for live tabs. |
| Move and focus, then switch board at once | the outgoing board kept both; nothing reached the other board (`updateDocument` refuses a non-active board id) |
| Tab hidden at once after a change (genuine, raw-protocol Chromium) | committed **while hidden**, 5 of 5 |

**Revisions.**
- Canvas has **no revision identity**: `updatedAt` is a timestamp, and also changes on rename and theme.
- A Canvas recovery copy would need a **document revision**, identifying the coherent document-and-presentation pair, set by `saveBoardDocument` only. Name and theme writes would not change it, so a rename would not invalidate compatible geometry.
- **Intermediate saves.** The Canvas queue coalesces by `document:<boardId>` like Writing's, and the flush on hide sends the newest capture. In Writing, those two properties prevent an older write landing after a newer one, and there is no reason to expect otherwise for Canvas. However:
  - other jobs share the queue (name, theme);
  - there is no automatic retry;
  - a write in flight reads before it writes.

  `Note.recoveredFrom` **cannot be reused unchanged** (P2F final corrections, section 3). It is also unnecessary for the recommended approach, which adds no recovery copy.

## K. Snapshot size and quota

Whole stored board record (`canvas-sizes.jsonl`; identical in all three browsers):

| Fixture | Records | Panels | Document (chars) | Presentation recovery | Camera | Whole record (chars = bytes, ASCII) |
|---|---|---|---|---|---|---|
| A default board | 5 | 3 | 2,330 | 24 | 139 | 2,670 |
| B Classic 16:9 layout | 5 | 3 | 2,328 | 123 | 126 | 2,754 |
| C richer (video, picture collection) | 7 | 5 | 3,125 | 24 | 139 | 3,465 |
| D 16 panels | 18 | 16 | 7,760 | 24 | 139 | 8,100 |
| F focus, hidden, hand-sized Music | 7 | 5 | 3,095 | 123 | 139 | 3,534 |
| G 40 panels (stress) | 42 | 40 | 17,970 | 24 | 139 | 18,310 |

**Costs (Chromium medians):**
- snapshot, serialization, parse and `localStorage` write: each ≤ 0.1 ms, p95 ≤ 0.2 ms;
- IndexedDB transaction: 0.2–0.8 ms in Chromium, under 1 ms in Firefox, **about 31 ms in WebKit**;
- reopening to an editable board: 0.9–1.0 s in Chromium, 2.0–2.9 s in Firefox and WebKit.

**Fixture E** (local imported images) was not built. The document holds only `{ type: 'session-assets' }`, so its size is that of C.

There are no sketchpad or code panels in this app, so G uses many panels as the stress case.

**Quota.**
- Measured capacity: **5,242,804 characters** per origin in Chromium, Firefox and WebKit, counted in characters, not bytes (non-ASCII text held the same number).
- A Canvas copy is 0.05 %–0.35 % of that.
- Combined scenarios, by arithmetic from these sizes:
  - an ordinary or 200,000-character note copy plus any board fits easily;
  - P1's 3.6 M picture note plus a board fits (about 3.62 M);
  - unresolved Writing near the limit would leave a board copy refused, never the reverse;
  - several tabs each add about 3–18 k.
- A Canvas recovery budget would therefore be about policy, not necessity: priority to Writing, no eviction, and refusal when full. Writing would only ever be squeezed by Writing.

## L. Candidate solutions

| Criterion | A: scheduling | B: full recovery copy | C: selective | D: staging | E: other storage |
|---|---|---|---|---|---|
| Addresses demonstrated loss | yes (measured) | yes | yes | barely | no |
| Reload / navigation | gesture changes: kept at 0 ms; other changes: ≈150 ms window | kept (by analogy with Writing) | same as B | as A | as A |
| Tab close | Chromium and Firefox kept; WebKit ≈30 ms window | kept | same | as A | as A |
| Continuous interaction | bounded at 1 s | needs A as well | needs A | needs A | – |
| Crash loss window | ≈150 ms (gesture: ≈ transaction time) | same (no event on crash) | same | same | same |
| Coherence | unchanged path | must store the whole capture | high risk: a second representation | unchanged | – |
| Unsafe containment | unchanged gate | must share the gate | must share it | – | – |
| Camera | saved with the document | whole camera in the copy | – | – | – |
| Assets | none | none (references only) | – | – | – |
| Main-thread cost | <0.2 ms per save | + <0.2 ms per lifecycle event | – | – | – |
| Write frequency | ≤ ~1/s while active | same plus copies | – | more writes | – |
| Storage | none | ≤ 18 k characters per board per tab | smaller | a second IndexedDB record | new store |
| Competes with Writing recovery | no | slightly (by policy) | slightly | no | depends |
| Concurrent-tab safety | unchanged last-writer-wins | needs a document revision and conditional apply | same + replay ordering | unchanged | – |
| Conflict retrieval | none needed | structured; no text form; separate-board or export options | harder | – | – |
| Future remote compatibility | neutral | needs a remote revision | poor | – | – |
| Implementation | small (one module, tests) | large (Writing-scale) | very large | medium, little gain | not justified |
| Formats | none | an optional board field + a local copy format | – | a store | – |

**Rejected:**
- **C** creates a second presentation and replay engine.
- **D** adds no protection beyond earlier saving: the loss is at page end, and staging is just as asynchronous.
- **E** gives no lifecycle guarantee of its own and is unnecessary at these sizes.
- **B** is feasible but disproportionate to a residual window of about 150 ms. It is left as an owner decision.

## M. Diagnostic prototype results

**Prototype A**, temporary, in `src/App.tsx`, and restored. It replaced `debounce(saveNow, 300)` with a 150 ms trailing debounce bounded by a 1 s maximum, and called `saveNow` on `pointerup` (after the current task) when the tracker showed unsaved changes. It used the same `saveNow` gate and capture.

| Measurement | Baseline | Prototype A |
|---|---|---|
| Chromium gesture, reload / navigation / close at 0–270 ms | lost (reload and navigation); intermittent (close) | **36 of 36 kept** |
| Chromium command change (no gesture), reload | lost ≤ 285 ms | lost ≤ 122 ms, kept ≥ 166 ms |
| Firefox gesture, reload and close at 0–500 ms | lost ≤ 258 ms | **16 of 16 kept** |
| WebKit gesture | lost ≤ 260 ms | kept except close at ≤ 31 ms (2 runs; its ≈31 ms transaction) |
| 6 s drag: writes during / first write after | 0 / 256 ms | 5 / 21 ms |
| 6 s pan: writes during / first write after | 0 / 273 ms | 5 / 123 ms |
| Label during activity | "Saved" (wrong) | "Saved" (still wrong: status not prototyped) |

**Not verified by the prototype:**
- frame timing during long drags (each capture is under 0.2 ms, so the cost is negligible by measurement);
- Music automatic geometry under the new timing (it schedules through the same path);
- intermediate-capture semantics beyond the coherence argument.

No synchronous-recovery prototype was built. Its mechanics are already proven by Writing, and its sizes are measured here; its open questions are product questions (section T).

## N. Conflict and user-facing recovery

Relevant only if B is ever chosen:
- **Safe automatic recovery:** when the committed document revision equals the copy's base, or one of its own pending revisions; when the board exists; and when the capture was made behind the `saveNow` gate.
- **A competing committed document:** keep the board, keep the copy, and tell the person: "Recent changes to this board's layout could not be applied safely." Options:
  - export through the existing archive. It needs notes and assets from storage, so it is a "save as" of the recovered layout;
  - "open as a separate board" (a duplication with remapped ids; current note contents are used, never older ones);
  - explicit replacement (whole pair only).
- **Deleted board:** never recreate. Low value: a layout of panels whose notes and images are deleted. Recommendation: discard silently and do not offer retrieval. This needs owner confirmation if B is chosen.
- **Writing is never restored through Canvas.** A board copy carries note ids only.

**Feedback for the recommended A:**
- "Saving…" while a Canvas change waits, or is queued or in flight;
- "Saved in this browser" only when both the Canvas and Writing are committed;
- "Not saved" with "Retry save" on failure.

No new indicator is needed.

## O. Cross-browser results

Gesture lifecycle, 2 runs per cell (`canvas-lifecycle-xbrowser.jsonl`):

| Browser | Lost | Kept |
|---|---|---|
| Firefox | reload ≤ 258 ms; close ≤ 115 ms (one close at 263 ms kept) | everything at ≥ 500 ms |
| WebKit | reload and close ≤ 255 ms | everything at ≥ 505 ms |

- **WebKit does not commit the Canvas `pagehide` write** (P2F found it commits Writing's). The Canvas update reads before it writes, and the read's continuation does not run once the page is going.
- **Hidden page:** a genuine hidden tab commits (Chromium raw protocol, 5 of 5). Firefox and WebKit offer no genuine hiding under automation.
- **Unverified:** Safari itself; back-forward cache restoration with pending Canvas work; browser-managed discarding; whole-browser termination; power loss.
- **Manual check for P3B:** in desktop Safari or Chrome, drag a panel and reload within half a second, then reopen. The panel must be where it was dropped.

## P. Performance

Section K gives the sizes and costs. For the recommended targets, the rationale is the measured cost and the consequence of losing a move:

| Target | Value |
|---|---|
| Gesture-end save issued | ≤ 1 task after `pointerup` |
| Trailing debounce for other changes | 150 ms |
| Maximum unsaved interval during sustained activity | 1 s |
| Capture plus serialization at 40 panels | ≤ 2 ms (measured ≤ 0.2 ms) |
| Writes during sustained activity | ≤ ~1 per second |
| Typing latency in Writing | unchanged (Canvas saves do not run per keystroke) |
| Startup | unchanged (no recovery) |
| Storage | no new use |

## Q. Future storage compatibility

The recommendation changes only *when* the existing coherent capture is handed to the authoritative store, so it carries over to any destination. Remote stores would add latency, which makes saving at gesture end more valuable, plus the existing retry.

A future recovery copy, if wanted, would be relative to a remote revision (an ETag or Drive revision), keyed the way Writing's copies are. It must not depend on browser-local identities. The provenance facts are already plain data.

## R. Recommended P3B implementation

**Selected:** bounded Canvas scheduling, plus save at gesture end, plus truthful Canvas status, plus bounded automatic retry. **No recovery copy.**

**Modules:**
- **`App.tsx`:** the scheduler. Reuse Writing's `captureDelay` from `noteSaveSchedule.ts`, parameterised to 150 ms and 1,000 ms, or a small Canvas-specific twin. Add a `pointerup` gesture-end trigger that calls `saveNow` when the tracker is unsaved. Feed status: pending when the tracker is unsaved.
- **`boardState.ts`:** a Canvas status source with pending, saving, saved and failed states. Bounded automatic retry of the board queue, reusing `retryDelay` and `classifyNoteWriteFailure`. A missing board is permanent.
- **`saveStatus.ts`:** unchanged; the combination order already exists.

**Acknowledgement.** Keep the tracker as "captured". Derive "saved" from the queue having committed the capture that cleared it, as `onCommitted` already reports.

**Unchanged:**
- the `saveNow` gate (invariant in section I);
- `captureBoardSave`;
- the queue;
- the transaction;
- the formats: no database, archive or dependency change.

**Expected guarantees:**
- a completed gesture is durable within about one transaction (under 1 ms in Chromium, about 31 ms in WebKit);
- other changes within about 150 ms;
- sustained activity within 1 s;
- ordinary endings beyond those windows are kept;
- crashes lose at most those windows.

**Remaining limitations:**
- the residual windows above;
- last-writer-wins between live tabs;
- the conditions listed in section O.

## S. Implementation sequence and acceptance tests

1. **Scheduling.** Gesture-end save, 150 ms and 1 s timing, through `saveNow`.
   - Tests: the genuine-drag lifecycle matrix (reload, navigation, close at 0 / 100 / 250 ms), in Chromium on development and production; sustained drag and pan (bounded interval); command changes (about 150 ms); cancelled gesture; the unsafe-state test (unchanged gate); Music, presentation and layout regression via the full suite.
2. **Truthful status.** Canvas pending, saving, saved and failed in the combined label.
   - Tests: the label right after a drag; during sustained activity; after commit; with a failing write; aggregated with Writing; suspended persistence.
3. **Bounded retry.** Canvas queue retry and permanent rejection for a deleted board.
   - Tests: a transient failure retried; exhaustion followed by Retry save; a stale tab after deletion is not retried endlessly and not recreated.
4. **Verification.** The full Chromium suite, the Firefox and WebKit lifecycle subset, and production.

## T. Decisions requiring owner approval

| Decision | Alternatives | Evidence | Recommendation | User-facing consequence | Before P3B? |
|---|---|---|---|---|---|
| Acceptable residual Canvas loss | about 150 ms for non-gesture changes (A); about 0 for gestures | sections G and M | accept | a move made and a tab closed within about a sixth of a second may be lost | **yes** |
| Synchronous Canvas recovery (B) | add now; later; never | captures tiny and cheap; semantics heavy (revision, structured conflicts) | not now; revisit if remote storage adds latency | none now | **yes** |
| Deleted-board recovery (only with B) | retrievable; silently discarded | low value: notes and images are gone | discard | none | only with B |

Already decided and not reopened: independent Writing and Canvas persistence; the coherent pair; last-writer-wins; Writing priority; no eviction.

## U. Final repository status

- Writing checkpoint `6d2e2d6` retained. Production source is identical to it, and the prototype was reverted (verified with `git status`; no source changes).
- No dependency, database, archive or catalogue change. Composition-preserving sharing is untouched. The original worktree is unaffected. Nothing was deployed.
- **Committed:** this report.
- **Retained, uncommitted:** the diagnostics in `docs/diagnostics/persistence-p3a/` (scripts and `results/*.jsonl`).

## Answers to the required architecture questions

1. **The authoritative live state** is the tldraw store: document records and camera, plus the presentation facts in `instance_page_state.meta`.
2. **What triggers persistence?** A board-record or presentation-fact change, through the listener and a 300 ms debounce; or a flush on hide, `pagehide`, board operations or the pre-change capture.
3. **What determines the capture moment?** When `saveNow` runs, which captures everything synchronously.
4. **The current debounce** is 300 ms trailing.
5. **Can continuous interaction postpone persistence indefinitely?** Yes: 0 writes during a 6 s drag or pan.
6. **Captured versus committed?** A capture is queued (the tracker is cleared); commit comes when `saveBoardDocument`'s transaction completes (`onCommitted`).
7. **Does the tracker identify durable completion?** No, by design: it tracks capture.
8. **Does the Saved indicator represent Canvas durability?** No. It shows "Saved" during the debounce and during activity.
9. **How are failures handled?** The job stays pending, the label shows "Not saved" with a Retry save toast; there is no automatic retry.
10. **Does the queue keep only the latest pending capture?** Yes, one per `document:<boardId>`; one in flight at a time.
11. **Is the previously measured loss window reproduced?** Yes: lost at ≤ 285 ms, kept at ≥ 369 ms.
12. **How does navigation differ from reload?** It doesn't; the same window.
13. **How does tab close differ?** It is intermittent below about 250 ms (4 of 9 kept at ≤ 132 ms).
14. **How do Firefox and WebKit differ?** Same window; WebKit does not commit the Canvas `pagehide` write; WebKit's transaction takes about 31 ms.
15. **What is the capture boundary?** `captureBoardSave`: document, camera and presentation recovery in one synchronous call.
16. **Can presentation information be lost independently of geometry?** No. They are saved as one pair.
17. **Is manual-sizing provenance preserved?** Yes, as plain facts in the presentation recovery.
18. **Is Music composition protection preserved?** Yes, the same way.
19. **How are active gestures handled?** The records change on every move. Today they are saved after the gesture ends plus 300 ms, or on hide.
20. **Should intermediate gesture geometry be recoverable?** Only through the maximum wait. Prefer the completed action, saved at gesture end.
21. **How should camera changes participate?** Saved with the document, as now. A camera-only change schedules the save. The camera is not recovered separately.
22. **Are independent metadata updates preserved?** Yes. The read-modify-write keeps the name and theme (rename versus geometry, verified).
23. **Can a stale save recreate a deleted board?** No (verified).
24. **Can an older originating write invalidate recovered state?** There is no Canvas recovery. The queue's coalescing and flush-on-hide match Writing's protections.
25. **Does Canvas need its own revision?** Only if B is chosen: a document revision covering the coherent pair.
26. **Which Writing lineage mechanisms are reusable?** The scheduling helpers (`captureDelay`, `retryDelay`, failure classification), and for B the immutable-copy and conditional-apply patterns. `recoveredFrom` cannot be reused unchanged.
27. **How large is a representative capture?** About 2.7 k characters (3 panels).
28. **How large is a larger board?** 8.1 k characters (16 panels), 18.3 k (40 panels).
29. **Are images embedded?** No. The document holds an image-source reference; no data URLs were found.
30. **Could recovery reference missing assets?** Not specific ones. The document names only "local images", and the assets are stored first.
31. **How much `localStorage` remains with Writing recovery present?** About 5.24 M characters minus the Writing copies; a board needs at most about 18 k.
32. **Could Canvas recovery coexist with Writing recovery?** Yes, with refusal-when-full and no eviction.
33. **Is synchronous Canvas recovery justified?** Not by the measured residual of about 150 ms. It is an owner decision.
34. **Is improved scheduling alone sufficient?** Yes for gestures, which are kept at 0 ms; non-gesture changes keep a window of about 150 ms.
35. **Is selective recovery justified?** No.
36. **What is recoverable when the canvas is unsafe?** Only the last committed state or the pre-change capture, which is enforced by the `saveNow` gate.
37. **How should competing Canvas recovery be handled?** Not applicable to A. For B: keep the committed board and offer an export or a separate board.
38. **How should a deleted board's recovery be handled?** Never recreate it; discard (for B).
39. **What scheduling is recommended?** Save at gesture end, a 150 ms trailing debounce, a 1 s maximum wait.
40. **What does it cost?** Under 0.2 ms per save; at most about one write per second while active.
41. **What is realistically achievable?** Completed gestures durable within one transaction; other changes within about 150 ms; sustained activity within 1 s.
42. **What remains outside?** A crash within those windows; WebKit tab close within about 30 ms; Safari, back-forward cache and discard behaviour unverified; whole-browser termination and power loss.
43. **Is a database migration needed?** No.
44. **Is an archive change needed?** No.
45. **Is it compatible with future server or Drive storage?** Yes; it only changes timing.
46. **What should be shared with Writing?** The scheduling and retry helpers, and the failure classification.
47. **What must stay Canvas-specific?** The gesture-end trigger, `captureBoardSave`, the `saveNow` gate, and the board transaction.
48. **What must be decided before P3B?** The acceptable residual window, and whether B is wanted (section T).
49. **Is there enough evidence to specify P3B?** Yes.
50. **Is another broad Canvas assessment necessary?** No.
