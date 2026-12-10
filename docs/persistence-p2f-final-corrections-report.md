# Persistence P2F: final Writing corrections

## Starting checkpoint

| Item | Value |
|---|---|
| Starting commit | `4a7b3668a653b3bf674f301a3fcd80b1d4a708b2` (P2F, "harden writing recovery concurrency and editor interactions"). Every earlier checkpoint is in the ancestry, verified: `99e3586` `d0dd7b9` `477d3ed` `93394963` `9907387` `619e4ba` `e8e1bb6` `b7dbf1c` `5580a9f` `c0cd789` `7340fb5` `d408e82` `45af5c8` `3e9ab7d` `d2185bd` `ee8adda` |
| Branch / worktree | `feature/canvas-layout-presets` / `C:\local-dev\my-states-canvas-layout-presets`. Clean at the start. |
| Original worktree | `C:\local-dev\music-images-canvas`: only its own unrelated `src/styles/images.css` and submodule changes, untouched |
| Versions | tldraw 3.15.6; Milkdown 7.22.1; React 18.3; idb 8.0.3; Playwright 1.63 (Chromium, Firefox 155.0, WebKit 26.6) |
| Formats | IndexedDB version 3; board archive format 3; Canvas local presentation recovery version 1; Writing recovery records version 2, with version 1 still read |
| Changed | none of these |

**Files changed:**
- `src/noteRecovery.ts`
- `src/RecoveredWriting.tsx`
- `src/noteRecovery.test.ts`
- `browser-tests/writing-durability.spec.ts`
- this report

## 1. Recovery capture replacement near the quota

**The P2F mechanism.** `replaceRecoveryCopy` wrote the new capture. If the browser refused it, it:
1. read the previous capture;
2. removed it;
3. wrote the new one again;
4. if that failed too, wrote the previous one back.

**Reproduced** (`docs/diagnostics/persistence-p3a/setaside-4a7b366.txt`), against the real function with a quota-enforcing `Storage` stub. This is a stub, not a cross-process browser experiment:
- **Another page takes the freed space.** After the previous capture is removed, another page writes 2,500 characters. The retry fails, and so does the put-back, so **no capture remains**.
- **The page ends at that moment.** Simulated by an exception right after the removal: **no capture remains**.

A single synchronous JavaScript task gives no isolation against other processes, or against the renderer ending.

**Correction.** The set-aside is removed:
- The new capture is written first, under its own key.
- Only once it is stored is the page's previous capture removed.
- If the browser refuses the new capture, **nothing is removed**, and the function returns "not stored". The caller then:
  - warns while the page is still there: "Your latest writing could not be copied for recovery in this browser, so leaving the page now could lose it. It is still being saved normally.";
  - keeps the earlier capture, which still describes only the generation it holds and is never presented as the latest;
  - continues the ordinary IndexedDB save path unchanged.
- If removing the previous capture fails after the new one is stored, both remain. The next start-up removes the earlier one as superseded within its lineage (P2F).

**Trade-off for very large notes (accepted by the owner).** A capture can only replace a previous one if both fit at once. For P1's 3.6-million-character picture note, about 7.2 million characters exceeds the roughly 5 million-character `localStorage` quota measured in Chromium. So while an earlier capture of that note is still held, a newer capture is refused:
- the earlier capture stays;
- the person is warned while the page is alive;
- the ordinary save, which usually commits within about 300 ms, remains the protection.

The earlier capture is held only until the next save commits, so this matters only when saving is itself failing or the page ends within the save window.

**Tests:**

| Test | Covers |
|---|---|
| unit "P3A: replacing a capture never puts the earlier one at risk" | the new capture is stored and the previous removed, five times in a row, leaving exactly one |
| same | refused because both do not fit: **no removal at all** (removal count unchanged), the previous capture byte-identical, an unrelated capture kept |
| same | refused after another page took space: the previous capture is kept |
| same | removing the previous capture fails after the new one is stored: both remain, and start-up applies the later and removes the earlier |
| browser "P3A quota" (real Chromium `localStorage` quota) | held saves; a hidden capture; the origin's `localStorage` then filled; more writing; hidden again. The warning shows, the earlier capture is unchanged, character for character, and is still the only one. Once note writes are accepted, the next edit commits all the writing, and the earlier capture is removed. |
| mutation W1 (set-aside restored) | caught by the unit test |
| startup handling of superseded captures | P2F's supersession tests, kept |

