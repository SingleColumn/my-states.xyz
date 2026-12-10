# Stage 1, Step 5B: lifecycle persistence implementation report

Status: **implemented, verified and committed** (see section Q.11). Not pushed, merged or deployed. Step 6 and layout presets have not been started.

> **Section Q, at the end of this report, is authoritative.** It records the final pre-commit verification and the bounded corrections made during it. The implementation changed after sections A–P and the checklist were first written. The changes are in the unsupported-version policy, the board-switch failure handling, the board/recovery association, and the tests and their results. Passages those changes supersede are marked **[Superseded — see Q.n]** where they stand. Where any passage disagrees with section Q, section Q is correct.

---

## A. Executive summary

**What was implemented.** The Step 5A decisions D1 to D11:

- A board's temporary presentation is now saved with the board, in the same IndexedDB record and the same record put as its document. This covers:
  - the full-screen, focus-view and put-away-search restoration facts, nested chains included;
  - which Music sizes were set by hand.
- That saved presentation is checked and brought back when the board is opened, whether after a board switch or a reload.
- The browser's old `mic:full-screen:<boardId>` memory is:
  - migrated once;
  - removed only after the migration save has committed;
  - never consulted for a migrated board;
  - no longer written by the production app.
- A Music playlist link still waiting for Spotify is dropped when the panel's music changes underneath it, including through undo and redo.
- Export and duplication now carry the board in its ordinary layout: full screen, focus view and a put-away search are undone. They report when that could not be done exactly.
- Share links are deliberately unchanged.

**Acceptance criteria.** Met, with the bounded limitations listed in N and O. Every new permanent test passes. Each fix that a test protects was shown to fail without the fix (section M).

**Coherence.** There is one model:

- the live tldraw store is the authority while a board is open;
- a coherent capture is taken at save time;
- one record put writes it;
- one validated hydration brings it back when the board is opened.

There is no inactive-board cache, no second history and no new storage version.

**Material decisions.** None require approval. Four implementation choices made without explicit guidance are listed in N (malformed-capture policy, unsupported-version policy, the exact-match rule for current-size provenance, and the share boundary).

**Ready to commit.** Yes, subject to review of the limitations in N and O.

---

## B. Repository and scope

| Item | Value |
|---|---|
| Branch | `feature/canvas-layout-presets` |
| Worktree | `C:\local-dev\my-states-canvas-layout-presets` |
| Starting HEAD | `93394963e8bc6b393613557d67f51032be1667f8` |
| Current HEAD | `93394963e8bc6b393613557d67f51032be1667f8` (unchanged; Step 5B is uncommitted) |
| Verified Step 4B commit | `9339496` "feat(canvas): make automatic geometry and restoration history-consistent". `git log` confirms it is HEAD. |
| IndexedDB version | `my-states` v3, unchanged (`DB_VERSION = 3`) |
| Dependencies | `package.json` and `package-lock.json` unchanged |
| Archive and share format | unchanged; no new manifest fields |

**Files changed (production):**

- `src/presentationRecovery.ts` (new, pure)
- `src/storage.ts`
- `src/boardState.ts`
- `src/AppState.tsx`
- `src/boardArchive.ts`
- `src/canvasPersistence.ts`
- `src/spotifyState.ts`
- `src/App.tsx`

**Files changed (tests):**

- new:
  - `src/presentationRecovery.test.ts`
  - `src/lifecyclePersistence.test.ts`
  - `browser-tests/lifecycle-persistence.spec.ts`
- updated to the approved semantics (see N):
  - `browser-tests/presentation-integration.spec.ts`
  - `browser-tests/presentation-restoration.spec.ts`
  - `browser-tests/automatic-geometry.spec.ts`

**Pre-existing untracked files, preserved and not staged:**

- `docs/diagnostics/`
- `docs/stage-1-presentation-history-follow-up-assessment.md`
- `docs/stage-1-presentation-history-report.md`
- `docs/stage-1-publication-safety-assessment.md`
- `docs/stage-1-step-4A-automatic-geometry-assessment.md`
- `docs/stage-1-step-5A-lifecycle-persistence-assessment.md`

The original worktree `C:\local-dev\music-images-canvas` was not touched.

---

## C. Final state representations

**Application-facing board** (`src/types.ts`, unchanged). The app never sees `local`.

```ts
export interface Board {
  id: string; name: string; schemaVersion: 2; createdAt: number; updatedAt: number
  camera: CanvasCamera | null
  document: TLStoreSnapshot
  themeId?: string
}
```

**Stored local board record** (`src/storage.ts`, internal). `toBoard()` strips `local` at run time. Every read (`getBoard`, `createBoard`) records the parsed recovery in a `WeakMap` keyed by the returned `Board` object, so it belongs to exactly that read. `storedRecoveryOf(board)` reads it, and is `absent` for any board object not produced by such a read.

```ts
interface StoredBoardRecord extends Board {
  local?: { presentationRecovery?: unknown }   // unknown until parsed
}
```

**Local presentation recovery** (`src/presentationRecovery.ts`):

```ts
export interface LocalPresentationRecovery {
  version: 1
  facts: PresentationRestorationState      // fullScreen?, focus?, searchCollapse?
  provenance?: Record<string, PanelProvenance>
  unreadable?: true                        // live facts were malformed at capture
}
export type StoredRecoveryRead =
  | { status: 'absent' }                   // not migrated
  | { status: 'valid'; recovery: LocalPresentationRecovery }
  | { status: 'malformed' }
  | { status: 'unsupported-version'; version: unknown }   // version > 1
```

**Provenance capture:**

```ts
export interface PanelProvenance {
  current?: RestoreRect        // the current rectangle, when set by hand (checked on reopening)
  focusRestore?: true          // the rectangle focus view gives back was set by hand
  fullScreenRestore?: true     // the rectangle full screen gives back was set by hand
}
```

**Coherent save payload** (`App.tsx` `captureBoardSave`). It is taken in one synchronous moment, and written by one queued closure as one record put.

```ts
{ document: TLStoreSnapshot; camera: CanvasCamera; localPresentation: LocalPresentationRecovery }
// [Superseded — see Q.2] 'preserve' mode was removed: the capture always carries a recovery,
// and a board with a newer version's recovery is not saved at all while it is open.
```

**Portable board projection and incomplete outcomes:**

```ts
export type OrdinaryResolution = 'exact' | 'partial' | 'missing' | 'invalid'
export interface PortableProjection {
  document: TLStoreSnapshot      // new object; input untouched
  exact: boolean
  incomplete: Record<string, Exclude<OrdinaryResolution, 'exact'>>
}
```

**Ownership and lifetime:**

- **While a board is open:**
  - geometry and the `focusView` flag live in the shape records;
  - the restoration facts live in `instance_page_state.meta.myStatesPresentation`;
  - hand-set provenance is the identity of record objects in `handSizedRef`, a WeakSet.
- **Stored recovery** is a copy, taken at each save. It is read only when the board is opened, and is never consulted while the board is open.
- **Portable content** is derived on demand from the stored record, and is never stored.

---

## D. Atomic persistence

**Capture boundary.** `captureBoardSave(editor)` reads all of these synchronously, with no `await` between them:

- `getSnapshot(store).document`;
- the board camera;
- the restoration facts;
- the panels;
- provenance from `handSizedRef`, checked against the current records and against the raw restore objects in the page meta.

**Storage transaction.** `saveBoardDocument(boardId, document, camera, localPresentation?)`:

- opens one `readwrite` transaction on `boards`;
- reads the record and builds the next one, naming every field;
- writes `local = { ...current.local, presentationRecovery }`, or keeps `current.local` when no recovery is passed;
- does one `put`, then awaits `tx.done`.

Step 5A's prototype established that a single record put is atomic. So either the document and its recovery both commit, or neither does.

**SaveQueue semantics.**

