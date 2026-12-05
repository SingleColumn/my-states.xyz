# Persistence P2: Writing durability and recovery implementation report

## A. Executive summary

**What was implemented.** Writing is now saved on a bounded schedule and protected at the page's end by a synchronous local recovery copy:

- **Save schedule.** A 250 ms trailing debounce with a 2 s maximum wait, replacing the 500 ms unbounded debounce.
- **Save status.** The status reads "Saving…" from the first unsaved keystroke. It reads "Saved in this browser" only when nothing is waiting.
- **Retry.** A failed write gets four automatic retries (0.5, 1, 2 and 4 s), then waits for "Retry save" or the next edit.
- **Guarded storage writes.** Note updates and creations check, in one IndexedDB transaction, that the note and its board still exist. A stale tab can no longer recreate a deleted note or write into a deleted board.
- **Revisions.** Every committed note carries a random `revision` token. Older notes get a content hash instead.
- **Recovery copy.** At `visibilitychange` (hidden) and `pagehide`, every dirty note is copied synchronously to `localStorage`. There is one key per note per page load. The copy is Markdown, tied to the revision it was based on.
- **Startup recovery.** At the next start, a copy is applied in one conditional IndexedDB transaction, and only over a revision it descends from. Anything else is kept as a conflict copy, which can be read, copied, downloaded and discarded from a "Recovered writing" toolbar button.

**P1 findings resolved:**

| P1 finding | Status |
|---|---|
| H1: the last edit was lost within 500 ms | resolved |
| H2: the pagehide write never commits | bypassed by the synchronous copy |
| H3: no maximum unsaved interval | resolved |
| No retry | resolved |
| "Saved" during the debounce | resolved |
| Deleted-note resurrection and deleted-board writes | resolved |

**Results:**

- **Recovery** works. The reload, navigation and tab-close matrix (0, 100, 250 and 400 ms after the last keystroke) kept the edit in 12 of 12 permanent browser tests. The tests pass on both the development server and the production build.
- **Conflict handling** works. A competing commit and two-tab copies are kept and can be retrieved, and the committed note is never overwritten (scenarios F and G).
- **P2 is technically complete** against the acceptance criteria (section T).

**Remaining limitations:**

- A renderer crash still loses up to the unsaved interval. It lost writing at ≤ 200 ms and kept it at ≥ 350 ms.
- A copy larger than the `localStorage` quota cannot be made. The person is warned.
- Firefox and WebKit were not run (section M).
- The back-forward cache was only partly exercisable.
- Ordinary saves across tabs remain last-writer-wins.

## B. Repository and baseline

| Item | Value |
|---|---|
| Branch | `feature/canvas-layout-presets` |
| Worktree | `C:\local-dev\my-states-canvas-layout-presets` (the original `C:\local-dev\music-images-canvas` was not touched; its unrelated `src/styles/images.css` and submodule changes remain) |
| Starting commit | `d2185bd` |
| Current HEAD | the P2 commit created at the end of this exercise (its hash is given in the final response) |
| Dependencies | unchanged: Milkdown 7.22.x, `idb` 8.0.x, React 18.3, Vite 5.4, Vitest 4.1, Playwright 1.63, TypeScript 5.6. No new dependency. |
| IndexedDB | `my-states` version **3, unchanged** (no migration). Optional new field `Note.revision`. |
| Board archive | format version **3, unchanged**. `revision` and recovery data are not exported, and import issues a fresh revision. |

**Files changed (production):**

- **New modules:**
  - `src/noteRevision.ts`
  - `src/noteSaveSchedule.ts`
  - `src/noteLineage.ts` (replaces `src/notePersistence.ts` and its test)
  - `src/noteRecovery.ts`
  - `src/noteRecoveryNotices.ts`
  - `src/RecoveredWriting.tsx`
  - `src/styles/recovered-writing.css`
- **Modified:**
  - `src/storage.ts`
  - `src/notesState.ts`
  - `src/saveStatus.ts`
  - `src/BoardSaveStatus.tsx`
  - `src/BoardToolbar.tsx`
  - `src/AppState.tsx`
  - `src/types.ts`
  - `src/styles.css`

**Tests:**

- `src/noteLineage.test.ts`
- `src/noteSaveSchedule.test.ts`
- `src/noteRecovery.test.ts`
- `src/saveStatus.test.ts`
- `src/storage.safety.test.ts`
- `browser-tests/writing-durability.spec.ts`
- `browser-tests/word-graph.spec.ts`: one wait added; see section Q.

**Screenshots:**

- `docs/screenshots/p2-recovered-writing-notice.png`
- `docs/screenshots/p2-recovered-writing-dialog.png`

**Preserved diagnostics.** These stay uncommitted in `docs/diagnostics/persistence-p1/`:

- the P1 harness and its results;
- the P2 additions: `p2-fidelity.mjs`, `p2-bfcache*.mjs`, `p2-capture-cost.mjs`, the `p2-debug-*` scripts, and the cross-browser config in `xbrowser/`;
- results in `results/p2-*.jsonl`.

**P1 report corrections** (`docs/persistence-p1-writing-durability-assessment.md`):

- **Pagehide write.** The write is *issued* but never *committed*.
- **C.4.** The section wrongly said no write was blind to a deleted note. It now agrees with I.2.
- **M.6.** The timings are now *scheduling targets*, not guarantees. The quota and competing-tab conditions are stated, and renderer crash is separated from browser-process termination (unmeasured).
- **The prototype.** It verified only that a synchronous `pagehide` write survives. It did not test fidelity, recovery, tabs or quota.
- **Question 23** is reworded to match.

## C. Save scheduling

`noteSaveSchedule.ts` sets the timing, and `notesState.ts` owns the timer:

- Every accepted edit calls `recordEdit`. It increments the note's edit generation and, if no unsaved interval is open, records `unsavedSince = now`. The timer is then reset to `captureDelay(now, unsavedSince)`, which is `min(now + 250, unsavedSince + 2000) − now`.
- When it fires, `persistPanelNote` takes a **capture**: an immutable snapshot (settled Markdown, the editor document, the title) with a new revision. The capture is enqueued on the existing SaveQueue, and taking it closes the unsaved interval. The next edit opens a new one, so the 2 s deadline is measured from the first edit after the last capture.

**In-flight writes.** The SaveQueue is unchanged. It writes immutable captures in order, and a newer queued capture for the same note replaces an unwritten older one. An edit during an in-flight write simply opens a new interval.

**Explicit flush.** Board switch, share, export and `visibilitychange` (hidden) still call the existing asynchronous flush. It takes a capture immediately if anything is uncaptured, and awaits the queue.

**Measured.**

| Measurement | Result |
|---|---|
| A single edit: put issued after the last keystroke | about 278 to 306 ms |
| Put → transaction complete | 4 to 9 ms |
| Continuous typing for 12 s | 5 writes; the writing was never more than about 1.6 s unsaved (scenario B) |
| P1, for comparison | 0 writes during 12 s of typing |

## D. Save status and retries

**Dirty-state tracking.** Each open note's lineage holds `dirty`, `generation`, `capturedGeneration` and `ackedGeneration`. A note becomes clean only when an acknowledged write's generation is at least the current generation, so an older write finishing never hides newer writing.

**Status aggregation.** The Writing status source reports one state, in this order:

1. **failed**: the queue failed, or a dirty note was rejected;
2. **pending**: any note is dirty and not rejected;
3. **saving**: the queue is busy;
4. **saved**.

The board status combines sources in the same order (failed > pending > saving > saved). "pending" shows "Saving…" immediately; "saved" shows "Saved in this browser".

**Retry and error classification.**

- **Retry.** After a failed write the queue is retried automatically four times, after 0.5, 1, 2 and 4 s.
- **Classification** (`classifyNoteWriteFailure`):
  - transient, abort and quota failures are retried;
  - `note-missing`, `board-missing` and `wrong-board` are **permanent**: never retried, and that note stops scheduling saves.
- **Exhaustion.** After four attempts the status stays "Not saved" with the existing "Retry save" control. The edits stay in the editor and in the queued capture, and the recovery copy keeps protecting them at the page's end. The next edit also restarts the retry count.

**User-facing feedback.**

- Quota: "This browser is out of space, so your latest writing has not been saved. Keep this tab open, free some space, and use Retry save."
- Other failures: the existing generic message.
- Deleted note or board: "This note was deleted, so your latest writing in it cannot be saved. Copy anything you still need from it." (with a matching board message).

## E. Safe note persistence

`saveNote` (an unconditional `put`) is removed. All note writers now use one of three functions, each a single readwrite transaction over `boards` and `notes`:

**`createNoteRecord`.** The board must exist, and `add` fails if the id exists. It is used for a new note and for a new board's first note.

**`updateNoteRecord`.** It rejects with a `NoteWriteRejected` error when:

- the board is gone;
- the note is gone; or
- the note now belongs to another board.

Otherwise it `put`s. It is used by every ordinary save, the queue retry, and `withNameAsFirstLine`.

**`applyRecoveredNote`.** The conditional recovery write (section J).

**Deleted note.** A stale tab's next save is rejected as `note-missing`, so the note is not recreated. The tab shows the message, keeps the text on screen, and stops retrying. Its recovery copy is kept as a retrievable conflict (scenario I).

**Deleted board.** The same, with `board-missing` (scenario I2 and unit tests). Deleting a board also removes its notes' recovery copies.

**Ordinary saves remain last-writer-wins.** Two live tabs editing the same note still overwrite each other on each save, as before. P2 did not add cross-tab merging or locking. Only recovery is conditional.

## F. Revision architecture