## 2. Protecting "Try again"

**Before.** Try again reloaded immediately. Unsaved writing then depended on the lifecycle copy alone, and a pending Canvas change on the `pagehide` write, which Chromium does not commit.

**Now** (`RecoveredWriting.tsx`), Try again:
1. Runs the app's existing awaited flush (`boards.flush`, the same one board switching uses). It flushes every Writing note through its ordinary queue and captures the Canvas through its ordinary queue; no new save path.
2. Checks the board's combined save status. The page reloads **only** when it reads "saved": every applicable write committed, and nothing pending or failed.
3. If an edit appeared while the flush ran ("pending"), flushes again. This is bounded: three attempts.
4. If any write failed, or still is failing (a deleted note or board: "failed"), or the flush throws, does **not** reload. It says: "Your current work could not be saved first, so the page was not reloaded. Nothing was lost: your writing is still here and the recovered copy is kept. Use Retry save, then Try again."

The button reads "Saving your work…" while preparing. The interface is never blocked beyond those bounded attempts. The startup recovery that follows the reload is unchanged: it re-reads the note and decides again inside the conditional transaction.

**Tests** (browser, Chromium, genuine typing). "Reloaded" is detected by a marker on the page's `window`.

| Case | Result |
|---|---|
| Recent unsaved writing and a pending Canvas move (`panel.move`), then Try again at once | reloaded; both **committed before the reload** (the note in IndexedDB, the panel's stored `x`). The note had changed since the copy was made, so the copy is kept as a conflict, not applied. |
| Ordinary note save failing (quota) | **not reloaded**; the message shows; Try again is enabled again; the writing is still in the editor; the copy is kept |
| An edit landing while the flush is in progress (each note transaction held open by extra reads; the edit made through the command surface, because the dialog covers the page) | reloaded, with the edit committed |
| The restore refused again after the reload | the copy is kept and announced again |
| No current unsaved work | P2F "failed restore": reloads and restores |
| A competing revision committed | covered by the first case, and by P2F's unit tests |
| Note deleted before the retry | P2F unit "the retry decides again" |

Mutations:
- **W2**, a plain reload: caught by the first and second tests.
- **W3**, reloading without the re-check: caught by the third.

Firefox and WebKit results are in section 5.

## 3. What the recovery stamp (`recoveredFrom`) guarantees

**Lifetime, from the source:**
- **Created** only by `applyRecoveredNote`, with `{ writerId, lineageId, generation }` of the capture it applied.
- **Replaced** by a later recovery's stamp. A later recovery of the same lineage stamps its own, higher generation.
- **Cleared** by every ordinary `updateNoteRecord` that is written, whoever writes it: the same lineage's newer save, another lineage of the same page, another page, or the origin-less rename path (`withNameAsFirstLine`).
- **Never exported.** Import strips it.

**Storage-level sequences** (unit tests, real fake-indexeddb transactions; "P3A: what the recovery stamp … guarantees"):

| Sequence | Outcome |
|---|---|
| A: generation 7 of lineage L1 recovered; then L1's generation 5 (or 7) saved | **refused as superseded**; the note keeps generation 7 |
| B: then L1's generation 8 saved | **written**, and the stamp is cleared |
| C: writer B's ordinary save, then L1's generation 5 | B's save clears the stamp, and generation 5 is then **written** (last writer wins) |
| D: L1's generation 8, then L1's generation 5 | after the stamp is cleared, generation 5 is **written** |
| E: the note reopened (lineage L2, generation 1) | **written**: lineages are never compared |
| A later recovery of L1 at generation 9 | the stamp becomes 9; L1's generation 8 is refused |

**Application reachability.** C and D need an older save of a lineage to run *after* a newer one. The Writing runtime cannot do that:
- each panel and note has one queue key (`<panel>:<note>`);
- the queue runs one write at a time, in order;
- a newer capture replaces an older one still pending;
- a write already in flight completes, and IndexedDB serializes it, before anything after it;
- hiding the page flushes, which captures the newest writing (P2F, browser "P2F E", including a frozen and resumed page);
- two Writing panels cannot show one note (`noteOpenElsewhere`), so a note has one queue key per page;
- reopening a note (E) first awaits the flush of the old lineage, and a failed flush stops the reopening.

C, where another tab's save is overwritten by a live tab's later save, is the approved ordinary last-writer-wins policy.

**Guarantee, stated exactly.** While the stamp is present, the recovered lineage's older or equal saves are refused. The stamp lasts until the next ordinary save of that note by anyone. After that there is **no** storage-level protection against an older save of that lineage. The protection that remains is the runtime's ordering above, verified in the application, not by storage. No reachable recovery-induced loss was found, so no further change was made.

**For Canvas (P3).** `recoveredFrom` **cannot be reused for Canvas unchanged**. Its sufficiency rests on Writing's queue key, coalescing, flush-on-hide, and one-panel-per-note rule, and on `updateNoteRecord` being the only ordinary writer. Canvas has its own queue key (`document:<boardId>`), its own capture timing, other writers of the same record (name, theme), and its own retry behaviour. Each would have to be established for Canvas separately (P3A assessment, section J).

## 4. Legacy (version 1) recovery records

No development server or page from P2 was running: every test server port was checked and found closed. Version-1 records remain readable, are applied when safe, keep their recorded conflict, and are never rewritten (P2F unit test, retained and passing). Concurrent use of arbitrary application versions is not claimed to be supported.

## 5. Verification (final Writing source and tests)

| Check | Result |
|---|---|
| TypeScript (`tsc -b`) | clean |
| Vitest | 89 files, **935 of 935** |
| Script tests | 13 of 13 |
| Complete Chromium suite | 523 tests: **509 passed, 13 failed, 1 skipped**. The 13 are exactly the known baseline set below. Run on the final production source; only test-file changes (K and R3, below) came after it, and those were re-run in all three browsers. |
| Firefox (durability, keyboard and focus, hidden-page specs) | 48 tests: **46 passed, 2 skipped** (Chromium-only) |
| WebKit (same) | 48 tests: **45 passed, 2 skipped, 1 failed**. The failure was the two-minute test timeout in "P2F deletion"; on its own that test then passed **3 of 3** in WebKit. |
| Production build | passed; no test hooks in the bundle |
| Production Writing tests (`vite preview`) | **48 of 48** (durability, hidden-page, keyboard and focus) |
| Large picture-note quota probe (production) | 3.6 M-character picture note: the first capture is stored (3,600,737 characters). The second, made while the first was still held, is **refused**: the first is kept, unchanged, and the warning shown. This is the approved trade-off (section 1). |
| Mutations W1, W2, W3 | all caught (W3 after R3 was made deterministic, below) |

**Test adjustments made during this verification** (harness only; production unchanged):
- **K:** held its save until the warning had shown. WebKit's slow automated typing had let a single held save fail and succeed before the page was hidden.
- **R3**, "an edit while preparing":
  - now holds the preparation's write open until the test releases it, so the edit provably lands mid-preparation in every browser;
  - releases the write in the same moment as the edit, so the edit is still waiting for its 250 ms save when the flush returns;
  - asserts the label read "Saved" when the page was left. Without this check, a reload that came too early was masked: the write started at `pagehide` sometimes committed, and the next start then found nothing to recover.
- The machine was under memory pressure throughout (about 1.3 GB free of 16 GB), and timeouts under that load are classified as such.

Known baseline Chromium failures (unchanged, outside Writing): 11 Music-discovery tests, `editor-mode-zoom.spec.ts:178`, `toolbar-menu-columns.spec.ts:59`.

## 6. Accepted limitations (unchanged unless stated)

- **Reduced recovery coverage for very large notes near the quota** (new, by owner policy). An earlier capture is kept rather than risked; the person is warned while the page is alive.
- **The `recoveredFrom` guard lasts only while its stamp is present**; beyond that, ordering is the runtime's (section 3).
- **Ordinary cross-tab saves stay last-writer-wins.**
- **Browsers:** Safari not run (Playwright WebKit is not Safari); back-forward cache restoration with pending writing, browser-managed tab discarding, whole-browser termination, operating-system shutdown and power loss are unverified.
- **The production `window.__spike` handle** is a separate release-hygiene item.

## 7. Determination

**Writing durability accepted and formally closed**, with the accepted limitations in section 6.