- `boardState.updateDocument` enqueues one closure under `document:<boardId>`, covering the document, camera and recovery together.
- Coalescing replaces a pending closure as a whole, so a newer coherent pair replaces an older one; the two halves are never mixed.
- A failed write stays pending and is retried by the next flush. The browser test "a save the browser refuses…" shows the previous pair intact after a refused put, and both halves written by the next save.
- `onCommitted` runs only after `saveBoardDocument` resolves. It is used for legacy cleanup.
- `markSaved` still means "captured and queued", not "durable".

**Restoration-only dirty tracking.** `canvasPersistence.ts` adds `presentationFactsChanged` and `diffChangesPresentation`. The following now also respond to a change of the presentation meta alone:

- the unsaved-change tracker, which capture-first uses;
- the hidden-canvas persistence;
- the store listener in `App.tsx`.

Selection, hover and other session state still do not.

**Provenance dirty tracking.** Provenance changes only together with a record change, such as a resize, a command, or history putting back a record object. Every such change is a document change and is already saved. No provenance-only change exists that would need its own trigger.

**Other board-record writers.**

- `renameBoard` and `setBoardTheme` spread the current record, so `local` is kept. This is verified by the unit tests and by the browser rename test.
- Import and `createBoard` write an explicit empty recovery.
- Deletion removes the record, and the legacy key (`boardState.ts`, pre-existing).

**Explicit empty recovery.** `{ version: 1, facts: {} }` is written for new, imported and duplicated boards, and by every save. Absent (`local` or `presentationRecovery` missing) means "saved before Step 5", and is the only state that consults legacy memory.

**Diagnostic evidence.** All of the following was read from the real `my-states` IndexedDB, through the application's own code paths, in Chromium against the development server:

- the document and `local.presentationRecovery` read back after activation, exit and switching;
- the refused put, which left the previous pair;
- the next put, which wrote both.

No separate diagnostic was run against the production bundle. The storage code is the same module in both builds, and the production build was only checked for build success, dev hooks and DB version (M).

---

## E. Capture-first and exceptional recovery

**Coherent capture.** `captureUnsavedBoard` (the capture-first path of `presentationPublication`) now uses `captureBoardSave`. A failure therefore falls back to the document, camera and recovery of the same last good moment. Nothing is read again after a failure.

**Publication, amendment and maintenance failures.** The Step 4B containment is unchanged:

- a contained failure rolls back, and the next save writes the rolled-back state with its facts;
- a failure whose rollback cannot be confirmed stops the canvas (`canSaveCanvas()` false). `saveNow` then returns before capturing, so the unsafe state is never written, and capture-first writes the last valid pair.

The existing Step 4B tests cover this and pass: "a maintenance failure that cannot be shown to be rolled back stops the canvas; the last valid board is saved; writing goes on", and "the measured height when containment itself fails".

**Malformed live facts.** If the facts on the canvas are malformed at capture, the document is still saved with `{ facts: {}, unreadable: true }`. Board content is never held back. On opening, nothing is restored, the person is told, and Reset panel layout recovers. The test "malformed facts" in `presentation-integration.spec.ts` covers this.

**Independent writing.** Notes keep their own store and queue. Writing keeps working while the canvas is stopped, as shown by the Step 4B test above, which still passes.

---

## F. Hydration and board lifecycle

**Board-switch sequence (actual):**

1. `BoardOperation.run` pauses input and refuses a concurrent operation.
2. `loadBoard`:
   1. runs `getBoard`, which parses the recovery into the WeakMap;
   2. prepares the restore;
   3. awaits `flush()`, which saves the outgoing board with its recovery;
   4. sets the active id;
   5. calls `restore()`.
3. `restoreCanvas`, all synchronous and inside `editor.run` with `history: 'ignore'`, with `restoringCanvasRef = true` throughout:
   1. `loadSnapshot`;
   2. reads the panels;
   3. hydrates:
      - **valid:** `validateRecoveryForPanels`, then `initialiseRestorationState`, then `reassociateHandSizes`;
      - **absent:** legacy `readHydratedRestorationState`, then marks the board for cleanup and asks for a migration save;
      - **malformed or unsupported:** empty facts, degraded message; an unsupported version also puts saving in `'preserve'` mode; **[Superseded — see Q.2]** an unsupported version now holds the board as saved instead;
   4. camera;
   5. `clearHistory()`;
   6. `canvasBoardIdRef` set;
   7. `markSaved()`.

**Incoming validation.**

- Entries for absent panels are removed.
- A panel with any invalid entry loses all of its entries, because one bad layer makes the rest of its chain uninterpretable.
- Other panels keep theirs.
- Nothing is invented.

**History baseline.** Hydration is inside the `history: 'ignore'` load and is followed by `clearHistory()`. Reopening never creates an undo step; the tests assert `[canUndo, canRedo] = [false, false]`.

**Maintenance eligibility.** Maintenance is gated by `isCurrent()`, which includes `restoringCanvasRef`. Provenance is re-associated inside the load, before the gate opens, so no fit or refit can run before hand-set sizes are known. `fitTargetsRef` is cleared at load.

**Failed switch.** If `prepareCanvasRestore` throws, the old canvas and its stored source stay as they were. No hydration happens, because nothing was loaded. **[Superseded — see Q.4]** A failure *after* the preflight was not covered here. It is now contained, and the active identity is committed only after a successful restore.

**Rapid switching.** `BoardOperation` refuses concurrent operations, and each switch flushes the outgoing board before loading.

**Deletion and creation.**

- Deletion removes the record (and so its recovery) and the legacy key.
- Creation writes an explicit empty recovery.

**No inactive-board cache (D1).** Every switch saves the outgoing board's complete presentation in its record (flush) and reads it back on return. Durable local storage therefore covers what a cache would. This is verified by "full screen over focus view, switched away from at once and back, then reloaded", and the collapse A→B→A test.

---

## G. Manual-sizing provenance

**Capture.** For each Music panel:

- `current` is the current rectangle, recorded when the current record object is in `handSizedRef`;
- `focusRestore` and `fullScreenRestore` are recorded when the raw restore object in the page meta is in `handSizedRef`.

**Classification on opening (`reassociateHandSizes`):**

- `current` marks the loaded record only if its rectangle matches the captured one exactly: x, y, w, h and rotation. This check ties the mark to the state it was captured from.
- The restore flags mark the raw restore objects that `initialiseRestorationState` has just written.
- The record is added to `seenRecordsRef`, so it is not treated as new.

**Unknown legacy provenance.** A board migrated from legacy memory has no provenance. Its sizes are treated as fitted (the pre-Step-5 behaviour), and this is documented as a limitation in H.

**Nested presentation and later transitions.**

- Leaving focus view or full screen gives back the marked restore object, and `carryHandSizes` (Step 4B) carries the mark to the record that receives it.
- The browser test "a rectangle set by hand under focus view is given back, and kept, after a reload" shows exactly the rectangle M after reload, and that a zoom change does not refit it.

**Board switch and reload.** "A height set by hand stays the person's after A to B to A and after a reload (not refitted)" checks the height at a different zoom after each.

**Legitimate maintenance.** Fitted panels still refit. The Step 4B "fitted or set by hand" tests pass unchanged.

**Evidence that the fix is what makes these pass.** With `reassociateHandSizes` disabled, both provenance tests fail: the height was refitted from 380 to 276, and the rectangle differed. They pass with it.

---

## H. Legacy migration