**The token.** `revision` is a 128-bit random token (`crypto.getRandomValues`, hex, prefixed `rev-`), set on every write by every writer:

- ordinary saves;
- creation;
- recovery application;
- `withNameAsFirstLine`;
- import, which issues a new revision for each note.

**Committed identity.** `committedIdentity(note)` returns the token. For a legacy note without one, it returns `legacy-` plus a 64-bit FNV hash of the content, document, title and `updatedAt`. A legacy note therefore has a stable identity that changes whenever the note changes, even when two writes share a millisecond timestamp (a unit test covers equal timestamps). Recovery never depends on `updatedAt` alone.

**Intermediate-save lineage.** A page's lineage for a note records:

- `committedRevision`: the version loaded, then each of its own acknowledged writes;
- `pendingRevisions`: captures issued but not yet acknowledged.

A recovery copy carries both. At recovery the committed note may be at the base, or at **any** of its own pending revisions. A pending write may have committed even though the page never saw the acknowledgement (scenario F0, and a unit test with a real transaction). Any other revision means a competing commit, which becomes a conflict.

**Compatibility.** The field is optional, so older stored notes load unchanged. Exported archives do not include it (scenario L asserts this), so the archive format is unchanged.

## G. Recovery representation and identity

**Representation: Markdown.** This is the same serializer the app already uses for `Note.content`. Markdown is smaller than the document JSON, and the quota is 5 M characters.

**Fidelity evidence:**

- A round-trip probe (`p2-fidelity.mjs`) went document → Markdown → document. It returned an **identical** document for every node and mark the editor offers: heading, strong, emphasis, strikethrough, inline code, underline, highlight, text style, link, bullet, ordered and task lists, blockquote, hard break, code block, table, footnote reference and definition, image with title and width, horizontal rule, and empty paragraphs.
- Scenario E checks a rich note end to end: the committed Markdown after recovery equals what the editor held.

**Record (`NoteRecoveryRecord`, version 1):**

```
{ version: 1, recoveryId, writerId, boardId, noteId,
  baseRevision, pendingRevisions[], generation, capturedAt, final,
  title, markdown, conflict?: { reason, detectedAt } }
```

The conflict reasons are `changed`, `competing`, `deleted-note`, `deleted-board` and `unreadable`.

**Key and writer identity.** The key is `mic:note-recovery:v1:<noteId>:<writerId>`. `writerId` is a random token created on every page load, so each tab, and each reload of a tab, writes its own key. Two tabs can never overwrite each other's copy (scenario G).

**Capture sequence.** `generation` is the page's edit generation at capture. A copy is rewritten only when the generation moved, so repeated lifecycle events cost nothing.

**Multiple tabs.**

- At startup, every copy for a note is considered together. If exactly one distinct copy descends from the committed revision, it is applied. Several different copies are all kept as `competing` conflicts, and none is applied.
- Identical copies count as one.
- A copy whose Markdown already equals the committed content is removed.

## H. Lifecycle capture

**Handlers.** `notesState.ts` adds two listeners:

- `visibilitychange` when hidden → `captureRecovery(false)`;
- `pagehide` → `captureRecovery(true)`.

The existing `App.tsx` handlers still run the asynchronous flush on the same events. It succeeds when the page stays alive (a tab switch) and is harmless otherwise.

**Synchronous capture.** `captureRecovery` visits every runtime notes state: every Writing panel with an open note. For each state that is dirty and still attached to its note, it:

1. settles the Markdown;
2. builds the record;
3. calls `localStorage.setItem`.

Everything is synchronous, inside the event. Measured cost is in section N.

**What is captured.**

- **Dirty notes.** A dirty note is captured whether its writing is uncaptured, queued, in flight or failed, because "dirty" lasts until an acknowledgement covers the latest generation.
- **Clean notes** are skipped.
- **Rejected notes** (deleted) are captured too. At the next start they become retrievable conflicts.

**Repeated events.** `visibilitychange` then `pagehide` is the normal order on reload and close. The second capture finds the generation unchanged and does nothing.

**A failed copy write** (quota) leaves any earlier copy in place. On a hidden event, the person is warned: "Your latest writing could not be copied for recovery in this browser, so leaving the page now could lose it. It is still being saved normally." At `pagehide` there is nobody left to warn.

## I. Acknowledgement and cleanup

**Commit boundary.** `updateNoteRecord` resolves on transaction completion. Only then does `acknowledgeWrite` run.

**Older and newer captures.** The acknowledgement:

- removes the acknowledged revision and every earlier pending one;
- raises `ackedGeneration`;
- returns the copy's key for removal **only if** the copy's generation is at most the acknowledged write's generation.

So a write of generation 5 finishing after a copy of generation 7 leaves the copy in place (unit-tested; mutation P7 below).

**Cross-tab acknowledgement.** A page only ever removes its own key. Another tab's copy is removed in two cases:

- at the next start, when it is applied or found already committed;
- by a deliberate deletion.

