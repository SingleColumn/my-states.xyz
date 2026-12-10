# Persistence P2F: Writing durability, final hardening and acceptance

## A. Executive summary

P2 (`ee8adda`) is retained: the 250 ms and 2 s save schedule, the bounded retry, the guarded note writes, the revision tokens, and synchronous recovery copies applied conditionally at start-up. P2F corrects what concurrency verification found in it, completes exceptional recovery and deletion, and fixes two Writing editor defects. Neither editor defect turned out to be what P2 had reported.

**Recovery risks reproduced** against `ee8adda`, with real localStorage records, real IndexedDB transactions and a barrier inside the real recovery run (section C):

| Race | What happened on `ee8adda` |
|---|---|
| **A** | A starting page deleted a newer capture (generation 7) written under the same key after it had read generation 5. This happened both before and after the recovery transaction. |
| **B** | Conflict marking wrote the stale generation 5, with its conflict note, over the newer generation 7. |
| **C** | Redundant-copy cleanup deleted the newer capture. |
| **D** | Dialog Discard removed whatever was under the key at that moment, possibly writing the person never saw. Established by code inspection; the correction is tested. |
| **E**, storage level | Recovery committed C, then the writer's own older save of B overwrote it, and no copy remained. |

**Race E in the running app.** The same sequence cannot occur with the existing save queue. Hiding the page flushes, which captures C and replaces the queued B before anything else runs. A B already in flight commits before the recovery transaction can read the note, because IndexedDB serializes the two, and recovery accepts it as a pending revision. Both were verified in the browser, including a frozen and resumed page.

**Corrections:**
- **Immutable captures.** Each capture has its own key (`mic:note-recovery:v2:<note>:<writer>:<capture>`) and is never rewritten. Every removal names the exact capture it read.
- **Separate conflict state.** Why a capture was not applied is kept beside it, under its own key.
- **Supersession by lineage.** Within one page's editing of a note, a later capture supersedes an earlier one.
- **A lineage guard on saves.** A recovered note records the writer, lineage and generation it came from, and an older save from that same lineage is refused. This is defence in depth for Race E.
- **Quota-safe replacement.** A page writes a new capture before removing its previous one, with a set-aside step near the quota.
- **Failed restores.** A restore the browser refuses is kept, said, listed now, and tried again on request ("Try again").
- **Informed deletion.** Deleting a note or board names any unrestored recovered writing first, then discards exactly the captures it named.
- **P2 copies** (version 1) are still read, applied when safe, and never rewritten.