| Concern | Behaviour |
|---|---|
| Migration marker | The presence of `local.presentationRecovery`. Absent means not migrated. Every save writes it, so the first save after opening migrates the board. |
| Legacy hydration | Only for an absent recovery: `readHydratedRestorationState(boardId, panels)`, which reads and validates the old memory as before Step 5. |
| Initial migration save | Requested at the end of `restoreCanvas`, through `persistCanvasRef`, or deferred by `migrationSaveOnMountRef` until the persistence effect mounts. No edit is needed. |
| Durability confirmation | The legacy key is removed in `onCommitted` of the combined save, after the record put has committed, and only for a board in `legacyCleanupRef`. |
| Cleanup | `forgetFullScreen(boardId)`, once. Browser test: the key is gone after the save, and full screen still comes back after a second reload, from the record. |
| Failed migration | The record put is refused: the key stays, the record stays unmigrated, and the board opens from legacy again next time. Browser test: "is not removed while the migration save is refused". |
| Failed removal | If `localStorage.removeItem` throws, a stale key remains. It is harmless, because a migrated board never reads it (next row). Not separately tested. |
| Stale memory after migration | Ignored. Browser test: the explicit empty recovery wins over a planted legacy memory. |
| Writer retirement | `startFullScreenMemoryProjection` is no longer started by the app. It remains in `presentationRestoration.ts`, reachable only from the development-only `window.__presentation.startProjectionHere` hook used by the existing restoration tests. That hook is absent from the production bundle. |

**Legacy ambiguity.**

- Legacy memory only ever recorded full screen. A board saved before Step 5 with focus view or a put-away search has no remembered rectangle for those.
- On opening, it behaves as it did before Step 5: a focused Music panel leaves focus at its default size, and a put-away search stays at its current height.
- Export and duplication of such a board report the panel as `missing` and keep its current geometry.

**Downgrade limitations.**

- An older build ignores `local`, and its own `saveBoardDocument` names every field, so its first save drops `local`. The board then reads as absent (unmigrated) here. This build does not write legacy memory any more, so a full screen saved by Step 5 and then dropped by an older build is not recoverable. This is accepted per the Step 5A assessment.
- A recovery from a newer version is preserved untouched (`'preserve'` mode) and nothing is restored from it. **[Superseded — see Q.2]** The board is now held as saved: no canvas change and no canvas save until Reset panel layout is confirmed.

---

## I. Asynchronous Music lifecycle

**Sequence integration.** `useSpotifyState` already had a `selectionRef` sequence. An in-flight `loadPlaylistFromUrl` discards its answer when the sequence has moved on. It already moved on for:

- a choice;
- clearing the music;
- another board opened;
- the Music panel removed or put back.

**Synchronous resource observation.** A new store after-change handler in `App.tsx` compares `musicIdentity` (the track URI and the playlist URI or id) of the previous and next Music records. On any difference, it calls `spotify.invalidatePendingSelection()`.

- It runs synchronously as the record changes, so it catches every route that changes the music: a choice, clearing, undo, redo, or a remote put.
- It runs before any later Spotify answer can land.

**Undo and redo invalidation.** Browser test: a link waits on a held route; undo removes the track; the route is released; the playlist is not applied. With the handler disabled, this test fails.

**Unrelated history operations.** Geometry, presentation, and artwork changes (`setBoardPlaylist` fills an image, but the URI and id are unchanged) do not change the identity, so they do not invalidate. Browser test: an undo of another panel's move leaves the pending link to land.

**Board lifecycle.** The pre-existing `board?.id` effect invalidates on every switch, and `chooseBoardPlaylist` refuses a choice for a panel no longer present.

**Return from Spotify.** Not changed in Step 5B. The redirect return path does not use a pending link selection. It is not re-verified with real Spotify; see O.

---

## J. Portable board representation

**Pure projection.**

- `projectOrdinaryDocument(document, recovery)` takes plain values and returns a new document, without changing its inputs (unit-tested).
- It uses the app's own resolver, `resolveOrdinaryGeometry`: full screen first, then a resizing focus view, then the put-away search by the larger-height rule.

**Geometry normalisation.**

- **Exact:** every treatment undone.
- **`partial`:** full screen was undone, but the focus rectangle beneath it is missing. The focus-sized rectangle is kept.
- **`missing`:** a temporary presentation with nothing remembered. The current geometry is kept.
- **`invalid`:** the recovery is malformed, unreadable or unsupported. The current geometry is kept.

**Temporary property normalisation.** `focusView` is set to `false` on every panel, including focus views that never resized (Notes, Images). No facts or provenance appear in the output.

**Reporting.** `PortablePresentation.onIncomplete` receives the per-panel outcomes. Duplicate and export return `INCOMPLETE_ORDINARY_NOTICE`, which the toolbar shows as a notice. The copy or file is still made.

**Export.** `exportActive` passes `{ presentation: 'ordinary' }`. The manifest format is unchanged. Unit test: the exported layout is the ordinary rectangle, `focusView` is false, and the manifest contains none of `presentationRecovery`, `provenance`, `"local"` or `fullScreen`.

**Duplication.** `duplicateBoard` defaults to ordinary. The copy is created with an explicit empty recovery. This fixes L4d: a copy no longer arrives full-screen-sized with no fact to undo it. Covered by a unit test and a browser test.

**Active and inactive sources.**

- Both read the stored record. The active board is flushed first (`boardCore.flush()`), as before, so the record is current.
- A board saved before Step 5 (absent recovery) falls back to its legacy memory for the projection, read-only.

**Source preservation.** The source board, its record and its live state are not changed by export or duplication.

**Camera.** The camera is carried as saved; it is not normalised. A camera that was framing a full-screen panel frames the ordinary layout's region instead. The camera does not reproduce temporary presentation, and the importer's existing camera handling applies.

**Archive compatibility.** There is no new format version and no new fields. Older builds import new archives unchanged, and the reverse holds too.

---

## K. Sharing compatibility

- **Existing semantics.** A share link (`prepareShareArchive` → `exportBoardArchive` without `presentation`) carries the panels as saved.
- **Unchanged.** `presentation` defaults to `'as-saved'`, and `prepareShareArchive` was not edited. A unit test shows a shared board still carries the full-screen rectangle and `focusView: true`.
- **Temporary geometry in shares.** A board shared while a panel is in full screen, focus view or with its search put away arrives with that geometry and no fact to undo it. This was true before Step 5 too: the receiver sees, for example, a very large ordinary panel. **This is an existing, unresolved limitation, not something Step 5 completed.**
- **Boundary.** Normalisation happens only when a caller passes `presentation: 'ordinary'`, and only export and duplicate do. A new caller of `exportBoardArchive` gets the unchanged default.
- **No local information in shares.** The archive is built from the draft (`draftFromDocument`). `local` is never part of a `Board`, so recovery and provenance cannot reach an archive (unit-tested on the share path).
- **Recommended future decision.** Make shares ordinary too, by passing `presentation: 'ordinary'` in `prepareShareArchive`. This is a one-line change, but it changes what receivers see, so it needs a product decision.

---

## L. Future remote-storage compatibility

- **Portable versus local.**
  - Portable content is the document projected to ordinary presentation, plus notes and assets.
  - Local recovery lives only under `local` in the IndexedDB record, and is device-specific by design.
  - A server or Drive copy should store the portable projection (or the draft) and never `local`.
- **Coupling.**
  - `presentationRecovery.ts` is pure and storage-independent: plain JSON values, no tldraw editor, no IndexedDB.
  - The only storage-specific pieces are `StoredBoardRecord.local` and the WeakMap read in `storage.ts`.
- **Identity.** Recovery is keyed by `panelId`, which is stable within a board. Import and duplication reissue ids, which is why copies start with empty recovery. A remote copy of the same board would need the same rule. **[Superseded — see Q.8]** That last sentence is corrected in Q.8: a server-stored board reopened as itself keeps its ids. Only a copy or an import reissues them.
- **Notes and assets.** Unchanged, with separate stores and queues, and no presentation information.
- **Remaining requirements.** These are deferred:
  - conflict resolution beyond last-writer-wins;
  - a remote write that is atomic with local recovery, or deliberately excludes it;
  - authentication;
  - a portable-to-local reconciliation on download.
- **Server-side and Google Drive functionality:** not implemented.

---