**Snapshot replacement.** `setItem` replaces the copy in place. If it throws, the earlier copy is kept (unit test; mutation P12).

**Note deletion.** `deleteNote` removes every copy for that note, from every tab (`removeRecoveryCopiesFor({noteId})`).

**Board deletion.** `remove(boardId)` removes every copy for the board's notes.

**Interrupted cleanup.** A copy that survives a commit (the page ended between commit and `removeItem`) is found at the next start. Its Markdown equals the committed content, so it is removed and nothing is applied (unit-tested). Recovery is idempotent.

## J. Recovery application

**Discovery and validation.** During `load()` and before any note is read for editing, `startupRecovery()`:

1. lists every `mic:note-recovery:v1:` key;
2. parses each copy;
3. skips this page's own writer id.

An unparsable copy is kept as an `unreadable` conflict. It is offered as plain text and never applied.

**Decision.** `planNoteRecovery` is a pure function, fully unit-tested. For each note it reads the committed board and note, then:

| Committed state | Copies | Action |
|---|---|---|
| board or note missing | any | every copy becomes a conflict (`deleted-board` / `deleted-note`) |
| any | Markdown equals committed content | remove the copy |
| committed identity is the base or a pending revision of the copy | exactly one distinct such copy | **apply**; identical duplicates removed after commit |
| as above | two or more distinct such copies | all become `competing` conflicts |
| committed identity matches none of the copy's lineage | any | conflict `changed` |

**Conditional transaction.** `applyRecoveredNote` runs in one readwrite transaction over `boards` and `notes`. Inside it, it re-reads the board and the note, and re-checks that the note's identity is still in the acceptable set. Only then does it `put` the new content, title, `updatedAt` and a fresh revision. A tab that commits between the decision and the write makes the transaction return `conflict` instead. Both orders were tested with real transactions.

**Idempotence.** The copy is removed only after the transaction completes. A crash in between leaves a copy equal to the committed content, which the next start removes.

**Initialization.** `load()` awaits recovery before `getNotes`, so the editor opens on the recovered, committed note. It never opens a stale one and patches it afterwards.

**Successful automatic recovery** shows "Your recent writing has been recovered." for 8 s (scenarios C and C2).

**Failed recovery.** A thrown transaction leaves the copy untouched, and it is tried again at the next start.

## K. Recovery conflicts

**Detection.** Section J's table. A conflict is marked inside the copy (`conflict: {reason, detectedAt}`) and the copy stays under its own key.

**Protection of committed content.** A conflict never writes to IndexedDB.

**Retention.** A conflict copy stays until the person discards it or deletes its note or board. There is no automatic expiry. A deliberate deletion is taken to mean the writing is no longer wanted.

**Retrieval.**

- While any conflict exists, a **"Recovered writing"** button (life-buoy icon) sits next to the save status.
- When a new conflict is found, a toast says: "Unsaved writing was recovered, but its note has changed since, so it was kept separately", with a **View** button.
- The dialog lists each copy with:
  - its title and board;
  - when it was kept;
  - a plain explanation of why it was not put back;
  - the text in a read-only box;
  - **Copy text**, **Download** (`.md`, or `.txt` for an unreadable copy) and **Discard**. Discard asks for confirmation first.

Scenario F checks the button, the dialog, the text, the download, survival across a reload, and discard.

**Screenshots** (committed):

- `docs/screenshots/p2-recovered-writing-notice.png`: the conflict notice and the toolbar button after a start that found a `changed` copy.
- `docs/screenshots/p2-recovered-writing-dialog.png`: the dialog.

The dialog's padding was corrected after the first capture showed text touching the dialog edge.

## L. Quota and storage failures

**Recovery copy fails** (`setItem` throws, for example on a full quota or in private mode):

- the earlier copy for that note is kept;
- the other dirty notes are still tried, each independently;
- on a hidden event the warning above is shown;
- ordinary saving is unaffected.

Scenario K fills `localStorage`, then edits. The warning appears, the note still commits to IndexedDB, and typing continues.

**IndexedDB write fails:** bounded retry (section D). The copy remains the protection at the page's end.

**Available guarantee.** Within the quota, the latest writing at the moment of `pagehide` is kept locally.

**Unavailable guarantees.** These cases are out of reach:

- a copy larger than the space left in `localStorage`, which is about 5 M characters for the whole origin. A note with three photo-sized pictures is about 1.2 M;
- `localStorage` disabled;
- the browser clearing storage.

## M. Browser lifecycle results

All results are Chromium (Playwright 1.63, Chromium 14x), headless unless stated.

**Permanent spec** (`browser-tests/writing-durability.spec.ts`, 25 tests):