**Editor defects corrected:**
- **"Ctrl+A, Backspace in an empty note deletes the panel" (P2's wording).** The real cause: a double-click in the blank space below the writing put the caret at the very end of the document. The Writing toolbar's link check then read one position past the end and threw. tldraw replaced the whole panel with its error box, focus fell to the page, and the next Backspace or Delete removed the still-selected panel. Fixed at the source, and each editor tool is now contained so a future bug in one cannot take the note with it.
- **"A save completing returns focus to the note" (P2's wording).** The real cause: two clicks on a panel title within tldraw's double-click time created an invisible text shape, already being edited, which took the keyboard. It had nothing to do with saving. tldraw's create-text-on-double-click is now off, as the app already does for every other tldraw shape tool. The word-graph test's "wait for Saved" workaround is removed, and the test passes unmodified from `d2185bd`.

**Remaining limitations:**
- **Browsers:**
  - Safari on macOS and iOS was not run. Playwright's WebKit passes, but that is not Safari.
  - A genuine back-forward cache restoration with unsaved writing could not be produced.
  - Browser-managed tab discarding is not exercised; a renderer crash after a hidden capture is.
- **Storage:**
  - A capture larger than the space `localStorage` has left cannot be made: the person is warned while the page is still there, but not at `pagehide`.
  - Ordinary saves between live tabs stay last-writer-wins, as approved.
- **Already tracked:** the production `window.__spike` handle remains a separate release-hygiene item.

**Status:** P2 is technically accepted with these bounded limitations, and ready for P3 (section Q).

## B. Repository and baseline

| Item | Value |
|---|---|
| Branch / worktree | `feature/canvas-layout-presets` / `C:\local-dev\my-states-canvas-layout-presets` |
| Starting commit | `ee8adda4bc874271406eccb2e7a509c403a0e66e`. Every earlier checkpoint is in the ancestry, verified: `9907387` `619e4ba` `e8e1bb6` `b7dbf1c` `5580a9f` `c0cd789` `7340fb5` `d408e82` `45af5c8` `3e9ab7d` `d2185bd` |
| Current HEAD | the P2F commit made at the end of this exercise (hash in the final response) |
| Original worktree | `C:\local-dev\music-images-canvas`: untouched (its unrelated `src/styles/images.css` and submodule changes remain) |
| Dependencies | unchanged (`package.json` and `package-lock.json` untouched): tldraw 3.15.6 installed (`^3.7.1` in package.json), Milkdown 7.22.1, idb 8.0.3, React 18.3, Vite 5.4, Vitest 4.1, Playwright 1.63, TypeScript 5.6 |
| Formats | IndexedDB version **3**; board archive format **3**; Canvas local presentation recovery version **1**. Optional `Note.revision` (P2) and optional `Note.recoveredFrom` (P2F), both local and never exported. Writing recovery records are **version 2**; version 1 is still read. |
| Composition-preserving sharing | still enabled (`shareActivation.ts` unchanged) |
| Browser binaries | Firefox 155.0 (`firefox-1543`) and WebKit 26.6 (`webkit-2359`), as Playwright 1.63 requires. `npx playwright install` timed out in Node's downloader; the same official archives were fetched with `curl` from `cdn.playwright.dev` and unpacked into `%LOCALAPPDATA%\ms-playwright` with the install markers. Nothing else installed. |

**Files changed (production):**
- **Modified:**
  - `src/noteRecovery.ts` (rewritten around immutable captures)
  - `src/noteLineage.ts`
  - `src/notesState.ts`
  - `src/storage.ts`
  - `src/types.ts`
  - `src/noteRecoveryNotices.ts`
  - `src/RecoveredWriting.tsx`
  - `src/AppState.tsx`
  - `src/BoardToolbar.tsx`
  - `src/panels/NotesPanel.tsx`
  - `src/panels/NotesEditor.tsx`
  - `src/panels/NotesLinkEditor.tsx`
  - `src/App.tsx`
- **New:** `src/panels/editorToolBoundary.tsx`

**Tests:**
- **Modified:**
  - `src/noteRecovery.test.ts` (rewritten; every P2 assertion kept)
  - `src/noteLineage.test.ts`
  - `browser-tests/writing-durability.spec.ts` (P2F scenarios added; five P2 scenarios made browser-independent)
  - `browser-tests/word-graph.spec.ts` (restored to `d2185bd`)
- **New:**
  - `browser-tests/writing-keyboard-focus.spec.ts`
  - `browser-tests/writing-hidden-page.spec.ts`
  - `browser-tests/rawChromium.ts`
  - `browser-tests/raw-chromium-node.d.ts`

**Preserved, uncommitted diagnostics:** `docs/diagnostics/persistence-p1/` (P1 and P2, including the cross-browser config `xbrowser/`, now covering the P2F specs) and `docs/diagnostics/persistence-p2f/`:
- `races-ee8adda.txt`;
- the keyboard, double-click, focus, visibility and back-forward cache probes;
- `perf.mjs`, `quota-replace.mjs`, `typing-frequency.mjs`, with results in `results/`.

**Baseline for comparison:** the P2 report's results at `ee8adda`: 89 Vitest files and 906 tests, 13 script tests, 25 durability tests on development and production, and a full Chromium run of 481 passed, 18 failed and 1 skipped (taken before P2's last two test corrections).

## C. Recovery concurrency investigation

**Method.** Real `localStorage` semantics (a memory `Storage`), real IndexedDB transactions (`fake-indexeddb`), and the real `recoverNotes`, `applyRecoveredNote` and `updateNoteRecord`. Each race places a **barrier** in a dependency of the real run, at the exact step where the other page acts. Nothing depends on timing.

**Inventory of every operation on a recovery key at `ee8adda`** (`notesState.ts`, `noteRecovery.ts`, `AppState.tsx`, `RecoveredWriting.tsx`):

| Operation | Whose key | Could it affect content changed since it was read? |
|---|---|---|
| Create or replace (`writeRecoveryCopy`, `setItem` on `<note>:<writer>`) | own | n/a: the writer itself |
| Read (`listRecoveryCopies`) | any | n/a |
| Mark conflict (`markConflict`: `setItem` of the *read* record plus `conflict`) | **another page's** | **yes: replaces newer content (B)** |
| Apply (`applyRecoveredNote`) | any | no: conditional transaction |
| Remove after recovery (`removeRecoveryCopy(key)`) | **another page's** | **yes: deletes newer content (A)** |
| Remove as redundant | **another page's** | **yes (C)** |
| Remove after the writer's own acknowledgement | own | no: generation-checked |
| Remove on deliberate deletion (`removeRecoveryCopiesFor`) | any | **yes: removes captures written after the decision** |
| Remove from the dialog (Discard) | **another page's** | **yes: removes content the person never saw (D)** |

**Results** (`docs/diagnostics/persistence-p2f/races-ee8adda.txt`):

**Race A, before the transaction.** Barrier in `getNote`: the writer writes generation 7 under the same key.
- **`ee8adda`:** generation 5 committed; generation 7 **deleted**.
- **P2F:** generation 7 has its own key and survives. The next start applies it, because it is the same lineage continuing from the recovered generation 5.
- **Test:** `noteRecovery.test.ts`, "Race A, before the transaction".

**Race A, after the transaction.** Barrier after the real `applyRecoveredNote` commits: generation 7 is written.
- **`ee8adda`:** generation 7 **deleted** by the cleanup.
- **P2F:** only generation 5's key is removed; generation 7 survives.
- **Test:** "Race A, after the transaction".

**Race B, conflict marking.** The committed note changed; barrier in `getNote`: generation 7 is written.
- **`ee8adda`:** generation 7 **overwritten** with generation 5 plus `conflict`.
- **P2F:** the state is written under generation 5's own state key. Generation 7 is untouched and unmarked.
- **Test:** "Race B".

**Race C, redundant cleanup.** Generation 5 equals the committed note; barrier: generation 7 is written.
- **`ee8adda`:** generation 7 **deleted**.
- **P2F:** only generation 5 is removed.
- **Test:** "Race C".

**Race D, stale dialog.** The dialog is open; another tab removes the shown copy and writes a newer capture of the note.
- **`ee8adda`:** by code inspection, Discard removed by key, so newer writing under the same key would go.
- **P2F:** Copy and Download give exactly the text shown. Discard removes only the exact capture shown, and is refused, with a notice, if it is gone or different.
- **Tests:** "Race D" (unit), and browser "P2F D".

**Race E, storage level.** Writer A queues B, then copies C. Page B recovers C, then A's B runs.
- **`ee8adda`:** C applied, then **overwritten by B**, with no copy left.
- **P2F:** B's update is **refused as superseded** inside its transaction, and C stays. This holds whether B was queued or waiting for a retry; a B that committed first is accepted as a pending revision.
- **Test:** "Race E".

**Race E, in the running app.** A is frozen (CDP) with B waiting for its retry; another page recovers; A resumes.
- **Both builds:** the flush on hiding already captured C and replaced B in the queue, so B is never written again, on `ee8adda` or P2F. Not reproducible in the app; prevented by the existing queue and flush.
- **Test:** browser "P2F E".

**Hypotheses ruled out:**
- **An in-flight B committing after recovery.** IndexedDB serializes readwrite transactions on `notes`, so B commits before the recovery transaction reads the note, and B's revision is in the capture's pending list.
- **A queued B outliving C.** The queue keeps one pending write per panel and note; the flush on hide replaces B with C.

## D. Recovery identity and storage

**Capture record (version 2):**

```
{ version: 2, captureId, writerId, lineageId, boardId, noteId,
  baseRevision, pendingRevisions[], generation, capturedAt,
  capturedOn: 'hidden' | 'pagehide', title, markdown }
```

**Keys and identities:**

| Item | Value |
|---|---|
| Capture key | `mic:note-recovery:v2:<noteId>:<writerId>:<captureId>`: one capture, written once, never rewritten |
| Capture state | `mic:note-recovery-state:v2:<same suffix>` = `{ reason, detectedAt }`; reasons `changed`, `competing`, `deleted-note`, `deleted-board`, `unreadable`, `restore-failed` |
| Writer identity | `WRITER_ID`, random on every page load |
| Lineage identity | `lineageId`, new each time a page opens a note. Edit generations are ordered only within a lineage. |

**Capture sequence:**

```
edit ─► generation n (lineage L) ─► hidden / pagehide ─► capture K(n) written
                                                         └─► previous own capture K(m<n) removed
save of generation g commits ─► own capture K(n≤g) removed
start-up (other page):  read all ─► supersede within (writer, lineage) ─► plan ─► conditional apply
                                       └─ remove exactly K read            └─ remove exactly K read
```

- **Supersession.** Within one (writer, lineage), the latest generation supersedes the others, which are removed by their exact keys. Captures from different lineages, including the same page reopening the note, are never ordered against each other.
- **Acknowledgement.** Unchanged from P2: an acknowledged write removes the page's own capture only if the capture holds nothing newer.
- **Conflict marking.** Writes the state key only, and only while its capture exists. Orphaned states are cleared at start-up.
- **Cleanup.** Every removal by another page names a capture it read. Its content cannot have changed, because nothing rewrites a v2 capture.

**Version-1 compatibility.** P2 copies (`mic:note-recovery:v1:<note>:<writer>`) are parsed into the same shape, with lineage `legacy:<writer>`; P2 kept one copy per page and note. They are applied when safe and removed after commit. A recorded `conflict` is honoured, and its state is kept beside the copy under a `legacy:` state key. They are never rewritten or migrated, so nothing is copied twice.
- **Residual:** a P2 page still open could rewrite its own v1 copy. Discard compares the stored text first. Start-up removal of a v1 copy carries the old risk, only while a P2 page is open.

**Quota implications.** A replacement briefly needs room for the old and new capture of a note.

| Case | Result |
|---|---|
| P1's picture note (3,600,782 characters) held twice | about 7.2 M characters, over the 5 M-character quota |
| Measured on `ee8adda` (in-place replacement) | second capture stored |
| Measured on P2F | second capture stored, by the **set-aside** step |
| P2F with the set-aside temporarily removed | second capture refused; the first kept; warning shown |

**The set-aside step:**
1. The new capture is refused.
2. The page's own previous capture is read, removed, and the new one is written again.
3. If that also fails, the previous capture is put back exactly as it was.

So a refused replacement never loses the earlier capture, and the earlier one is never claimed to be the latest: the warning says the latest writing could not be copied. Unrelated captures are never evicted. Superseded captures are removed by their writer, or at the next start.

## E. Active-writer recovery

**P2 behaviour.** A starting page could apply an interim copy of a page still alive but hidden (P2 report R.7), claiming the writer's later saves would make that harmless.

**Assessment.**
- **At the storage level that claim was wrong (Race E).** A recovered note could be replaced by the writer's own older save.
- **In the running app it holds,** for the two reasons in section C: the flush on hide, and IndexedDB serialization.

**Selected mechanism: a lineage guard, plus no liveness detection.**
- `applyRecoveredNote` stamps the committed note with `recoveredFrom = { writerId, lineageId, generation }`.
- `updateNoteRecord`, given the save's origin, refuses inside its transaction a save from the same writer and lineage whose generation is not newer. The writer acknowledges it as superseded: the committed note is its own later writing.
- An ordinary save clears the stamp. Any other page or lineage keeps ordinary last-writer-wins.
- A later capture of the same lineage may be applied over the recovered version.

**Why it is safe.** A writer whose copy was recovered can never put older writing of that editing back, whatever its queue, retries or freezing do.

**Liveness detection was not added.** Assessed and rejected:
- **Web Locks:** a frozen or back-forward-cached page cannot answer, and a lock held through the cache keeps pages from being cached in Chromium.
- **Heartbeats and time:** cannot tell suspended from dead.
- **The `capturedOn` field:** cannot know whether the page will resume.

**Behaviour by writer state:**

| Writer state | Behaviour |
|---|---|
| Active, visible | Its captures exist only while dirty and hidden. A starting page may apply one; the writer's own older saves are then refused; its newer writing saves normally. |
| Hidden or frozen | The same. Verified by freezing a page with a save waiting for its retry, recovering it from another page, and resuming it (browser "P2F E"). |
| Terminated, or crashed after a hidden capture | Recovered automatically (browser "hidden-page"; the C matrix). |
| Back-forward cached and resumed | Its timers and queue resume like a frozen page. The guard covers its older saves; a note or board deleted meanwhile rejects its updates (P2). Genuine restoration with pending writing was not produced (section J). |

**Ordinary recovery is not reduced:** reload, navigation and close all recover automatically.

## F. Keyboard-event isolation

**Reproduced on the baseline** (`docs/diagnostics/persistence-p2f/dblclick.mjs`):
1. Type in a note.
2. Double-click the blank space below the writing.
3. The Writing panel shows tldraw's **"Error"** box, and focus is on `<body>`.
4. Backspace: the panel is **deleted**.

**Root cause.**
- `linkRangeAt` (`NotesLinkEditor.tsx`) scans `nodesBetween(from, to + 1)` for an empty selection. With the caret at the document's very end, `to + 1` is outside the document, and ProseMirror throws. The Writing toolbar and formatting tooltip call it while rendering.
- With no error boundary, React unmounted the panel's content, and tldraw showed its shape error box. The panel stayed selected and focus fell to the page.
- `App.tsx`'s Delete/Backspace handler then, correctly for a page-focused event, deleted the selected panel.
- P2 had seen this through a fast double click in its test (two `click()` calls) and attributed it to Ctrl+A.
- **Ctrl+A and Backspace themselves were always consumed by the editor.** Traced with genuine input: `defaultPrevented`, target the ProseMirror element.

**Correction:**
1. The scan stops at the document's end (`linkScanEnd`).
2. Each editor tool view (Writing toolbar, formatting tooltip, link editor, insert menu) is wrapped in `editorToolBoundary.tsx`. A tool that throws hides itself; the note, its text and its focus stay. Verified separately: with the first fix removed, the boundary alone kept the editor, its text and its focus.

No global shortcut is disabled. The canvas keeps its legitimate Delete.

**Editor mode.** Same behaviour; the existing Editor-mode guard also ignores Delete and Backspace with the canvas hidden.

**Tests** (`writing-keyboard-focus.spec.ts`, genuine input):
- Empty and non-empty notes × Backspace and Delete, after a double-click below the writing, then Ctrl/⌘+A. Each asserts exact text, the same panels, the same panel and note identity, editor focus, and no page error.
- Ordinary deletion while another panel is selected.
- Editor undo and redo.
- Canvas Delete and canvas undo.
- Editor mode.

## G. Focus preservation

**Cause.** No save path moves focus. Every `focus()` call was traced (`focus.mjs`, word-graph trace): with a save delayed until after the person moved to the canvas, focus stayed there.

The P2 failure came from the test clicking the Images panel's title twice at identical coordinates 446 ms apart, inside tldraw's 450 ms double-click window. tldraw read that as a double-click on the canvas and created an empty **text shape**, already being edited, whose rich-text editor took focus (`useEditableRichText`). A person double-clicking a panel title, or clicking it twice quickly, got the same thing: Delete stopped working, and typing put stray text on a canvas meant to hold only panels.

P2's shorter save delay only moved the test's timing. The "focus returns on save" attribution was wrong.

**Correction.** `createTextOnCanvasDoubleClick: false` in the tldraw options. The app already unbinds every other tldraw shape tool for the same reason.

**Deliberate focus kept.** Opening or creating a note (`focusStart`), the editor's own tools, and dialogs are untouched.

**Tests:**
- Deterministic: a note save delayed by an injected failure, so it completes by its retry *after* the person selects a panel and focuses the canvas. Then Delete removes the selected panel, focus is still the canvas, and the note's text is unchanged.
- The same delayed completion while focus is in a toolbar control, in the Music panel's search box, and in an open Settings dialog: focus stays.
- Double-clicking a title, and two clicks 300 ms apart, make no text shape, and Delete removes the panel.
- `word-graph.spec.ts` is restored to `d2185bd`, with no "wait for Saved", and passes.
- Another Writing editor as the focus target was not tested: two Writing panels cannot show the same note, and a second note's save follows the same path.

## H. Exceptional recovery

**Failed automatic recovery.** If storage refuses the conditional transaction (abort, transient error, quota) or the committed note cannot be read:
- the capture stays, with state `restore-failed`;
- nothing is announced as recovered, and the note is unchanged;
- a notice says: "Your recent writing was kept, but it could not be put back into its note yet.", with **View**;
- the "Recovered writing" button lists it now, with the text, Copy and Download.

**Retry.** The dialog's **Try again** reloads the page. A reload is the only point where recovery is safe to apply: before any note is open for editing, so no open editor can then save over what was put back. The start-up run reads the note again and decides again against it as it is then (existence, board, revision and lineage), inside the same conditional transaction. A failed restore is the only state that is tried again automatically; every other conflict state is final.

**Revalidation is real, not assumed.** Covered by these tests:
- **A barrier between the decision and the write:** a commit landing in between is not overwritten.
- **A competing commit before the retry:** the capture becomes `changed`.
- **The note deleted before the retry:** `deleted-note`, and nothing is recreated.

**Screenshots:**
- `docs/screenshots/p2f-recovered-writing-restore-failed.png`
- `docs/screenshots/p2f-recovered-writing-restore-failed-dialog.png`

## I. Deletion and retention

**Disclosure.** Before deleting a note or a board, the app counts captures of it from any other page: writing the person has not got back. If there are any, the confirmation adds:
- for a note: "This note also has recovered writing that has not been restored. Deleting the note will discard that recovered writing. To read or keep it first, cancel and choose Recovered writing at the top of the page."
- for a board: "This board contains recovered writing that has not been restored. Deleting the board will also discard those copies. To read or keep them first, cancel and choose Recovered writing at the top of the page."

With nothing unrestored, the confirmation is unchanged, so ordinary deletions gain no prompt.

**Deletion boundary.** The keys listed when the confirmation is shown are passed to the deletion. Only those, and the deleting page's own captures, are removed after the note or board is deleted. A capture another tab writes while the confirmation is open, during the transaction, or afterwards:
- is kept;
- at the next start becomes a `deleted-note` or `deleted-board` conflict, retrievable;
- never recreates anything.

The agent command surface (`canvasApi`), which has no confirmation, uses the captures present when the deletion starts.

**No expiry.** A kept capture stays until:
- it is discarded;
- an informed deletion covers it; or
- it is proven redundant (identical writing and title, or superseded within its lineage).

Repeated starts do not copy anything again.

**Tests:**
- Unit: the boundary; board coverage; no disclosure when nothing is unrestored; no expiry; orphan states.
- Browser "P2F deletion": disclosure; cancel keeps both; confirm removes exactly what was disclosed; a capture written while the confirmation was open is kept.

## J. Lifecycle verification

**Durability spec** (`writing-durability.spec.ts`, final tree, Chromium): the reload, navigation and tab-close matrix at 0, 100, 250 and 400 ms kept the latest writing in **12 of 12**, on development and on the production build (section N). Close uses the corrected P1 method: no same-origin page opens for 400 ms.

For each ending the spec checks:
- the writing was recovered from the copy;
- it was committed;
- the copy was removed;
- the notice was shown.

C2 now holds the closing tab's saves, so in every browser the copy is provably what kept the writing. This reflects the WebKit difference in section K.

**Hidden page, genuine** (`writing-hidden-page.spec.ts`). Chromium is started directly and driven over the raw DevTools protocol. Playwright keeps its own pages "visible": tested with tab switching, a minimized window, and its backgrounding flags removed, none of which hides a page. Sequence:
1. Saves are held.
2. Genuine typing.
3. A second tab is activated.
4. The first fires `visibilitychange: hidden` and **no `pagehide`**.
5. A valid capture of the latest writing exists before any `pagehide`, with `capturedOn: 'hidden'`, and the measured edit is not committed.
6. The renderer is **crashed** (`Page.crash`).
7. The next visit recovers it, with the notice.

Removing the hidden-page handler makes this test fail (mutation M5).

**Lifecycle coherence.** Browser "P2F H":
- a hidden capture followed by `pagehide` with no new edit stays one capture;
- a later edit, hidden again, replaces it under a new key;
- recovery works.

**Renderer crash** (P2 measurement, unchanged path): lost at ≤ 200 ms, kept at ≥ 350 ms after the last keystroke. A crash after a hidden capture keeps the capture.

**Browser-managed tab discarding: not exercised.** There is no automation control for it.

**Back-forward cache.** Chromium started directly, with the cache enabled (`docs/diagnostics/persistence-p2f/bfcache.mjs`):
- With unsaved writing, `pagehide` reported `persisted: true`, but going back loaded the page afresh. `notRestoredReasons` gave only `masked`.
- In other runs the page was not offered to the cache at all.
- P2 obtained genuine restoration only with nothing pending, in headed Chromium.

**Genuine restoration with unsaved writing was not verified.** The closest automated stand-in is the freeze-and-resume test (browser "P2F E"): a resumed page's timers and queue run again, as a restored page's do.

**Manual procedure for back-forward cache verification:**
1. In desktop Chrome, open the app and type in a note.
2. Within half a second, follow a link to another site in the same tab.
3. In another tab, either change that note and let it save, or delete it.
4. Return and press Back.
5. Check `performance.getEntriesByType('navigation')[0].notRestoredReasons` in the console, or watch for a `pageshow` with `persisted`.

**Expected:**
- the latest writing is either intact (restored) or recovered with the notice;
- a competing commit is never overwritten (a conflict copy is offered);
- a deleted note is not recreated (the stale page shows that it cannot be saved).

## K. Cross-browser verification

**Browsers:** Firefox 155.0 and WebKit 26.6, the Playwright 1.63 builds (section B). Config: `docs/diagnostics/persistence-p1/xbrowser/playwright.config.ts`, covering `writing-durability`, `writing-keyboard-focus` and `writing-hidden-page`.

**First run** (before the test adaptations below): **77 passed, 5 failed (all WebKit), 4 skipped.** The skipped tests are Chromium-only: the freeze test and the raw-protocol hidden-page test, in each browser.

**WebKit differences, each investigated:**

| Test | Finding | Classification |
|---|---|---|
| C2, F | WebKit **commits a note write started at `pagehide`** (Chromium never does: P1). A's writing was saved before B's, then overwritten by B's ordinary save. | browser difference; the test premise was Chromium's |
| A, B | Automated input is slow: about 165 ms a keystroke, and a page round trip can exceed 250 ms, so the test's own steps outlasted the timers. The product behaved correctly: "Saving…" while writing waited, and in B the stored note grew at every sample (18, 26, then 34 characters). | harness |
| K | The page was hidden only after the save had completed, so there was nothing left to copy or warn about. | harness |

**Adaptations, with the same product assertions in every browser:**
- **A:** the edit is one input event, and timed inside the page: the status 50 ms after the edit, and when the save was issued.
- **B:** one input event per character; sampled once a second.
- **C2 and F:** the closing tab's saves are held.
- **K:** the save fails once, so the page is hidden while writing is unsaved.

All five also pass in Chromium, and A, B and K still catch their P2 mutations.

**Final results** (section N): Firefox 41 passed and 2 skipped; WebKit 40 passed, 2 skipped and 1 failed, that one a test threshold since corrected (B then passed in both).

A further Firefox difference, found in the final run: another page's `localStorage` changes reach a reading page a moment later. The deletion test now polls for them.

B's "never Saved while writing waits" was also restated more exactly in this round. Reading the label inside the page, 50 ms after each keystroke, showed "Saved" just after each 2 s save had committed everything typed. That is truthful, so the test now asserts that "Saved" appears only when the latest save holds exactly the editor's writing. It still catches P2's "Saved during the debounce" mutation (with A), and B still catches "no maximum wait".

**Not verified:**
- Safari on macOS and iOS. Playwright's WebKit is not Safari.
- Firefox and WebKit hidden-page capture: their automation offers no genuine tab hiding. The handler is the same code.
- The freeze test, which needs Chromium's DevTools protocol.

## L. Performance

Production builds of `ee8adda` and P2F, measured back to back on the same machine (`docs/diagnostics/persistence-p2f/perf.mjs`, `results/perf.jsonl`). P1's numbers are from its report. These are single-machine figures.

**Fixtures:**
- synthetic text of 4,000, 60,000 and 200,000 characters;
- P1's picture fixture: 900,000-byte pseudo-random pictures as data URLs, 1.2 M characters each. One picture is a 1,204,149-character note; three pictures are 3,604,343 characters, the same 3.6 MB P1 used.

| Fixture | Build | Typing → next frame, median / p95 (n=120) | Last key → save issued, median (n=8) | Markdown derivation | Recovery capture, median / max (n=9) | Capture size (chars) | Start-up, plain / with a capture to apply (median of 3) |
|---|---|---|---|---|---|---|---|
| 4,000 | ee8adda | 9.0 / 16.3 ms | 262 ms | 0.4 ms | 0.8 / 1.3 ms | 4,561 | 391 / 416 ms |
| 4,000 | P2F | 8.9 / 16.7 | 254 | 0.4 | 0.6 / 1.1 | 4,622 | 345 / 459 |
| 60,000 | ee8adda | 9.2 / 17.0 | 261 | 1.8 | 2.2 / 2.9 | 60,887 | 358 / 441 |
| 60,000 | P2F | 9.7 / 16.6 | 262 | 1.8 | 2.6 / 3.9 | 60,948 | 433 / 509 |
| 200,000 | ee8adda | 8.9 / 16.9 | 265 | 5.2 | 6.0 / 11.6 | 201,725 | 448 / 459 |
| 200,000 | P2F | 9.5 / 16.6 | 266 | 5.2 | 10.4 / 11.6 | 201,786 | 489 / 596 |
| 1 picture | ee8adda | 9.1 / 16.0 | 272 | 13.6 | 16.4 / 19.9 | 1,204,664 | 382 / 530 |
| 1 picture | P2F | 9.5 / 17.1 | 272 | 12.8 | 16.4 / 21.5 | 1,204,725 | 400 / 554 |
| 3 pictures (P1) | ee8adda | 9.2 / 17.4 | 311 | 37.2 | 51.1 / 74.9 | 3,604,870 | 567 / 831 |
| 3 pictures (P1) | P2F | 8.7 / 16.4 | 305 | 37.8 | 54.9 / 67.3 | 3,604,931 | 539 / 698 |

**Against the engineering targets** (comparison targets, not guarantees):

| Target | Result |
|---|---|
| Typing median within 2 ms of baseline | met at every size |
| p95 ≤ 20 ms at 200,000 characters | 16.6 ms |
| Save preparation ≤ 25 ms at 200,000 characters (last key → save issued, minus the 250 ms wait) | about 16 ms |
| Recovery capture ≤ 15 ms at 200,000 characters | 10.4 ms median, 11.6 ms max |

The 3-picture capture, about 55 ms, is above any of these targets. It happens once, when the page is hidden or left, never while typing, and is the same as `ee8adda`.

**Other measurements:**

| Measurement | Result |
|---|---|
| Write frequency (`typing-frequency.mjs`, 12 s of typing, a character every ~110 ms) | both builds: **5 writes**, every 2.11–2.12 s; no keystroke waited more than 2.01 s for a write. P1: 0 writes until typing stopped. |
| Parsing a 3.6 M capture | about 1 ms |
| Removing it | under 1 ms |
| Lineage and revision processing | not separately measurable: a token and a few array operations per save |
| Storage overhead | none in steady state: one capture per dirty note, as before. Transiently, a replacement holds two captures, or uses the set-aside step near the quota (section D). |

**Start-up** varies by ±100 ms between runs. Applying a capture adds about 50–160 ms (one conditional transaction, plus reading and parsing). No optimization was needed, and none was made.

## M. Existing functionality

**Unchanged:**
- save scheduling: 250 ms and 2 s, measured;
- the retry schedule and exhaustion (P2 tests J);
- save-status truthfulness (A, B, J);
- Canvas scheduling and retry: no Canvas file changed except one tldraw option, which removes an accidental shape.

**Shared queue.** A superseded write is an acknowledgement, not a failure: it clears nothing of the Canvas's, and never blocks other saves.

**Transitions:** board switching and export include the latest writing (P2 L). Note switching, deletion and creation keep their flush-and-await paths. The full Chromium suite exercised:
- layout application;
- hide and show;
- focus;
- full screen;
- Canvas and Editor mode;
- duplication;
- sharing.

**Archives.** The export picks note fields explicitly, so `revision` and `recoveredFrom` never enter an archive. Import strips both and issues a new revision (unit-tested). Writer, capture and coordination state live only in `localStorage`. The archive format stays 3. Composition-preserving sharing is unchanged.

**Canvas safety and capture-first containment:** untouched.

**Editor behaviour:** editor undo and redo, and canvas undo, are tested.

## N. Final regression results

All results below cover the **final P2F tree** (the P2F commit's content), unless marked otherwise.

| Check | Result |
|---|---|
| TypeScript (`tsc -b`) | clean |
| Vitest | 89 files, **929 of 929** passed |
| Script tests | 13 of 13 |
| New and changed browser tests, Chromium: durability (30), hidden page (1), keyboard and focus (12) | **43 of 43** on the development server, and **43 of 43** against the production build. With `word-graph.spec.ts` (16): **59 of 59**, run after the last test change. |
| Complete Chromium suite | 518 tests in 29.8 min: **504 passed, 13 failed, 1 skipped**. The 13 failures are exactly the known baseline set (below); no intermittent failures this run. Run on the final production source. Two later test-only changes were re-run in the 59-test run above: the durability spec's B assertion and its deletion poll (section K). |
| Firefox | final full run, 43 tests: **41 passed, 2 skipped** (the Chromium-only freeze and raw-protocol hidden-page tests), 0 failed |
| WebKit | final full run, 43 tests: **40 passed, 2 skipped, 1 failed**. The failure was B's new sanity threshold ("more than 20 labels"): WebKit typed only 16 characters in 10 s. The threshold was corrected to "more than 5", and B then passed 2 of 2 in both browsers and in Chromium. |
| Production build | passed (only the existing chunk-size warning) |
| Production lifecycle (durability and hidden-page specs against `vite preview`) | **43 of 43** (`vite preview` on the test port, serving the built bundle) |
| Production bundle | none of `__noteFault`, `__notePuts`, `__holdNoteSaves`, `__lifecycle`, `p1trace`, `__p1fail` or `__presentation`. `__spike` is present: the known separate release-hygiene item, not addressed here. |

**Mutation checks.** Each was injected temporarily, the tests were run, and the source was restored; no `.bak` files remain.

| Mutation | Caught by |
|---|---|
| M1 one mutable key per writer and note | unit races; browser P2F H |
| M2 conflict state written into the capture (as P2 did) | unit Race B; browser F |
| M3 no guard against the recovered lineage's older save | unit Race E. **Not by browser P2F E, by design**: in the app the flush on hide already prevents the sequence (section C). |
| M4 recovery does not record its origin | unit Race E (browser as M3) |
| M5 no capture when hidden | browser hidden-page (genuine hiding) |
| M6 link scan past the end and no tool boundary | browser keyboard tests |
| M6b link scan past the end only | browser keyboard tests, through the page-error assertion. The boundary alone keeps the note. |
| M7 canvas double-click text shape | browser keyboard test; `word-graph.spec.ts:274` |
| M8 refused restore not kept for retrieval | unit; browser failed-restore |
| M9 no revalidation inside the retry's transaction | unit barrier test (added after the first round missed it) |
| M10 deletion does not disclose | browser deletion |
| M10b deletion discards past its boundary | browser deletion (after its late capture was corrected to the same note) |

**Final failure classification:**

| Tests | Failed assertion | Reproducible | Fails at baseline | Changed by P2F | Kind | Blocks P2F |
|---|---|---|---|---|---|---|
| `music-discovery.spec.ts` × 11 | Spotify panel states (external Spotify integration) | yes | yes (the 13 known since Stage 2) | no | outside Writing | no |
| `editor-mode-zoom.spec.ts:178` | focus-view entry in the Music and Images menus | yes | yes | no | outside Writing | no |
| `toolbar-menu-columns.spec.ts:59` | toolbar menu column layout | yes | yes | no | outside Writing | no |

P2's earlier extra failures did not recur in this run:
- **`word-graph.spec.ts:274`:** fixed at its cause, section G.
- **D:** P2's test-timing fix.
- **`moment-view:307`, `notes-editor:295` and `toolbar-menu-columns:119`:** intermittent at the baseline too.

## O. Decisions made without explicit guidance

| # | Decision | Why | Alternatives | Outcome and consequences | Owner approval |
|---|---|---|---|---|---|
| 1 | **Immutable capture keys**, with state in a separate key | only identity per capture makes removal by another page safe without coordination | ownership-restricted mutable records (the starting page could never clean up); Web Locks | v2 records. Slightly more keys; a replacement briefly needs both, handled by the set-aside step. | not required |
| 2 | **A lineage guard, and no liveness detection** | liveness is unknowable for frozen or cached pages; the guard makes recovery of a live writer safe anyway | Web Locks (hurts back-forward caching, and a frozen holder cannot answer); deferring every interim copy (reduces ordinary recovery) | ordinary recovery keeps working. An optional `Note.recoveredFrom` field, local only. | not required |
| 3 | **Set-aside replacement near the quota** | parity with P2's in-place replacement for very large notes (measured) | refuse (loses the latest of very large notes) | the earlier capture is briefly absent within one synchronous task, and is put back if the new one fails | not required |
| 4 | **"Try again" reloads the page** | the only safe point to put writing back is before any note is open for editing | an in-session apply under an open editor (its next save would overwrite the recovered writing) | the person's own unsaved writing is copied as the page leaves, as usual | advisable to confirm the interaction |
| 5 | **Discard compares the text shown** | correct for both v2 and v1 captures | key-only removal | a changed or missing copy is reported, not removed | not required |
| 6 | **Disclosure counts captures from any other page**, settled or not | the person has not got any of that writing back | only conflict-marked captures | a live tab's pending copy is also disclosed | not required |
| 7 | **`capturedOn` replaces `final`**, and is not promoted at `pagehide` | recovery never depended on it; promotion meant reserializing the whole note | rewrite at `pagehide` | coherent: each capture records its own event | not required |
| 8 | **The tldraw double-click text option turned off** | it caused the focus defect | intercept double-clicks on titles only | no text shape can be created by double-click (the app holds only panels) | not required |
| 9 | **The tool boundary hides a failing tool** silently | the note matters more than the toolbar | an error message | a tool can vanish until the editor remounts | not required |
| 10 | **Browser binaries fetched with `curl`** from Playwright's official CDN | Node's downloader timed out on all mirrors | none within the authorization | identical archives and install markers | not required |

## P. P3 handoff

**Verified for possible Canvas reuse:**
- immutable per-capture keys with separate state;
- per-lineage supersession;
- the set-aside replacement;
- conditional apply in one transaction, re-deciding inside it;
- an origin stamp refusing a recovered lineage's older saves;
- startup-only application, before anything is editable;
- the failed-restore, retrieval and informed-deletion patterns;
- the raw-protocol Chromium harness for genuine hidden pages.

**Writing-specific, not to copy directly:**
- the Markdown representation;
- one note per capture. A board is many shapes, and its document and presentation recovery must stay a coherent pair;
- the Recovered writing dialog's text model.

**Canvas questions remaining:**
- the 300 ms debounce and its loss window;
- the `pagehide` IndexedDB write. Chromium never commits it; WebKit does (newly found);
- the size of a synchronous board snapshot against the quota. Pictures are assets there, not data URLs, so they need measuring;
- whether the Canvas save queue also coalesces and flushes on hide, as Writing's does, which prevents Race E in practice;
- shared revision and acknowledgement semantics. The revision token, lineage and generation model transfers; the guard needs a per-board equivalent.

**Browser limitations carried forward:**
- Safari not run;
- no genuine back-forward cache restoration with pending work;
- no browser-managed discard.

## Q. Final determinations

1. **P2F implementation status:** complete. Every acceptance criterion in Part Q was implemented and tested.
2. **Final P2 technical acceptance:** accepted, with bounded limitations:
   - Safari;
   - back-forward cache restoration with pending writing;
   - browser-managed discarding;
   - a capture larger than the remaining quota at `pagehide`.
3. **Recovery concurrency safety:** the races reproduced against `ee8adda` are corrected and permanently tested, and the remaining interleavings are ruled out with evidence.
4. **Editor interaction safety:** both defects are fixed at their real causes, with regression tests. The word-graph workflow works without waiting for Saved.
5. **Lifecycle durability verification:**
   - verified in Chromium, on development and production: reload, navigation, close, genuine hidden pages, renderer crash;
   - the same lifecycle specs pass in Firefox and WebKit;
   - back-forward cache restoration with pending writing, and tab discarding, are unverified.
6. **Cross-browser verification:** Firefox and Playwright WebKit pass, with documented WebKit lifecycle differences. Not Safari.
7. **Performance:** at baseline; the targets are met where defined.
8. **P3 readiness:** ready (section P). No Canvas durability work was done.
9. **Overall application production-release readiness:** not determined by this exercise. The Writing work is ready. Release hygiene outside Writing (the production `window.__spike` handle, the 13 known failing browser tests) remains separate.

## Answers to the required architecture questions

1. **Can another tab remove a recovery capture after its content has changed?** No. A v2 capture is never rewritten, so a key read is the content read. A P2 (v1) copy is compared before a dialog discard.
2. **Can stale conflict metadata overwrite newer writing?** No. The state is written under the capture's own state key, never into a capture.
3. **How is a capture identified?** By `<noteId>:<writerId>:<captureId>` in its key, plus its lineage and generation.
4. **Which operations can remove a capture?**
   - its writer, after a covering save or its own replacement;
   - start-up recovery: after applying it, or proving it redundant or superseded, always by exact key;
   - an informed deletion, for the keys it disclosed;
   - the dialog's Discard, for the capture shown.
5. **How is supersession made safe?** Only within one (writer, lineage), where generations are ordered, and always by exact key. A writer writes its new capture before removing its old one.
6. **How are P2 records handled?** Read as legacy captures, applied when safe, kept with their recorded conflict, never rewritten or migrated.
7. **Can a live originating page issue an older write after recovery?** At the storage level, yes (Race E). In the app, the flush on hide and IndexedDB serialization prevent it (section C).
8. **How is it prevented or made harmless?** The `recoveredFrom` stamp: such a write is refused in its transaction, and acknowledged as superseded.
9. **How are active, hidden, terminated and cached writers distinguished?** They are not, deliberately. The browser cannot reliably tell them apart, and the guard makes the distinction unnecessary for safety.
10. **Does recovery require writer coordination?** No.
11. **What does coordination guarantee?** None is used. The guarantees come from immutable identities and conditional transactions.
12. **How are lifecycle metadata changes handled with an unchanged generation?** Nothing is rewritten. `capturedOn` describes the capture's own event, and recovery never depends on it.
13. **Can an interim copy become inaccessible?** No:
    - it is applied when safe, or kept as a conflict and listed;
    - a failed restore is listed now;
    - only its own writer's later capture or covering save, or proof of redundancy, removes it.
14. **What if the originating tab is discarded while hidden?** Its hidden capture already holds the latest writing. Verified with a renderer crash after a genuine hidden transition; real discarding is not automatable.
15. **Does automatic recovery still occur on ordinary reload?** Yes: 12 of 12 in the matrix, development and production.
16. **Can recovery fail while the copy remains accessible?** Yes. It is kept as `restore-failed`, announced, and listed in the same session.
17. **How is a retry conditional?** It is a fresh start-up run: the note is re-read, the plan redone, and the decision repeated inside the transaction.
18. **Can deletion discard unresolved writing without informing the user?** Not through the note or board deletion confirmations. The agent command surface has no confirmation, and uses the captures present when it starts.
19. **What happens to a capture created after the deletion boundary?** It is kept and offered as `deleted-note` or `deleted-board` writing; nothing is recreated.
20. **Why did empty-note keys reach the Canvas?** They did not. A double-click below the writing crashed the Writing toolbar (an out-of-range link scan), which unmounted the panel's content. The next Backspace, with focus on the page, deleted the selected panel.
21. **How is that prevented?** The scan is bounded, and every editor tool is contained by an error boundary.
22. **What caused save completion to steal focus?** Nothing in saving. Two quick clicks on a title created a tldraw text shape in editing mode, which took focus.
23. **Why is deliberate focus preserved?** Only tldraw's create-text-on-double-click was turned off. The app's own focus calls (opening a note, the editor tools) are unchanged.
24. **Does the word-graph workflow work without waiting for Saved?** Yes. The test is restored to `d2185bd` and passes, and a separate deterministic test completes a save between selection and Delete.
25. **Was hidden-page capture verified without `pagehide`?** Yes. Genuine `visibilitychange: hidden`, no `pagehide`, in a directly started Chromium.
26. **Was back-forward cache restoration with unsaved writing verified?** No (section J). A freeze-and-resume test and a manual procedure stand in.
27. **What was verified in Firefox and WebKit?** The durability spec (lifecycle matrix, recovery, conflicts, tabs, deletion, retries, quota, P2F scenarios except the freeze test) and the keyboard and focus spec (section K).
28. **What are the recovery costs for the P1 picture fixture?**
    - capture: about 55 ms median, 67 ms max, 3.6 M characters;
    - parse: about 1 ms;
    - applying it at start-up: about 160 ms;
    - replacement near the quota succeeds through the set-aside step.
29. **Does the correction increase storage materially?** Not in steady state. Transiently by one capture during replacement, absorbed by the set-aside step near the quota.
30. **Which Writing limitations remain?**
    - crash loss within the save window (≤ about 300 ms after a pause, ≤ about 2 s while typing);
    - a capture larger than the remaining quota (warned only while the page is alive);
    - Safari, back-forward cache restoration with pending writing, and tab discarding unverified;
    - last-writer-wins between live tabs.
31. **Which mechanisms are safe to consider for P3?** Those in section P.
32. **Is another Writing architecture assessment necessary?** No.