## M. Verification

> **[Superseded — see Q.9]** These were the results before the final verification. The final results, for the committed code, are in Q.9.

### Results (final run)

| Suite | Result |
|---|---|
| TypeScript (`tsc -b` in `npm run build`) | clean |
| Vitest (full) | **82 files, 777 tests passed** (755 before Step 5B, plus 13 in `presentationRecovery.test.ts` and 9 in `lifecyclePersistence.test.ts`) |
| Script tests (`node --test scripts/*.test.mjs`) | 13 passed, 0 failed |
| New browser spec `lifecycle-persistence.spec.ts` | **12 passed** |
| Steps 1–4 presentation specs (integration, restoration, automatic geometry) | all passed (see the full run below) |
| Full Chromium suite | **313 passed, 13 failed, 1 skipped** (13.6 min). The 13 failures are exactly the known baseline: 11 in `music-discovery`, `editor-mode-zoom:178`, `toolbar-menu-columns:59`. No new failures; the intermittent images-collection and note-picture tests passed this run. |
| Production build | succeeded; `__presentation` and `startProjectionHere` absent from the bundle; `DB_VERSION` 3; no dependency change |

`__spike` appears in the bundle. It comes from the unchanged `src/spike/` layer and is present at HEAD; it is not new.

### Mutation checks (do the tests protect the fixes?)

With `reassociateHandSizes(...)` and `invalidatePendingSelection()` each temporarily disabled (from a backup copy of `App.tsx`, then restored):

- "a height set by hand stays the person's…" **failed**: expected 380, received 276;
- "a rectangle set by hand under focus view…" **failed**;
- "a Music choice still waiting… dropped when undo…" **failed**.

All pass with the fixes. `App.tsx` was restored and confirmed identical in the two lines concerned.

### Evidence by requirement

| Requirement | Source | Unit | Browser | Durable storage read | Reload | Notes |
|---|---|---|---|---|---|---|
| Atomic document plus recovery (D4) | ✓ | ✓ (refused put keeps the pair) | ✓ (refused put; next save writes both) | ✓ | — | Atomicity of one record put is from the Step 5A prototype plus these tests |
| Presentation-only changes durable | ✓ | — | ✓ (collapse survives reload; full-screen facts in the record) | ✓ | ✓ | |
| Rename and theme keep recovery | ✓ | ✓ | ✓ (rename) | ✓ | — | Theme is unit-tested only |
| Switching and reload chains (D5, D6) | ✓ | ✓ (validation) | ✓ | ✓ | ✓ | |
| Provenance (D2, D3) | ✓ | ✓ (capture) | ✓ (mutation-checked) | — | ✓ | |
| Migration and cleanup after commit (D7, D8) | ✓ | — | ✓ (3 tests) | ✓ | ✓ | Failed `removeItem` is inferred, not tested |
| Last-writer-wins across tabs (D9) | ✓ | — | — | — | — | Unchanged behaviour; not newly tested |
| Pending selection (D10) | ✓ | — | ✓ (2 tests; mutation-checked) | — | — | Real Spotify not exercised |
| Export and duplicate ordinary, no leak (D11) | ✓ | ✓ | ✓ (duplicate) | ✓ | — | |
| Share unchanged | ✓ | ✓ | — | — | — | |
| Capture-first includes recovery | ✓ | — | ✓ (existing Step 4B tests) | ✓ | — | |
| Page closure without reload | — | — | — | — | — | **Unverified**; see O |

---

## N. Deviations and remaining decisions

**Decisions made without explicit guidance:**

1. **Malformed live facts at capture.** The document is saved with `unreadable: true` rather than being withheld. Rationale: board content must never be held back for presentation state; Reset recovers.
2. **Unsupported (newer) recovery version.** The stored value is preserved (`'preserve'` mode: the save passes no recovery, so storage keeps `current.local`), and nothing is restored from it. Rationale: never overwrite what a newer build wrote. **[Superseded — see Q.2]** This policy could pair a changed document with the newer version's recovery, and was not approved. It was replaced by the compatibility hold.
3. **Current-size provenance needs an exact rectangle match** on reopening. Rationale: it ties a "set by hand" mark to the exact state classified; a near match could mark a fitted record.
4. **Share boundary:** an `'as-saved'` default, so only explicit callers normalise.

**Existing tests changed to the approved semantics, not weakened:**

- **Legacy memory reads.** The full-screen "memory" reads now read the board record (`savedFullScreen`).
- **Focused Music panel after reload.** It now keeps its facts and gives back R exactly (D5).
- **Retired writer.** Its four failure tests were replaced by the migration and atomic-save tests.
- **Malformed-facts test.** It now reads the saved state after the injection, and expects it to be unreadable.
- **Restoration-spec adjustments:**
  - a wait for the debounced save before reload;
  - the dev projection hook started where a test needs the old memory written;
  - board B's memory is expected to be null.
- **Session-limitation test.** It was rewritten: the collapse now survives reload and A→B→A.

No tolerance was broadened.

**Acceptance criteria not satisfied:** none known. The items under O are verification gaps, not failures.

**Departure from Step 5A:** none in substance. The legacy writer function was kept in the code (unused in production) for the development hook, rather than deleted.

---

## O. Step 6 inputs

- **Real Spotify playback, player readiness, resource switching, playback continuity across full screen and focus transitions:** not exercised. The browser tests stub `/api/spotify/**`.
- **Browser zoom and device pixel ratio:** not tested beyond the camera zoom used in the Step 4 and 5 tests.
- **Page closure** (tab close, navigation away, `pagehide`) without a reload: only reload is tested. A save still debouncing at close may be lost, as before Step 5.
- **Native interactions:** native resize-handle drags are tested in Step 4B. Step 5 provenance tests use `panel.resize`, which the app treats as a hand resize.
- **Existing intermittent failures:** see M (the baseline list).
- **Nested-panel Hide restriction:** unchanged from Step 4B.
- **Share presentation semantics:** a product decision is outstanding (K).
- **Layout presets:** the ordinary geometry they need is available as `resolveOrdinaryGeometry` for live boards and `projectOrdinaryDocument` for stored ones, and hand-set provenance now survives switching and reload. Nothing for presets was implemented.

---

## P. Readiness recommendation

**Step 5B complete with specified bounded limitations:**

- share links keep the as-saved semantics (K);
- legacy boards have no focus or search memory, and no provenance (H);
- an older build drops the recovery on downgrade (H);
- page closure, multi-tab and real Spotify behaviour are not newly verified (M, O).

---

## 101. Final ownership matrix

| Information | Active owner (board open) | Durable local owner | Portable representation | History participation |
|---|---|---|---|---|
| Current geometry | Shape record (x, y, w, h, rotation) | `boards` record `document` | As saved, then projected to ordinary for export and duplicate; as saved for share | Yes (tldraw history) |
| Ordinary geometry | Derived: `resolveOrdinaryGeometry(facts, panel)` | Derivable from `document` plus `local.presentationRecovery` | `projectOrdinaryDocument` result | Derived, not stored |
| Focus property | Shape `props.focusView` | `document` | Forced `false` (export, duplicate); as saved (share) | Yes |
| Full-screen facts | `instance_page_state.meta.myStatesPresentation.fullScreen` | `local.presentationRecovery.facts` (captured copy) | Never | Yes (same steps as geometry) |
| Focus restoration facts | Page meta `.focus` | `local.presentationRecovery.facts` | Never | Yes |
| Search-collapse facts | Page meta `.searchCollapse` | `local.presentationRecovery.facts` | Never | Yes |
| Current manual-sizing provenance | Record identity in `handSizedRef` (WeakSet) | `local.presentationRecovery.provenance[id].current` | Never | Follows the record objects history puts back |
| Remembered-rectangle provenance | Restore-object identity in `handSizedRef` | `provenance[id].focusRestore` and `.fullScreenRestore` | Never | Follows the restore objects |
| Player measurements | `fitTargetsRef` (cleared on load) | None | Never | No (maintenance, category C) |
| Camera | Editor camera (board camera via `boardCameraRef`) | `boards` record `camera` | As saved (not normalised) | No |
| Writing content | Notes store and state | `notes` store (own queue) | Archive notes | Not canvas history |
| Assets | Asset store | `assets` store | Archive images | No |
| Pending Music selection | `selectionRef` sequence in `useSpotifyState` | None | Never | Invalidated by music-identity changes, undo and redo included |