| Scenario | Result (dev server) | Result (production build) |
|---|---|---|
| A: single edit, status, timing, no copy left | pass | pass |
| B: continuous typing (5 writes in 12 s, ≤ about 1.6 s unsaved) | pass | pass |
| C: reload × 0, 100, 250, 400 ms | 4 of 4 kept | 4 of 4 |
| C: navigate away × 0, 100, 250, 400 ms | 4 of 4 kept | 4 of 4 |
| C: tab close × 0, 100, 250, 400 ms | 4 of 4 kept | 4 of 4 |
| C2: notice shown when the copy did the recovering | pass | pass |
| D: clear, replace, undo, redo restored as latest intent | pass | pass |
| E: rich document exact | pass | pass |
| F0: intermediate write that never commits | pass | pass |
| F: competing commit gives a conflict, with retrieval, download, persistence and discard | pass | pass |
| G: two tabs give two copies, two conflicts, neither applied | pass | pass |
| I: deleted note, stale tab: not recreated | pass | pass |
| I2: deleted board, stale tab: no orphan note | pass | pass |
| J: retry, exhaustion, Retry save | pass | pass |
| K: `localStorage` full gives a warning; saving still works | pass | pass |
| L: board switch and export include latest writing; no recovery data or revision in the archive | pass | pass |

**H (atomic recovery)** is covered by unit tests with real IndexedDB transactions in both race orders. The browser cannot interleave the two at will.

**M: renderer crash** (`Page.crash`, `results/p2-crash.jsonl`):

| Crash after last keystroke | Kept |
|---|---|
| 100 ms | 0 of 3 |
| 200 ms | 0 of 3 |
| 350 ms | 3 of 3 |
| 700 ms | 3 of 3 |

No lifecycle event runs on a crash. P1 lost writing at 400 ms and needed about 510 ms. P2 needs about 300 ms after a pause, and at most about 2 s during continuous typing.

**N: back-forward cache** (`p2-bfcache*.mjs`). Playwright's Chromium disables the cache. With `--disable-back-forward-cache` removed and a headed browser:

- A page with **nothing pending** was genuinely restored from the cache ("FFP"). Its writing was intact.
- A page with **unsaved writing** (another tab open) was **not** restored; the browser reported a masked reason. The fresh load that followed was safe: the copy was recovered, a deleted note was not recreated, and another tab's newer commit was kept with this page's writing as a conflict.
- Restoring a page with live unsaved state could not be exercised.

**Manual procedure for the uncached case:**

1. In desktop Chrome, type in a note.
2. Within 1 s, follow a link to another site.
3. Press Back.
4. Expect the same writing, either restored from the cache (the page never died) or recovered with the notice.

**Other browsers: not run.** The machine's Firefox (1475, 1488) and WebKit (2140, 2182) builds belong to older Playwright releases. Playwright 1.63 needs Firefox 1543 and WebKit 2359, which would have to be downloaded. A config is ready at `docs/diagnostics/persistence-p1/xbrowser/`. After installing, run:

```powershell
npx playwright install firefox webkit
```

```powershell
npx playwright test -c docs/diagnostics/persistence-p1/xbrowser/playwright.config.ts
```

## N. Performance

All measurements are Chromium on the development machine. They are single-machine numbers; expect variance.

| Measure | P1 | P2 |
|---|---|---|
| Last keystroke → put issued (short note) | 503 ms | 278–306 ms |
| Put → transaction complete | 7–11 ms | 4–9 ms |
| Writes during 12 s of continuous typing | 0 | 5 (at most 1 per 2 s) |
| Markdown derivation, 200,000 characters | 0.5–9 ms (P1) | unchanged (same serializer) |
| Keystroke → next frame, median, 4,000 characters (back to back against the baseline worktree) | 13.1 ms | 12.7 ms |
| Keystroke → next frame, median, 200,000 characters (same) | 20.4 ms | 12.3 ms (within noise; P2 adds no per-keystroke work) |

**Recovery capture at the page's end** (production build, `results/p2-capture-cost.jsonl`, 7 runs each):

| Note | Content size | Capture cost, median / max | Copy size | Startup to editable, without / with a copy to apply |
|---|---|---|---|---|
| 4,000 characters | 4 K | 0.7 / 1.1 ms | 5 K | 1071 / 1121 ms |
| 60,000 characters | 60 K | 2.7 / 3.8 ms | 61 K | 1086 / 1153 ms |
| 200,000 characters | 201 K | 10.7 / 11.7 ms | 202 K | 1011 / 1202 ms |
| 4,000 characters + 1 picture | 418 K | 6.8 / 8.6 ms | 419 K | 1077 / 1183 ms |
| 4,000 characters + 3 pictures | 1.24 M | 15.2 / 31.1 ms | 1.25 M | 949 / 1139 ms |

**Notes on these numbers:**

- The capture runs only when a dirty note's page is hidden or ended, never per keystroke. Its size is the note's Markdown plus about 1 K of metadata.
- Picture notes are dominated by data-URL size. Three photo-sized pictures use about a quarter of the origin's quota.
- Applying a copy at startup adds about 50 to 190 ms, which is one extra conditional transaction plus parsing.
- Save frequency rose from 1 write per pause to at most about 1 write per 2 s while typing. Each write is the same whole-record write as before.