Durable local storage is a captured copy read on opening. It is never consulted as the authority for the open board.

---

## 102. Final review checklist

| # | Item | Status |
|---|---|---|
| 1 | Actual Step 4B commit verified | ✓ `9339496` = HEAD |
| 2 | No inactive-board cache | ✓ |
| 3 | Complete recovery survives board switching | ✓ browser |
| 4 | Complete recovery survives reload | ✓ browser |
| 5 | Relevant manual provenance preserved | ✓ browser, mutation-checked |
| 6 | Provenance hydration precedes maintenance | ✓ source (inside the load; `restoringCanvasRef`) and browser |
| 7 | Document and recovery capture coherent | ✓ source (one synchronous capture) and browser |
| 8 | Production storage atomicity verified | ✓ one record put; refused put leaves the pair (unit and browser) |
| 9 | Restoration-only persistence verified | ✓ |
| 10 | Other board-record writers preserve recovery | ✓ rename and theme (unit), rename (browser) |
| 11 | Capture-first protects the complete valid state | ✓ source; Step 4B tests pass |
| 12 | Unsafe state cannot become durable | ✓ `canSaveCanvas` gate; Step 4B test |
| 13 | Independent writing functional | ✓ Step 4B test |
| 14 | Legacy migration waits for durability | ✓ browser (refused save keeps the key) |
| 15 | Migrated empty recovery prevents stale resurrection | ✓ browser |
| 16 | Legacy writer retired | ✓ production; the dev hook only |
| 17 | Relevant resource changes invalidate requests | ✓ browser, mutation-checked |
| 18 | Unrelated history changes do not invalidate | ✓ browser |
| 19 | Portable projection pure | ✓ unit |
| 20 | Temporary geometry and properties normalised coherently | ✓ unit |
| 21 | Incomplete normalisation reported | ✓ unit (missing, partial, invalid) and a user notice |
| 22 | Export and duplication preserve ordinary content | ✓ unit and browser |
| 23 | Share-link semantics unchanged | ✓ unit, source |
| 24 | No local facts or provenance in archives | ✓ unit |
| 25 | No new archive format | ✓ |
| 26 | No unnecessary DB version change | ✓ v3 |
| 27 | No separate history mechanism | ✓ |
| 28 | No remote-storage framework | ✓ |
| 29 | No layout presets | ✓ |
| 30 | All relevant final tests executed | ✓ (M) |
| 31 | New failures classified accurately | ✓ no new failures; 13 baseline failures, unchanged (M) |
| 32 | Remaining limitations documented | ✓ (H, K, N, O, P) |

---

## Q. Final pre-commit verification

This section is authoritative. It records the final review requested after sections A–P, the bounded corrections it led to, and the results for the code that was committed.

**Evidence labels** used below:

- **Source:** read in the production code, or in tldraw 3.15.6 as installed.
- **Unit:** new or extended Vitest tests.
- **Browser:** new or extended Playwright tests in Chromium.
- **IDB:** the stored IndexedDB record read back in the test.
- **Reload:** verified across a page reload.
- **Temporary:** a diagnostic run and then removed or reverted.
- **Inference:** reasoned, not run.
- **Unverified:** not established.

### Q.0 Baseline of this review

| Item | Value |
|---|---|
| Branch | `feature/canvas-layout-presets` |
| Worktree | `C:\local-dev\my-states-canvas-layout-presets` |
| HEAD at the start | `93394963e8bc6b393613557d67f51032be1667f8` (Step 4B) |
| Steps 1–3 in its ancestry | `99e3586`, `d0dd7b9` and `477d3ed` are each confirmed ancestors (`git merge-base --is-ancestor`) |
| Installed tldraw | 3.15.6 (unchanged) |
| Dependencies and lockfile | unchanged |
| Original worktree `C:\local-dev\music-images-canvas` | not touched. On `main`, with its own pre-existing changes (`src/styles/images.css`, a submodule), the same as before Step 5. |
| Changes since sections A–P | none before this review began. Everything below was changed during it. |

### Q.1 Approved decisions

- **Malformed recovery.** Board content is saved even when the live facts are malformed, as `{ version: 1, facts: {}, unreadable: true }`.
  - On opening, nothing is restored and the person is told (`RECOVERY_DEGRADED_MESSAGE`).
  - Restore panel to default size and Reset panel layout stay available.
  - A malformed or unreadable recovery is never treated as absent, so the browser's old memory never regains authority. (Source: `restoreCanvas` consults the old memory only for `status === 'absent'`. Browser: the existing malformed-facts test.)
- **Unsupported (newer) version:** the compatibility hold (Q.2).
- **Exact provenance validation.** On opening, a "set by hand" mark is put back on a panel only when its rectangle matches the captured one exactly. This checks that an existing classification belongs to the state it was captured from. It is not the old height heuristic. Unchanged.
- **Share boundary.** Share links still carry the board as saved (`presentation` defaults to `'as-saved'`). Unchanged; see Q.8.

### Q.2 Unsupported recovery versions

**Baseline behaviour (Source; Unit for the storage half):**

- An unsupported version was not hydrated.
- The app went on editing, and `captureBoardSave` returned `localPresentation: undefined` (`'preserve'` mode).
- `saveBoardDocument` keeps `current.local` when no recovery is passed, as the unit test "kept by a save that brings none" shows.
- The first save after any edit therefore stored **a changed document beside the newer version's recovery, unchanged**. Commands, maintenance (including full-screen refits on a window resize) and Music fits could all produce such a save.
- Nothing recorded which document that recovery described. A newer build reading the record would have interpreted it against a document it no longer described.

This was reproduced at the storage level by the unit test, which shows the stored pair is "new document + old recovery". It was not re-run in a browser against the earlier App code.

**Alternatives considered:**

- **A — protect the original pair.** Feasible with existing mechanisms: the app's existing safety gates already block commands, maintenance, Music choices, the canvas API, undo and redo, and board saving, and tldraw's read-only mode stops direct editing. The existing *unsafe* state was not reused, because it lasts until reload and blocks board switching, which is wrong for a board that is merely newer.
- **B — explicit continuation through Reset panel layout.** Feasible: the reset is one presentation command and one undo step, and its result is captured whole by the next save.
- **C — keep the unknown value as a non-authoritative backup.** Rejected: it needs a second durable recovery field and a rule for when it may come back. That is a permanent schema for a hypothetical format.

**Selected: A with B.** A small *compatibility hold* in `canvasSafety.ts` (`setCompatibilityHold`, `getCompatibilityHold`, `canvasPausedMessage`):

- **While a board is held:**
  - `canChangeCanvas()` is false: commands, maintenance (`canMaintain`), Music choices, the canvas API, note creation (a canvas change), undo and redo all stop.
  - `canSaveCanvas()` is false: `saveNow`, the hidden-tab save and the flush on switching all write nothing for that board.
  - The safety guard keeps tldraw read-only.
- **What still works:** writing in an open note (saved on its own queue), board switching, export, duplication, rename and theme. Rename and theme are metadata writes that keep `local` untouched.
- **Lifetime:** the hold belongs to the board. It is released before another board is loaded, after the preflight, so a refused switch keeps it, and it is set again whenever that board is reopened.
- **Continuing:** "Reset panel layout" first asks for confirmation with a specific message ("…settings from the newer version of my-states will be replaced…"). It then:
  - releases the hold and lifts read-only;
  - runs the reset command;
  - saves at once: the reset document and `{ version: 1, facts: {} }` in one record put.

  If the reset is refused, the board is held again. If the save is refused, the stored record stays as the newer version wrote it, and the board is held again on the next opening.
- **Retired:** `'preserve'` mode. A capture now always carries a recovery.
- **Not used:** the browser's old memory, for an unsupported version.

**User-visible behaviour.** On opening, this message is shown: *"This board was last saved by a newer version of my-states, and this version cannot read all of its layout. To keep that layout safe, the canvas is not changed or saved here. You can still look at it, export it and write in your notes. To edit it here anyway, use 'Reset panel layout'."* The same message explains any refused change.

**Durable implications.**

- The stored record of a held board is byte-for-byte unchanged until the person chooses to continue.
- After continuing, it is a supported, coherent pair.
- The newer version's presentation facts are then gone by the person's choice. The board content is kept.

**Tests** (`browser-tests/lifecycle-safety.spec.ts`, "a board saved by a newer version", Browser + IDB + Reload). Spec §14 items, in order:

- **1–4 and 7:** opened as saved; nothing restored; the old memory planted beside it is not used; the message is shown; read-only. Commands and the API are refused with the reason. A window resize and a zoom change nothing. Writing is saved. The whole stored record is `toEqual` the record before opening.
- **5–6:** covered by the same test, through commands, the API and maintenance.
- **8:** a declined reset changes nothing. A confirmed reset releases the hold and stores `local = { presentationRecovery: { version: 1, facts: {} } }` beside the reset document; editing then saves normally.
- **9:** a confirmed reset whose save is refused leaves the record as it was, and a reload holds the board again.
- **10:** switching to another board, which is editable, and back keeps the hold and the record.
- **11:** writing is saved while held.

**Remaining limitation.** A held board cannot be edited here without giving up the newer version's presentation facts. That is the intended trade.

### Q.3 Metadata-only persistence and capture-first

**Operation.** Putting the Music search away in Editor mode (`hideSearch`). Its outcome is `{ reason: 'published', amendment: 'unavailable' }`, and the panel's rectangle is unchanged, so only the page's presentation facts change.

**Results** (Browser + IDB + Reload, "a change to the presentation facts alone"):

- **Document untouched:**
  - the stored `document` after the save is `toEqual` the document before;
  - `updatedAt` advanced;
  - `local.presentationRecovery.facts` equals the live facts.

  This shows that `diffChangesPresentation` and the tracker changes caused the save.
- **Undo and redo:** each is saved as facts-only, with the document still equal. After redo, `canRedo` is false and one undo takes the collapse back: no automatic geometry step was added.
- **Reload and A→B→A:** both keep the rectangle and the facts.
- **Unrelated session state:** `presentationFactsChanged` compares only `meta.myStatesPresentation`, so selection and hover are not saves (Source).

**Capture-first** ("a facts-only change not yet saved is what capture-first saves…"):

1. In one synchronous step, the facts-only change P is made (`hideSearch`).
2. Then, before its debounced save, a publication is made to fail in a way whose rollback cannot be confirmed: the Step 1 injection pattern.
3. Result:
   - the canvas stops with saving suspended;
   - the stored document equals the earlier document;
   - the stored facts are exactly `{ searchCollapse: … }` from P;
   - the rejected notes move is not stored;
   - nothing more is written afterwards;
   - writing is still saved.

**Maintenance and amendment** (the two existing Step 4B fault tests, extended):

- The measured-height amendment failure test now also makes a valid, unsaved fact change (notes full screen) before the failure. It asserts that the stored recovery has that fact, beside the document of the same moment.
- The maintenance failure test now has a hand-set Music size saved earlier. It asserts that the stored facts equal the last valid live facts, and that the stored provenance still records the hand-set height (`current.h === 760`).

### Q.4 Incoming-board hydration failure

**Boundaries** (Source):

- `loadBoard`, in order:
  1. `getBoard`;
  2. `prepare` (the detached-store preflight; it can throw);
  3. `flush`, which saves the outgoing board (it can throw);
  4. **before this review:** `setActiveBoardId(B)` (the stored "last opened" preference) and `activeBoardRef = B`, and only then `restore()`, then React's `setActiveBoard(B)`.
- Inside `restoreCanvas` there is one `editor.run` (history ignored) around `loadSnapshot`, the hydration of facts and provenance, the selection and the camera. Then `clearHistory`, the canvas id and `markSaved`.

**tldraw's behaviour** (Source: installed 3.15.6, confirmed by Browser):

- `editor.run` → `history.batch` → `transact`. A throw aborts the transaction, so the store's atoms roll back.
- But the `HistoryManager`'s `annotateError` hook calls `editor.crash(error)` and marks the store as possibly corrupted (`Editor.mjs` lines 464–466). The editor shows tldraw's "Something went wrong" screen and unmounts its children.
- So **no exception inside the load is recoverable in place**, whatever the records look like afterwards.
- `loadStoreSnapshot` itself disables side effects while it clears and refills the store, then calls `ensureStoreIsUsable` inside the same transaction.

**Defect found** (Browser, and Temporary mutation runs): with the old order, a load that threw left:

- the stored preference and `activeBoardRef` on **B**;
- React's active board and the canvas id on **A**;
- the editor crashed.

`updateDocument`'s guard (`activeBoardRef.id !== boardId`) dropped any save of A, so there was no cross-board write. But a reload opened **B**, the board that had failed. Re-running the new test against the old `loadBoard` order failed on exactly that ("expected preference = A, received B").

**Corrections (bounded):**

- **`boardState.ts` `loadBoard`.** The incoming board becomes the active one only after `restore()` succeeds:
  - `activeBoardRef` is set just before `restore()` and put back if it throws;
  - React's state follows;
  - the preference is written last.
- **`App.tsx` `restoreCanvas`.**
  - It returns `true` or `false`, and the restore closure throws on `false`, so `loadBoard` stops.
  - Any exception inside the load enters the existing unsafe state, `enterUnsafeCanvasMode(editor, 'board-load-failed', persistenceSuspended = true)`, before React tears the editor down. No save of any kind follows, including teardown flushes.
  - It shows *"This board could not be opened. Reload the page to carry on with the board you had open, as it was last saved. Your writing is not affected."* This message is rendered outside tldraw's crashed tree.
  - Nothing is reconstructed.
- **Migration bookkeeping.** `legacyCleanupRef.add` moved after a successful load, so a failed load never marks a board for legacy cleanup.

**Scenarios** (Browser + IDB + Reload):