## O. Existing application integration

| Feature | Effect |
|---|---|
| Board switching, sharing, export | unchanged flush-and-await path, now through guarded updates. Scenario L confirms the latest writing is in the switched board and in the archive. |
| Note switching | `selectNote` re-reads the stored note and adopts a fresh lineage. Deleting a note removes its copies and adopts the fallback note. |
| Panel and mode transitions | the editor stays mounted, so no change. |
| Layout application, presentation | untouched. No layout, catalogue or approval status changed. |
| Canvas persistence and its local presentation recovery | untouched. Canvas still uses its own debounce and flush. |
| Composition-preserving sharing | still enabled. The archive format is unchanged. |

## P. Future storage compatibility

- **Local authoritative storage.** IndexedDB remains the only authority. The recovery copy is an uncommitted overlay tied to a committed revision. It is never read as truth and never exported.
- **Future server or Google Drive storage.** "Apply only over a revision you descend from" works with any store that can do a conditional write: an ETag or `If-Match` on a server, or a file's revision id on Drive. The revision token would become the remote revision. `applyRecoveredNote` is the single place that would need a remote equivalent.
- **Not implemented:** remote storage, sync, cross-device recovery, merging, and locking between live tabs.

## Q. Regression verification

All results cover the P2 working tree on top of `d2185bd`, which is the content of the P2 commit.

| Check | Result |
|---|---|
| TypeScript (`tsc -b`) | clean |
| Vitest | 89 files, 906 tests, all passed |
| Script tests (`node --test scripts/*.test.mjs`) | 13 of 13 passed |
| Production build (`npm run build`) | passed (the existing chunk-size warning only) |
| Production bundle | contains no test or diagnostic hooks (`__noteFault`, `p1trace`, `__p1fail`) |
| Durability spec, development server | 25 of 25 |
| Durability spec, production build (vite preview) | 25 of 25 |
| Complete Chromium suite (`--project=chromium`, 500 tests, 29 min) | 481 passed, 18 failed, 1 skipped. Each failure is classified below. |
| After the two test corrections: durability and word-graph specs | 41 of 41 |

**Classification of the 18 full-suite failures:**

| Failures | Classification |
|---|---|
| 11 × `music-discovery.spec.ts`, `editor-mode-zoom.spec.ts:178`, `toolbar-menu-columns.spec.ts:59` (13) | **Known baseline failures.** The same 13 fail at `d2185bd`. |
| `moment-view.spec.ts:307` | **Intermittent.** Passed 6 of 6 reruns. |
| `notes-editor.spec.ts:295`, `toolbar-menu-columns.spec.ts:119` | **Pre-existing intermittent.** Rerun 4 times each, side by side: the unmodified baseline failed 4 of 4 and 4 of 4, and P2 failed 3 of 4 and 4 of 4. P2 does not cause them. |
| `writing-durability.spec.ts:189` (scenario D, undo case) | **Test timing, corrected.** The starting text, set through the command interface, fell inside ProseMirror's 500 ms undo grouping together with the typing that followed, so Ctrl+Z undid both. The test now waits 600 ms after setting it. Passed 3 of 3. |
| `word-graph.spec.ts:274` | **Pre-existing behaviour exposed by the shorter save delay; test corrected.** Investigated below. Passed 3 of 3 on P2 and 2 of 2 on the baseline. |

**Investigation of `word-graph.spec.ts:274`.** A note save that commits after the person has moved to the canvas **returns keyboard focus to the note**. The test types into a note, selects the Images panel at once, and presses Delete:

- At the baseline the save comes 500 ms later, after the Delete, so the panel was deleted.
- With P2 the save lands at about 250 ms, first. Focus goes back to the note, and Delete no longer reaches the canvas.

The same baseline build fails the same way when the test waits 600 ms before pressing Delete, so P2 did not create this behaviour; it only moved its timing. The test now waits for "Saved" before selecting the panel. The focus behaviour itself is reported in section R. It was not fixed: it is outside P2's scope, and its cause (a re-render after the save) was not isolated.

**Results by source revision.** The unit, script, build and durability-spec results above cover the final P2 tree. The full-suite run was taken before the two test corrections and the dialog padding change (CSS only). After those changes, the durability and word-graph specs, TypeScript and the unit tests were rerun.

**Mutation checks.** Each fault was injected temporarily, the tests were run, and the source was restored.