| Scenario | Injection (real boundary) | Result |
|---|---|---|
| A: before replacement (preflight) | Board B's stored document made unreadable (a panel width that is not a number) | **Recoverable.** A stays open, editable, safe, not read-only, its facts intact. The preference stays on A. B's record is untouched. A's next edit is saved to A only. |
| B: during document replacement | `store.ensureStoreIsUsable` throws once, mid-`loadStoreSnapshot` | **Contained.** tldraw's error screen. The safety log shows `unsafe / board-load-failed / persistenceSuspended` before the editor went. The preference stays on A. A's document and recovery are as saved (the switch's own flush first re-saved A unchanged). B is untouched. No write to either over the next 1.5 s. A reload opens A with its facts, and B then opens normally. |
| C/D: while facts and provenance are put back | an after-change handler throws when B's focus facts are written | The same as B. Re-association runs in the same `editor.run` immediately after, so it shares this boundary: a throw there has the same effect (Inference from Source). No separate injection was made. |
| E: a later step | `editor.setCamera` throws once | The same as B. |

**Observations not listed above:**

- **Maintenance eligibility:** maintenance is gated by `canChangeCanvas` and is blocked once the canvas is unsafe. The editor is gone in any case.
- **Queued saves:** the outgoing board's flush completes before the restore. Nothing is queued for B.
- **Notes:** the note queue is separate, and no note write was lost. The tests assert board records, and the notes saved before the switch are part of A's flush.
- **`markSaved` and dirty tracking** are not reached on failure. They are irrelevant once saving is suspended.

**Rapid switching:** `BoardOperation` still refuses a concurrent operation (Source; existing tests).

### Q.5 Board/recovery association

**Consumers** (Source):

- `storedRecoveryOf` is called in exactly two places:
  - **`App.tsx` `restoreCanvas`.** Its board comes from `loadBoard`'s fresh `getBoard`, or, on editor mount and on the active-id effect, from React's `activeBoard`.
  - **`boardArchive.ts` `ordinaryDocument`.** It reads freshly through `getBoard` inside `buildBoardContent`, for export, duplication and share preparation.
- Every board opening goes through `getBoard`: the initial load, `loadBoard`, and create, import, delete and duplicate, which all end in `loadBoard`.

**Reachable copies that lost the association:**

1. `saveBoardDocument`, `renameBoard` and `setBoardTheme` returned `toBoard(next)`, which was never registered. `activeBoardRef` holds those.
2. `boardState` rename and theme replaced `activeBoardRef` and React's `activeBoard` with object spreads.

React's `activeBoard` can reach `restoreCanvas` on editor mount. That was safe in practice only because the canvas is normally already on that board.

**Correction (bounded):**

- The three writers now return `withStoredRecovery(next)`: the board as written, paired with the recovery just written.
- A new `withRecoveryOf(copy, source)` carries a read's association onto a metadata-only copy. The four spreads in `boardState` use it, each carrying the association of the object it copied. React's copy keeps the document it was loaded with, so it keeps that document's recovery, not a later one.
- The WeakMap itself was kept. `local` is still stripped at run time, and absent versus empty is unchanged.

**Tests:**

- **Unit:** each writer's returned board reports the recovery just written. A `withRecoveryOf` copy keeps it, and a plain spread reads `absent` (the hazard, shown directly).
- **Browser + IDB + Reload:** full screen, then rename, then theme change, then A→B→A, reload and duplicate. The facts are kept throughout, and the duplicate is projected from them (ordinary size, not full screen).
- **Inactive-board export and duplication:** the app offers neither, as both act on the open board. Their storage path is a fresh `getBoard`, covered by the existing unit tests on stored boards.
- **Opening a migrated board with explicit empty recovery and stale old memory:** `lifecycle-persistence.spec.ts`.

### Q.6 Capture and SaveQueue

**Immutability** (Source + Unit):

- `getSnapshot(store).document` builds a new id→record map whose values are tldraw records. tldraw never changes a record in place: updates replace it, and `devFreeze` freezes records in development.
- The recovery is a `JSON.parse(JSON.stringify(…))` copy (`captureLocalPresentationRecovery`).
- The camera is either a store record or Moment View's own `{ x, y, z }`, created once and never mutated.
- The queued closure captures these values, not live references.
- `saveBoardDocument` builds a new record and does not mutate its inputs. A deep-frozen capture is written unchanged (Unit). IndexedDB structured-clones at `put`.

**Unit tests (new):** the queue exactly as `boardState.updateDocument` uses it, one closure per capture with a real `saveBoardDocument`:

- **Coalescing:** A waiting, then B: only B is written and acknowledged, document and recovery both B.
- **In flight:** A running, then B queued. The record read right after A commits is exactly A's pair. Then B is written. The acknowledgements arrive in order A, B, each after its own commit.
- **Failure:**
  - a failed capture leaves the record unchanged and unacknowledged;
  - a retry with nothing newer writes the same capture;
  - a failed capture superseded by a newer one writes only the newer one.
- **Rename and theme while a capture waits:** all three fields survive, and a later capture keeps the name and theme.

**Legacy cleanup ordering:** `forgetFullScreen` runs only inside the committed closure's `onCommitted`, and only for a board still in `legacyCleanupRef`.

- An older capture committing does not remove anything early: removal after any committed combined save is correct, because that save already carries the recovery.
- `flush()` resolves only after the queue drains. A failed write rejects it (existing `saveQueue.test.ts`).

No queue change was needed.

### Q.7 Provenance capture timing

**Order** (Source):

| Event | Ordering |
|---|---|
| Native and API resizes | marked by the after-change hand-size tracker during the store put |
| Commands (enter or exit focus or full screen, hide or show search, reset, measured commands) | `publishPresentation` performs one synchronous `store.put`, then `runPresentationCommand` calls `carryHandSizes` synchronously |
| Measured-height amendments and maintenance | write fitted heights; the tracker ignores presentation writes |
| Undo and redo | put back the record objects already marked |
| Hydration | re-associates inside the load, before maintenance can run |

**Capture points** (Source):

| Capture point | When it runs |
|---|---|
| Debounced save | a timer |
| Switch flush | after an `await` |
| Hidden-tab save | `registerHiddenCanvasPersistence` defers its `save()` with `queueMicrotask` |
| Capture-first | captures the *previous*, fully propagated state, before the write |

A microtask cannot run until the synchronous command, including `carryHandSizes`, has returned. App callbacks invoked during the put (the music-identity watch, the hand-size tracker) do not save. **So every capture follows complete propagation, and no provenance-only dirty notification is needed.**

**Immediate-capture tests** (Browser + Reload, "sizes set by hand, captured at once"):

- **Native handle:** a resize with tldraw's own selection handle, the board left at once (captured by the switch flush, not the debounce), reopened, zoomed, then reloaded and zoomed. The height stays the person's.
- **Control:** a fitted height after the same journey is still refitted at another zoom, so legitimate maintenance continues.
- **Focus view and full screen:** a size set by hand, then the presentation entered, then the board left at once and reopened, then the presentation left. The exact rectangle comes back and is kept at another zoom.
- **Earlier mutation check:** with re-association disabled, the provenance tests fail (380 expected, 276 received). This still applies.

### Q.8 Remaining lifecycle and portability checks

**Pending Music choices** (Browser, "a Music choice still waiting for Spotify"):

- dropped when **redo** brings back other music;
- dropped on music **A→B→A**;
- **lands** when undo changes only the Music panel's **size**;
- **goes nowhere** when another board is opened meanwhile: neither board receives it.
- The earlier undo tests and their mutation check stand.

**Return from Spotify's player** (Browser, with Spotify's iFrame API stood in for by a blank player):

- The page's only signal of a use is the window losing focus to the player's iframe.
- Playwright's click into a frame does not move window focus in headless Chromium. So the test focuses the iframe and delivers the window's `blur`: exactly the signal `SpotifyEmbedStrip` listens for.
- Result: a use on A, then A→B→A, then the return does **not** put the search away. A genuine use and return afterwards does, with "Welcome back" shown.
- **Not established:** real playback, the real embed's focus behaviour and readiness (Step 6).

**Failed legacy removal** (Browser + IDB + Reload, with `localStorage.removeItem` refused for the old keys):

1. The migration save commits and the old key remains.
2. Full screen is left and saved.
3. After a reload, with the stale key still present, full screen does **not** come back. The rectangle is R and the facts are empty.

**Camera** (Browser): duplicating a board left in full screen opens the copy in its ordinary layout, with every visible panel at least partly in view. Export carries the same draft camera. No defect was reproduced, so the camera semantics were kept.

**Incomplete-resolution notice** (Browser): with a focused Music panel whose remembered rectangle is missing, both the toolbar's **Duplicate board** and **Export board** show *"…its usual size could not be worked out…"*. The copy or file is still made.

**Sharing:** unchanged and still `as-saved`. A recipient can still receive temporary geometry without the facts to undo it. **This is an open product decision, not resolved here.**

**Identity, correcting section L:**