| Mutation | Caught by |
|---|---|
| P1: no maximum wait | unit, B |
| P2: Saved during debounce | A |
| P3b: no exit capture at all | C |
| P4: unconditional recovery overwrite | unit (not reached in the browser) |
| P5: intermediate capture not accepted | unit (not reached in the browser) |
| P6: shared key across tabs | G |
| P7: older write removes newer copy | unit |
| P8: update recreates a deleted note | unit, I |
| P9: update writes for a deleted board | unit only. In the browser, deleting a board also deletes its notes, so `note-missing` fires first. |
| P10: empty writing not recovered | unit, D |
| P11: no automatic retry | J |
| P12: failed copy write discards the earlier copy | unit |
| P13: copy of stale Markdown | C |
| P3: `pagehide` listener only (no hidden capture) | **not caught**. The two handlers are redundant for every tested ending, since `visibilitychange` (hidden) also fires on reload, navigation and close. It is kept for the tab-switch-then-discard case, which Playwright cannot produce. |

## R. Decisions made without explicit guidance

| # | Decision | Why needed | Alternatives | Outcome and consequence | Owner approval |
|---|---|---|---|---|---|
| 1 | "Saving…" is shown from the first keystroke (new `pending` state) | the spec wants truthful status | a separate "Unsaved" label | one familiar label. The status never says Saved while writing waits. | not required |
| 2 | The copy is stored as **Markdown** | one representation fits the quota | document JSON (about 2× larger) | round-trip proven identical for all editor nodes | not required |
| 3 | A copy for a **deleted** note or board is kept as a retrievable conflict, not dropped | the stale tab's writing would otherwise vanish silently | discard it | the person can copy or download it. The note is never recreated. | advisable to confirm |
| 4 | A **deliberate** deletion of a note or board removes every tab's copies for it | otherwise deleted writing would reappear as a conflict after a deliberate delete | keep them | deleting means "I don't want this" | advisable to confirm |
| 5 | Recovery runs **only at startup**, before notes are editable | a running page would otherwise race its own editor | also on `pageshow` or `storage` events | simple, atomic, no live merge | not required |
| 6 | Retry is **queue-level** (the queue is retried, not one note) | the SaveQueue is the single writer | per-note retry | one retry timer; the next edit resets the count | not required |
| 7 | A newly started tab may apply an *interim* copy (from `visibilitychange`) of another tab that is still alive but hidden | copies are not leased to a live page | a heartbeat or lease | the live tab's next save then overwrites by last-writer-wins, as before. Documented edge; no loss, since both writings were that tab's. | not required |
| 8 | A conflict copy is kept until it is discarded (no expiry) | a lost copy cannot be brought back | expire after N days | the button stays until the person acts | advisable to confirm |

**Pre-existing defect found (not caused by P2, not fixed).** In an **already-empty** note, Ctrl+A then Backspace is not consumed by the editor. It reaches the canvas, which deletes the selected Writing panel. This was confirmed on the unmodified baseline (`d2185bd`). Scenario D sets its starting text through the command interface to avoid it. It should be fixed separately, outside P2's scope.

**Pre-existing behaviour, made earlier by P2 (not fixed).** If a person types in a note and moves to the canvas before the save commits, the commit pulls keyboard focus back into the note. A Delete or Backspace meant for a selected panel then goes to the note instead. This was confirmed at the baseline. P2's shorter delay narrows the window in which it can happen (250 ms instead of 500 ms), but it can now happen sooner after the last keystroke. It should be fixed separately: a save should never move focus.

## S. P3 handoff

**Canvas findings that remain applicable** (from P1):

- the Canvas uses its own 300 ms debounce;
- its `pagehide` IndexedDB flush is subject to the same "issued, never committed" behaviour;
- it is therefore expected to lose the last canvas change within about 300 ms of a page ending.

This is unmeasured in P2.

**Reusable:**

- the max-wait scheduler (`captureDelay`);
- `retryDelay` and failure classification;
- the revision token, `committedIdentity` and the lineage pattern (pending revisions, generation acknowledgement);
- per-writer `localStorage` keys;
- the pure plan-then-conditional-transaction recovery;
- the notices store pattern.

**Not to copy directly:**

- the Markdown representation. Canvas state is structured, and the document and its local presentation recovery must stay a coherent pair;
- the single-note granularity. A board is many shapes;
- the conflict dialog's text model.

**Required:** a P3 investigation of Canvas loss windows, coherence between the board document and the presentation recovery, and the size of a synchronous canvas snapshot.

**Outstanding risks:**

- ordinary cross-tab last-writer-wins;
- quota exhaustion with picture-heavy notes;
- non-Chromium browsers.

## T. Final conclusions

1. **P2 implementation status:** complete. Every material acceptance criterion in Part W was implemented and tested.
2. **Writing durability verification:** verified in Chromium for reload, navigation, tab close (12 of 12), continuous typing, renderer crash (bounded), production build. Firefox, WebKit, browser-process kill and power loss were not verified.
3. **Recovery conflict safety:**
   - a competing commit is never overwritten;
   - competing copies are all kept;
   - deleted notes and boards are never recreated;
   - conflicts are retrievable.

   All of this is verified by browser and unit tests, plus mutation checks.