- Duplication and import create *new* boards, so their panel ids are reissued and they start with empty recovery.
- A future server-stored board **reopened as itself** would keep its board and panel ids, as the local board does. Stable identities are then required. The server copy should hold the portable content, and each device its own local recovery keyed by those ids.
- The local transaction makes the document and its recovery atomic. It does **not** make the whole board atomic: notes and assets are separate stores and queues. A remote design must address that separately.

### Q.9 Final regression results

All of the following were run against the final, committed production code. The files covered are listed in Q.11.

| Check | Result |
|---|---|
| TypeScript, `tsc -b --force` (app, API and browser-test projects) | clean |
| Vitest | **82 files, 784 tests passed** (777 + 7 new: 2 association, 5 queue) |
| Script tests | 13 passed, 0 failed |
| `lifecycle-persistence.spec.ts` | 12 passed |
| `lifecycle-safety.spec.ts` (new) | 22 passed |
| Extended Step 4B fault tests | 2 passed |
| Full Chromium suite (15.6 min) | **350 tests: 336 passed, 13 failed, 1 skipped.** The 13 are exactly the baseline: 11 `music-discovery`, `editor-mode-zoom:178` and `toolbar-menu-columns:59`. No new failures. The two intermittent tests passed this run; that is not a resolution. |
| Production build (`npm run build`) | succeeded. Absent from the bundle: `__presentation`, `startProjectionHere`, `amendHere`, the test safety log and any Step 5A prototype module. `__spike` is pre-existing (the unchanged `src/spike/` layer). The hold and load-failure messages are present, as intended. |
| IndexedDB version | 3 (unchanged) |
| Dependencies and lockfile, tldraw | unchanged; tldraw 3.15.6, not patched |
| Archive and share formats | unchanged |

**Browser test inventory, reconciled from `playwright test --list` and the Git diff:**

| | Count |
|---|---|
| Step 4B (HEAD) | 320 |
| Removed (4, in `presentation-integration.spec.ts`; their production writer was retired) | −4 |
| Added: `lifecycle-persistence.spec.ts` | +12 |
| Added: `lifecycle-safety.spec.ts` | +22 |
| **Now** | **350** (`--list`: "Total: 350 tests in 32 files") |

- **The earlier 327 explained:** the twelfth lifecycle test ("lands when undo changes something else") was added after the full run had started. That run covered 320 − 4 + 11 = 327.
- **The "five-test difference":** 12 − 7 = 5, made up of the 4 removed tests and that 1 late addition.
- **Renamed for the approved semantics** (same test, new expectation):
  - "a focused Music panel reopened … keeps its remembered rectangle" (integration);
  - "reload, and switching boards A to B to A: the search stays put away…" (automatic geometry).
- **Modified, not renamed:**
  - integration: the full-screen memory reads now read the board record; the malformed-facts test reads after the injection;
  - restoration: three tests, with a wait before reload, the development projection hook started where the old memory is needed, and board B's memory expected empty;
  - automatic geometry: two fault tests extended (Q.3).

**The four removed tests** each protected a behaviour of the browser's old full-screen memory **writer**, which is retired in production:

| Removed test | Protected | Now |
|---|---|---|
| "a refused memory write keeps the change and says so" | A full-screen change stands when the memory write is refused, and the person is told | The memory is no longer written. A refused **board** save keeps the previous pair and the next save writes both (`lifecycle-persistence`). The save-failure message is covered by `toolbar.spec.ts` (`QuotaExceededError` cases). |
| "a refused removal … a later change clears it" | A failed removal of stale memory is harmless | The old memory is read only for an unmigrated board. A failed removal is now harmless by construction ("old memory that cannot be removed is ignored", `lifecycle-safety`). |
| "a refused removal followed straight away by a reload brings full screen back (a known limitation)" | Documented the limitation | **The limitation is eliminated.** The same test asserts full screen does *not* come back. |
| "a refused removal when hiding…" | The same, via Hide | The same as above. Hide does not touch the old memory any more. |

No still-relevant exceptional-recovery coverage was lost: the refusal paths that remain (board save, migration save, legacy removal) each have a test.

**Effectiveness of the new tests** (Temporary mutation runs, each restored and confirmed afterwards):

- With the `loadBoard` order reverted **and** the load-failure stop removed, the three in-load failure tests failed: the canvas was never stopped.
- With only the `loadBoard` order reverted, the preference test failed: B was the board a reload would open.
- The earlier provenance and pending-selection mutation checks are retained.
- Not every fix was mutation-tested. The compatibility hold and the association fix are covered by tests that assert the stored record directly.

### Q.10 Remaining limitations and Step 6 inputs

- **Verified:** everything marked Browser or Unit above.
- **Source-grounded inference:**
  - scenario C/D shares B's boundary;
  - capture always follows provenance propagation (microtask argument);
  - capture immutability in the browser rests on tldraw's immutable records, shown by Source and by the frozen-capture unit test.
- **Unverified:**
  - tab close and navigation away without a reload;
  - multi-tab behaviour (unchanged last-writer-wins);
  - real Spotify playback, readiness and resource switching;
  - playback continuity across hide, show, focus and full screen;
  - browser zoom and device pixel ratio;
  - the remaining native interactions.
- **Deferred product decisions:**
  - share presentation semantics;
  - the nested-panel Hide restriction;
  - readiness for layout presets.
- **Accepted pre-existing limitations:**
  - legacy boards have no remembered focus or search rectangles and no hand-size provenance; their old full-screen state may be ambiguous;
  - an older build that saves a board drops `local` (ordinary content still loads; temporary presentation recovery is lost) — this is not complete backward compatibility;
  - two intermittent browser tests (images collection, note picture insertion) are not resolved, even when they pass;
  - one known skip remains;
  - the 13 baseline failures, listed in Q.9.

### Q.11 Final acceptance and commit

**Commit criteria.** All 26 are met:

- 1–3: Q.2;
- 4–6: Q.3;
- 7–8: Q.4;
- 9: Q.5;
- 10–12: Q.6;
- 13–14: Q.7;
- 15–20: Q.8 and sections J–K;
- 21–25: Q.9;
- 26: Q.10.

No criterion is unmet. The share policy and the other items in Q.10 are documented limitations, not unmet criteria.

**Committed** on `feature/canvas-layout-presets` as one commit, "feat(canvas): persist coherent presentation recovery and portable board layouts". Its hash is reported with the delivery: a commit cannot contain its own hash. Not pushed, merged or deployed.

**Included:**

- production:
  - `src/presentationRecovery.ts`
  - `src/storage.ts`
  - `src/boardState.ts`
  - `src/AppState.tsx`
  - `src/boardArchive.ts`
  - `src/canvasPersistence.ts`
  - `src/canvasSafety.ts`
  - `src/canvasApi.ts`
  - `src/notesState.ts`
  - `src/spotifyState.ts`
  - `src/App.tsx`
- tests:
  - `src/presentationRecovery.test.ts`
  - `src/lifecyclePersistence.test.ts`
  - `browser-tests/lifecycle-persistence.spec.ts`
  - `browser-tests/lifecycle-safety.spec.ts`
  - `browser-tests/presentation-integration.spec.ts`
  - `browser-tests/presentation-restoration.spec.ts`
  - `browser-tests/automatic-geometry.spec.ts`
- this report.

**Excluded, preserved untracked:**

- `docs/diagnostics/` (including the Step 5A IndexedDB prototype)
- `docs/stage-1-presentation-history-follow-up-assessment.md`
- `docs/stage-1-presentation-history-report.md`
- `docs/stage-1-publication-safety-assessment.md`
- `docs/stage-1-step-4A-automatic-geometry-assessment.md`
- `docs/stage-1-step-5A-lifecycle-persistence-assessment.md`

Generated screenshots were restored, and `dist/` is not tracked.

**Step 6 may begin** after review of this checkpoint. It should start from the inputs in Q.10.

**Conclusion: Step 5B committed with explicitly documented limitations, ready for Step 6.**