4. **Performance:** acceptable. The capture costs 1 to 31 ms once at the page's end, typing latency is unchanged, and writes are bounded at about 1 per 2 s while typing.
5. **P3 readiness:** ready. The reusable parts are identified, and Canvas was not touched.
6. **Production-release readiness:** suitable for release in Chromium-based browsers, with the limitations above. Before a release that claims other browsers, run the cross-browser config.

## Answers to the required architecture questions

1. **When does an edit become authoritative application state?** Synchronously, in the same tick, when ProseMirror accepts the transaction and the change reporter writes it to the runtime state.
2. **When is a normal save scheduled?** 250 ms after the last edit, or sooner if that would pass the 2 s deadline.
3. **How is continuous typing prevented from postponing saves?** The deadline is fixed by the first uncaptured edit (`unsavedSince + 2000`) and is not moved by later edits.
4. **When is Writing committed?** When the IndexedDB transaction of `updateNoteRecord` completes (`tx.done`).
5. **How does status show pending content?** A `pending` state from the first edit until an acknowledgement covers the latest generation, shown as "Saving…".
6. **How are failed writes retried?** Four automatic queue retries, at 0.5, 1, 2 and 4 s, for transient, abort and quota failures.
7. **When retries are exhausted?** The status stays "Not saved" with "Retry save". The writing stays in the editor and the queue, and the recovery copy still protects it at the page's end. The next edit restarts the retries.
8. **Creation versus update?** `createNoteRecord` (`add`, which fails if the note exists) versus `updateNoteRecord` (fails if the note is missing).
9. **Deleted notes protected?** The update re-reads the note in the same transaction and rejects if it is gone. The failure is permanent and never retried.
10. **Deleted boards protected?** Creation and update both check the board in the same transaction.
11. **How is a committed revision identified?** By the note's `revision` token, or a content hash for legacy notes.
12. **Why is that reliable?** The token is random (128-bit) and new on every write. It does not depend on clocks, and the hash covers content, document, title and time.
13. **How are intermediate saves recognized?** A copy lists its pending revisions. A committed note at any of them is accepted.
14. **What is stored in recovery?** Markdown plus the title, the lineage (base and pending revisions), the generation, the writer, and the board and note ids.
15. **How was fidelity established?** A round-trip probe over every node and mark type (identical documents), and scenario E end to end.
16. **Which notes are captured?** Every open note whose lineage is dirty, including notes that are in flight, failed or rejected.
17. **How are tabs distinguished?** By a `writerId` that is random per page load and part of the key.
18. **Can tabs overwrite each other's copies?** No. The keys are distinct (scenario G; mutation P6).
19. **How are copies acknowledged?** When the write's transaction completes, the page removes its own key, provided the copy holds nothing newer.
20. **How are newer copies protected from older acknowledgements?** The copy's generation must be ≤ the acknowledged write's generation.
21. **How is recovery made atomic?** The decision is re-checked inside one readwrite transaction over boards and notes, and the write is made only if the identity still matches.
22. **What if a competing version exists?** The committed note is kept, and the copy becomes a `changed` conflict.
23. **What if multiple copies conflict?** All are kept as `competing`, and none is applied.
24. **How can the user retrieve conflicting writing?** Through the "Recovered writing" button and dialog: read, Copy text, Download, Discard.
25. **What if `localStorage` is full or unavailable?** The copy is skipped, any earlier copy is kept, the person is warned when the tab is hidden, and saving continues.
26. **What if a note or board is deleted?** Its copies are removed. A stale tab's save is rejected and its copy becomes a retrievable conflict.
27. **After a renderer crash?** No event runs. Writing newer than the last committed write is lost: at most about 300 ms after a pause, and at most about 2 s while typing.
28. **What remains unverified?**
    - Firefox and WebKit;
    - a back-forward cache restore with pending writing;
    - browser-process kill, operating-system shutdown and power loss;
    - a tab discarded while hidden.
29. **Database migration?** No. The version stays 3, with an optional field.
30. **Does recovery enter shared archives?** No. Neither the copies nor `revision` are exported.
31. **Effect on future server or Drive storage?** It maps onto a conditional write against a remote revision (section P). Nothing was implemented.
32. **What can be reused for Canvas?** The scheduler, retry, revision and lineage, per-writer keys, and conditional recovery (section S).
33. **What is the remaining loss window under normal conditions?** For an ordinary page ending, none observed when the copy fits. For a crash, about 300 ms after the last keystroke, and up to about 2 s while typing.
34. **When can it grow?**
    - a busy or throttled main thread;
    - failing writes;
    - a full quota;
    - a browser that does not fire `pagehide` or `visibilitychange`;
    - a crash during retries.
35. **Why no absolute guarantee?**
    - The browser gives no completion guarantee for asynchronous work at unload.
    - `localStorage` has a quota and can be cleared or disabled.
    - Crashes run no code.
    - IndexedDB uses relaxed durability.
    - Operating-system and power failures are outside the application.
