# Persistence P1: Writing durability and recovery assessment

## A. Executive summary

**Writing loss was reproduced, deterministically, with genuine editor input.**

- A Writing edit is saved to IndexedDB **500 ms after the last keystroke** (a debounce that restarts on every keystroke). Until that write commits, the edit exists only in memory.
- If the page ends in that window by **reload, navigation away, tab closure or a renderer crash**, the final edit is lost. Across 72 runs, none of 54 runs ending within 440 ms of the last keystroke kept the edit. All 18 runs at 550 ms or later kept it. The edit becomes durable about **510 ms** after the last keystroke.
- A normal debounced write has a fixed cost: it is issued at about 500 ms (503 ms for a short note, 522 ms for a 200,000-character note), and the IndexedDB transaction completes 7 to 11 ms later.
- **The existing lifecycle flush does not help.** On `pagehide` the app does start a note write: the `db.put` call is **issued** 1 to 3 ms later in every run, but the transaction is **never committed** (the record never reaches storage): not on reload, not on navigation, not on tab close. The earlier Step 6C result that "tab closure preserves Writing" was an artifact of how that diagnostic reopened the app (section G.4).
- There is **no maximum unsaved interval**. In a 12 s typing session with pauses under 500 ms, no write happened at all, and nothing was stored until typing paused.
- **Application-controlled operations are safe.** Switching boards, sharing, exporting, hiding or showing a panel, full screen, Canvas and Editor mode, and applying a layout never lost the edit (21 of 21 first runs, then 14 of 14 with write timing). Board switching, sharing and export flush the note first and wait for it to commit. The other transitions leave the editor mounted and rely on the ordinary debounce.
- **Sharing and export include the latest edit** (10 of 10 archives).
- **Not a storage defect.** IndexedDB writes complete in 7 to 21 ms. Initialization never overwrote a record (0 of 72 reopen runs changed the stored note).
- **Secondary findings:**
  - A failed note write shows "Not saved" correctly, but is **not retried until the next edit**. It is lost on reload.
  - The label reads "Saved in this browser" while an edit sits in the debounce.
  - Across tabs, notes are last-writer-wins whole-record writes. A stale tab can **resurrect a deleted note** and can **write a note for a deleted board**.

**Recommended solution (to specify P2):** a combination of two small mechanisms.

1. A **synchronous exit snapshot** of the latest note content in `localStorage` at `pagehide` and `visibilitychange` (hidden), recovered on the next load only when it is provably newer than the committed note.
2. A **shorter debounce with a hard cap** on the unsaved interval, about 250 ms and at most 2 s while typing continuously.

A prototype snapshot survived all 27 reload, navigation and tab-close runs, where the IndexedDB write survived none. (Limited verification: the prototype was an init script that wrote the editor's plain text to `localStorage` at `pagehide`. It showed that a synchronous write at that moment survives the ending. It did not exercise Markdown fidelity, recovery, conflicts, tabs or the quota; those were first verified in P2.) A debounce shortened to 0 or 100 ms moved the loss window exactly as predicted. An incremental journal, the Origin Private File System and a storage-engine replacement are not justified by the evidence.

**Remaining uncertainty:**
- The browser-internal reason a `pagehide` IndexedDB write does not commit is observed, not isolated.
- The back-forward cache cannot be exercised in Playwright's Chromium.
- Only Chromium was tested.
- Operating-system and power failure were not exercised.

**Conclusion:** P1 assessment complete with explicitly identified decisions required before P2 (section P).

## B. Repository and baseline

| Item | Value |
|---|---|
| Branch / worktree | `feature/canvas-layout-presets`, `C:\local-dev\my-states-canvas-layout-presets` |
| Starting commit | `d2185bd`, "remember the picker ratio, shrink square layouts, fix panel heading size" (the Stage 2D owner-review refinements, committed at the start of this exercise) |
| Final commit | `d2185bd`: no production source was committed or left changed |
| Ancestry | `9907387`, `619e4ba`, `e8e1bb6`, `b7dbf1c`, `5580a9f`, `c0cd789`, `7340fb5`, `d408e82`, `45af5c8` and `3e9ab7d` are all ancestors |
| Working tree | Untracked only: `docs/diagnostics/` (including the new `persistence-p1/`), the Stage 1 assessments, this report |
| Dependencies | `@milkdown/core` 7.22.1 (commonmark, gfm presets 7.22.1), `prosemirror-state` 1.4.4, `prosemirror-view` 1.44.0, `prosemirror-model` 1.25.13, `tldraw` 3.15.6, `react` 18.3.1, `idb` 8.0.3, `vite` 5.4.21, `@playwright/test` 1.63.0 with Chromium 153.0.8010.12 |
| Formats | IndexedDB version 3 (`storage.ts` `DB_VERSION`), archive format 3 (`boardArchive.ts`), local recovery version 1 (`presentationRecovery.ts`); all unchanged |
| Original worktree | `C:\local-dev\music-images-canvas` was checked read-only: ` m .worktrees/feature-user-auth`, ` M src/styles/images.css`, as before |

**Retained diagnostics:** `docs/diagnostics/persistence-p1/`. This holds the scripts, `harness.mjs` and the per-experiment JSON-lines results in `results/`, all with synthetic text only. Earlier diagnostics (Stage 1 and 2) are preserved.

## C. Current Writing architecture

### C.1 Data path (verified by source reading and by timestamped traces)

```
keystroke
 → ProseMirror transaction (view.update)
 → NOTES_CHANGE_REPORTER plugin (NotesEditor.tsx, changeReporter): SYNCHRONOUS, same tick
      doc.toJSON() (+ word counts); no Markdown
 → NotesPanel onChange (NotesPanel.tsx:361-373)
 → useNotesState.setActiveNoteDocument (notesState.ts:365-374)
      state.activeNote = {...note, document}; state.markdownStale = true   ← AUTHORITATIVE app state (module-level runtime map, not React)
      scheduleSave(panelId)
 → scheduleSave (notesState.ts:233-241): dirty = true; clearTimeout; setTimeout(..., 500)   ← pure debounce, restarts every keystroke
        ...500 ms with no keystroke...
 → persistPanelNote (notesState.ts:126-140)
      settleMarkdown: editor.handle.getMarkdown()  (synchronous serialization)
      saveQueue.enqueue(`${panelId}:${noteId}`, write)   ← write closes over an immutable snapshot
 → SaveQueue.drain → persistNoteSnapshot → saveNote (storage.ts:619-622)
      await dbPromise; db.put('notes', note)   (idb: resolves when the TRANSACTION completes)
 → IndexedDB 'complete'   → dirty = false only if the saved snapshot is still the current one
```

Sequence at a lifecycle event (observed):

```
t=0      last keystroke (input event)
t≈+120   page leaves: beforeunload → pagehide
          └ App.tsx:532 saveWhenLeaving → boards.flush (AppState.tsx:269)
             ├ notes.flush(): clear timer → settleMarkdown → enqueue → db.put issued ~1-3 ms after pagehide
             └ board flush (canvas capture first, then its read-modify-write)
        visibilitychange(hidden) → unload → document destroyed
        the issued put never completes (never in storage; 0 of 54)
```

### C.2 Ownership, serialization and scheduling

| Stage | Source | Representation | Sync/async | Timer | Can it be discarded? | Owner |
|---|---|---|---|---|---|---|
| Editor transaction | `NotesEditor.tsx` (Milkdown 7.22.1 on ProseMirror) | ProseMirror doc | sync | none | no (the view holds it) | the mounted editor |
| Change report | `changeReporter` plugin, `NotesEditor.tsx` | doc JSON, counts | **sync, same tick as the edit** | **none** (comment in source: Milkdown's own 200 ms listener "cancels on destroy, which is exactly that hole") | no | plugin view |
| App note state | `notesState.ts` runtime map (`getNotesPanelRuntimeState`) | note + `document`, `markdownStale` | sync | none | survives editor unmount | module-level map |
| Markdown | `settleMarkdown` | string | sync serialization, on demand | none | derived again if lost | whoever asks |
| Save scheduling | `scheduleSave` | flag + timer | async | **500 ms trailing debounce, no maximum** | the timer is cancelled by `flush` and by note deletion | `useNotesState` |
| Queue | `saveQueue.ts` | closure over an immutable `Note` | async | none | failed writes stay pending | `SaveQueue` |
| Storage | `storage.ts:619` `saveNote` | one `put` of the whole note | async | none | n/a | IndexedDB |

**Answers to the authoritative-state questions:**
1. A ProseMirror document is authoritative while the editor is mounted; every accepted transaction is reported in the same tick to application state (`state.activeNote.document`). Verified: after 12 s of continuous typing no write happened, yet a pagehide flush saved everything typed.
2. The editor can display changes **not yet in IndexedDB** (a 500 ms window), but not changes absent from application state: the reporter is synchronous.
3. Markdown is serialized lazily, **only when something asks** (a save, share, export, unmount, `describe()`).
4. The editor is not destroyed with content only inside it: the cleanup calls `registerEditor(null)`, which settles the Markdown first (`notesState.ts:393-396`).
5. A stale React closure cannot save an older note: the persist path reads the runtime map, not render closures; `onChange` only passes `activeNote.id`.
6. A note belongs to one editor at a time: `noteOpenElsewhere` refuses a second panel (`notesState.ts:252-259`).

**Comment versus measurement:** the source says deriving the Markdown costs "around 80 ms" on a 20,000-word note. Measured here: 9.1 ms median (12.6 ms max) for a 200,000-character note, and 4.4 ms at 60,000. The comment is conservative on this machine.

### C.3 SaveQueue (read in full)

- **Keys:** `${panelId}:${noteId}`. A newer enqueue for the same key **replaces** the pending job (`pending.set`), so a retry always carries the newest snapshot (verified: failure experiments, E.1).
- **Jobs hold immutable snapshots** (the `note` object captured in `persistPanelNote`); nothing reads live state later.
- **Order:** insertion order; if a key is replaced while its older write runs, the newer write runs after it (`drain` re-checks `pending.get(key) === write`). An older write cannot finish after a newer one in the same tab.
- **Failure:** the job stays pending, `onError` is called, `setBusy(false)`. **Nothing retries it** until the next `enqueue` or `flush`.
- **`flush`** loops `start()` until `pending` is empty: it waits for the **IndexedDB transaction** to complete, because `idb`'s write shortcut awaits `tx.done` (checked in `node_modules/idb/build/index.js`, `getMethod`).
- The queue distinguishes queued from in-flight from committed internally, but the **debounce stage before it is invisible** to it and to the save-status label.

### C.4 Writers of a note (Part 10)

| Writer | Trigger | Identity | Payload | Scheduling | Storage operation | Completion |
|---|---|---|---|---|---|---|
| `persistPanelNote` | debounce, `flush` | panel + note id | whole `Note` snapshot | 500 ms debounce, or immediate on flush | `saveNote` through `SaveQueue` | tx complete |
| `createNote` | UI/command | new id | blank/opened note | after `flush(panelId)` | `saveNote`, **not queued** | awaited |
| `load()` blank note | open a board with no notes | new id | empty note | on load | `saveNote(blank)` | awaited |
| `withNameAsFirstLine` | open a board (migration) | existing | adopted title or heading | on load | `saveNote` | awaited |
| `deleteNote` | UI/command | id | none | after `flush(panelId)` | `delete` by id only | awaited |
| duplicate/import | board operations | new ids | archive notes | inside a multi-store transaction (`storage.ts` ~553) | `put` | tx complete |
| delete board | board operation | board | none | one transaction (`storage.ts` 449-455) | `delete` | tx complete |

- Several independent writers can write the same record. Within a tab they are ordered by awaiting `flush` first.
- Every writer writes a **complete record built from a snapshot**. No write is partial. But every update is an unconditional `put` that does not check whether the note still exists, so a stale writer **can recreate a deleted note**, and write a note for a deleted board (demonstrated in I.2). *(Corrected after P2: an earlier wording here said no write was blind to a deleted note, which contradicted I.2.)*
- **Pictures in notes are embedded in the note** as data URLs, or as lasting addresses (`notePicture.ts`: up to 1.5 MB per picture, scaled down above that). There is **no separate asset write** for a note picture, so a note cannot reference an asset whose write was interrupted. The reverse (an orphaned asset) does not arise from this path. Board assets (the Images panel) are a different store and a different writer.

### C.5 IndexedDB

- Database `my-states`, version 3; the `notes` store has keyPath `id` and index `by-board-updated` on `[boardId, updatedAt]`.
- No transaction durability option and no `navigator.storage.persist()` call appears in the source (searched).
- Write success means **transaction completion** (the `idb` shortcut), not request success. Errors reject the promise; the queue keeps the write.

## D. Canvas persistence comparison

| Property | Writing | Canvas |
|---|---|---|
| Authoritative live representation | ProseMirror doc, mirrored synchronously into a runtime map | tldraw store |
| Change notification | synchronous reporter, same tick | tldraw store listener (`App.tsx` ~548), then `persist()` |
| Serialization | lazy (Markdown only at save, share, export) | snapshot captured at save (`captureBoardSave`), together with local presentation recovery |
| Debounce | **500 ms trailing, no maximum** | **300 ms trailing** (`App.tsx:467`) |
| Capture timing | at the debounce, or on flush | at `saveNow` (the document and recovery are captured together) |
| Queue | `SaveQueue`, key per panel and note | `SaveQueue`, key `document:${boardId}` |
| Commit boundary | one `put` (transaction complete) | read-modify-write in one transaction (`saveBoardDocument` reads the record first) |
| Lifecycle flushing | `pagehide` and hidden → `notes.flush` | the same handlers → `boardCore.flush`, which calls the canvas flush synchronously first |
| Failure recovery | pending until the next enqueue; surfaced as "Not saved" | the same (shared queue behaviour) |

**Canvas loss window measured here** (panel moved, then end the page, one reader page open): reload kept the move in **0 of 9** runs at ≤250 ms and **9 of 9** at ≥350 ms; tab close kept it in **4 of 9** at ≤250 ms (a race: the read-modify-write sometimes commits) and 9 of 9 at ≥350 ms. This matches Step 6C's "about 300 ms" for reload, with close being intermittent rather than always lost.

**Shared and independent failure boundaries:** both paths lose data at the **debounce** and at the **post-pagehide commit**. Writing additionally has no cap on the unsaved interval and a longer debounce. Canvas additionally needs the document and recovery to stay a coherent pair, which Writing does not.

## E. Browser and application lifecycle

**Handlers (`App.tsx:530-541`, 758-759):** only `visibilitychange` (hidden) and `pagehide`, both calling `boards.flush()`. There is no `beforeunload`, `unload` or `pageshow` handler and no use of `sendBeacon` or `keepalive` (searched). Note that `visibilitychange` (hidden) fires on a tab switch, so the ordinary flush runs while the page is still alive: that path is safe.

**Observed order on reload, navigation and close** (traces in `results/lifecycle.jsonl`): `beforeunload` → `pagehide` (about 10 ms later) → note `put` issued (1 to 3 ms after pagehide) → `visibilitychange` (hidden) → `unload`. The put is issued by a microtask (`await dbPromise` precedes `db.put`), so it runs after the handler returns but before the document is destroyed.

**Documented guarantees (not independently re-verified here):** browsers do not wait for asynchronous work (an IndexedDB transaction) to finish when a page is unloaded, and the `pagehide`/`visibilitychange` events give no completion guarantee. The Step 6C report says the same (G.1, "No guarantee"). My experiments agree.

**Observed in Chromium 153:** an IndexedDB write started during pagehide does not commit. The browser-internal reason was not isolated: **observed, not explained**.

**Application-controlled transitions** are different: `boards.open`, `create`, `duplicate`, `exportActive`, `prepareShareArchive`, `importShared` and `remove` all `await notes.flush()` first (`AppState.tsx`), so they wait for the transaction.

## F. Experimental method

- **Harness** (`docs/diagnostics/persistence-p1/harness.mjs`): a Playwright **persistent browser profile** on disk, real keyboard input into the Writing panel's ProseMirror editor, the Vite dev server (production build cross-check in G.1), a fresh profile and board per run.
- **Independent storage observation:** the IndexedDB `notes` store is read by a **separate same-origin page that never runs the app** (`/favicon.svg`), so the observation does not trigger application initialization. Each run reads at +300 ms and +2.3 s after the ending, then reopens the app and reads again, so "stored before reopening", "shown after reopening" and "rewritten by initialization" are distinguished.
- **Timestamped trace:** an init script patches `IDBObjectStore.put` for the `notes` store and listens for lifecycle and `input` events, logging with `Date.now()`. It is mirrored into `localStorage` because the console channel drops the old document's final events on reload. No Writing content is logged: only a tag (`INITIAL`, `FINAL`), a length and an id.
- **Synthetic content:** `DURABILITY-RUN-<ending>-<delay>-<rep>-INITIAL` is typed and left to commit; `...-FINAL-EDIT` is the measured edit.
- **Real elapsed time:** the table in G.1 gives the actual time from the last `input` event to `pagehide`, not the requested delay.
- **Fault injection and prototypes** are disposable (an init-script fault hook; a temporary one-line debounce change, restored; `localStorage` exit snapshot as an init script).
- **Limitations:**
  - Chromium only, headless;
  - one machine (Windows 11);
  - a dev server for most runs;
  - Playwright disables the back-forward cache by default;
  - `Page.crash` is a renderer crash, not a browser kill or power loss;
  - `page.close({ runBeforeUnload: true })` is a proxy for Ctrl+W, not the browser UI.

## G. Reproduction results

### G.1 Reload, navigation, tab closure (real typing, 72 runs, 3 per cell)

| Ending | Last keystroke → pagehide | Kept | Debounce put at (ms after last keystroke) |
|---|---|---|---|
| Reload | 17 to 435 ms (6 delays × 3) | **0 of 18** | none before pagehide; the flush put appears at pagehide + 1–3 ms |
| Reload | 575 to 1039 ms (2 delays × 3) | **6 of 6** | 502 to 506 |
| Navigate away (same-origin document) | 18 to 430 ms | **0 of 18** | pagehide put only |
| Navigate away | 566 to 1036 ms | **6 of 6** | 501 to 512 |
| Close (`runBeforeUnload`) | 9 to 423 ms | **0 of 18** | pagehide put only |
| Close | 564 to 1025 ms | **6 of 6** | 502 to 516 |

**Upper edge of the window** (reload, `lifecycle-edge.jsonl`): pagehide at 499 to 503 ms lost 3 of 3; pagehide at 522 to 559 ms kept 15 of 15. The note is vulnerable for the 500 ms debounce plus the 7 to 11 ms commit.

**Cross-checks:**
- A **production build** gave the same result in 12 of 12 runs (`lifecycle-production.jsonl`).
- An **in-memory profile** (`browser.newContext()`, as Step 6C used) lost 9 of 9 at 100 ms.
- **Reopening never changed the stored note** (0 of 72), and the reopened editor showed `FINAL` exactly when storage held it (72 of 72). No commit appeared between +300 ms and +2.8 s.
- The pagehide put was issued in every ≤440 ms run and never reached storage.

### G.2 The note otherwise clean versus with other pending work

The loss does not depend on pending Canvas work: a note-only edit, a typed edit with a Canvas move, and the exact Step 6C combination (API note write, move, full screen) all lost the note on reload and close (`discrepancy.jsonl`, 3 of 3 each).

### G.3 Back-forward history

Navigating away and then back (`results/history.jsonl`): `pageshow.persisted` was false both times (Playwright's Chromium does not use the back-forward cache), so the return was a fresh load. An edit made 100 ms before leaving was lost (2 of 2); at 700 ms it was kept (2 of 2). **Not verified:** actual back-forward cache restoration. If it were restored, the page would return with its in-memory state intact, which is not a loss path; this is inference.

### G.4 Why Step 6C saw "close kept the note"

**What Step 6C did** (`docs/diagnostics/step6c/lifecycle.diag.ts`, read in full):
- Each run made a geometry change, a presentation change and a note edit made through the **command API** (`note.setContent`), not through the editor.
- It ended the page after 0, 50, 150 or 400 ms (`reload`, `page.close({ runBeforeUnload: true })`, `goto('about:blank')`).
- It then opened **a new page immediately** (`context.newPage()`), loaded the app, and read the stored record from IndexedDB, counting the note as saved if the text was there.

**Reproduced exactly:** running the original diagnostic unchanged gave note kept on close at all four delays, lost on reload and navigation (12 of 12 outcomes as reported).

**The cause, isolated by varying one factor at a time:**

| Condition | Note kept after tab close |
|---|---|
| another same-origin page already open when the page closes | **0 of 8** |
| no other page open, a new same-origin page opened **at once (0 ms)** after the close | **8 of 8** in the first test, and **27 of 27** in the second (typed and API edits, with and without an earlier saved edit) |
| the same, but the new page opened **50 ms, 300 ms or 1000 ms** later (3 each) | **0 of 9** |

Opening a page straight after the close lets the closing page's pagehide write commit; with 50 ms or more of delay it never does. A real person closing a tab does not open a same-origin page within a few milliseconds, so **the Step 6C tab-closure result for Writing is an artifact of the diagnostic**. Real tab closure behaves like reload and navigation. The mechanism (why the immediate page matters) was not isolated.

**What this means for the earlier table:** its Writing column should read lost at every delay for all three endings. Its Canvas column stands (reload 0 of 9 under 350 ms; close an intermittent race).

### G.5 Application-controlled transitions (`transitions.jsonl`)

Edit, then the operation immediately, then the store read after the operation returned and again 3 s later. First pass 21 of 21 kept; second pass, recording when each write was issued:

| Operation | Final edit kept | How it was saved |
|---|---|---|
| Hide then show the panel | 2 of 2 (editor shows it, store has it) | the ordinary debounce, 501 to 511 ms |
| Full screen on and off | 2 of 2 | debounce, 502 ms |
| Canvas → Editor mode → Canvas | 2 of 2 | debounce, 501 to 502 ms |
| Apply a layout that hides the panel, then show it | 2 of 2 | debounce, 504 to 505 ms |
| Switch to a new board, return | 2 of 2 | **flush at 87 to 115 ms, before the switch** |
| Share immediately | 2 of 2; the archive contains the edit | **flush at 91 to 101 ms** |
| Export immediately | 2 of 2; the archive contains the edit | **flush at 85 to 113 ms** |

- Board switch, share and export **wait for the note's transaction**, so these are protected beyond the debounce.
- The first four keep the content because the editor stays mounted or remounts from the runtime state (which already holds the document), and the debounce still fires afterwards.
- **They do not make the edit durable sooner:** exiting the page 100 ms after such a transition would still lose it (G.1).

### G.6 Continuous typing (`typing.jsonl`)

12.1 s of real typing, 86 keystrokes at about 120 ms gaps: **0 writes while typing**, **0 characters stored** when typing stopped, all 87 after the pause. The unsaved interval was the whole session. There is no maximum.

### G.7 Document sizes and cost (`perf.jsonl`, `serialize.jsonl`; 8 reps; real typing at the end of a seeded note)

| Size (characters) | Last keystroke → put issued (median / max) | Put → transaction complete (median / max) | Markdown derivation (median / max) | Keystroke → next frame (median / p95) |
|---|---|---|---|---|
| 300 | 503 / 504 ms | 7 / 12 ms | 0.5 / 0.8 ms | 8.9 / 16.8 ms |
| 4,000 | 504 / 510 ms | 8 / 11 ms | 0.5 / 0.6 ms | 8.8 / 16.6 ms |
| 60,000 | 507 / 513 ms | 8 / 11 ms | 4.4 / 5.6 ms | 9.4 / 16.3 ms |
| 200,000 | 522 / 529 ms | 11 / 16 ms | 9.1 / 12.6 ms | 10.8 / 17.1 ms |

- One write per edit in every case. The excess over 500 ms is the Markdown derivation plus queue and timer slop.
- The typing path itself has no measurable cost: keystroke-to-frame is dominated by the display frame (about 9 ms median).
- The seeding command was a labelled control; the measured edits were real typing.

### G.8 Rich content and pictures (`rich.jsonl`)

| Pictures (data URLs, about 900 KB each before encoding) | Note size | Put issued | Put → complete | Markdown derivation | Keystroke → frame |
|---|---|---|---|---|---|
| 0 | tiny | 506 ms | 10 ms | 0.4 ms | 9.5 ms median |
| 1 | 1.2 MB | 524 ms | 12 ms (max 19) | 13.6 ms | 9.7 ms |
| 3 | 3.6 MB | 556 ms (max 569) | 12 ms (max 21) | 39.6 ms | 9.2 ms |

Each save rewrites the whole note, pictures included. Links, headings and footnotes were not separately tested: the existing editor round-trips them through the same Markdown path, and persistence does not distinguish node types (source-grounded, not experimentally verified).

**The intermittent picture-insertion test** (`notes-editor.spec.ts:295`, in the Stage 2D checklist) asserts that a menu item is enabled after sample images load. That is editor and Images-panel availability, not persistence (source-grounded; not tested here).

### G.9 Deletion, undo, redo (`undo.jsonl`)

Delete-and-replace, clear, type-then-undo and type-undo-redo, then reload after 0, 100 or 700 ms (2 each, 24 runs):
- At **0 and 100 ms** the stored note was the **earlier, older state** in all 16 runs. A deletion, a clear, an undo or a redo made just before a reload is silently reverted.
- At **700 ms** the stored note matched the latest intent in 8 of 8 (the delete-and-replace result `SHORT-REPLACEMENT` plus the trailing newline Markdown adds is correct; my script's strict equality missed it).
- A shorter stored document was always a valid latest state. **Any recovery must preserve deletions: it must never prefer the longer or non-empty document.**

## H. Root causes

| # | Cause | Failure sequence | Source | Evidence | Scope |
|---|---|---|---|---|---|
| **H1 (confirmed)** | A 500 ms trailing debounce is the only scheduler between an edit and its write | edit → timer restarts → page ends before it fires → nothing is in storage | `notesState.ts:233-241` | 54 of 54 runs under 440 ms lost; 18 of 18 over 550 ms kept; the loss edge followed the debounce in prototypes (100 ms → lost under about 100 ms, 0 ms → lost only under about 32 ms) | Writing-specific timing (Canvas has the same shape with 300 ms) |
| **H2 (confirmed)** | The pagehide flush starts an IndexedDB write that the browser never commits | flush at pagehide issues `db.put` 1–3 ms later; the document is destroyed first | `App.tsx:532`, `AppState.tsx:269`, `storage.ts:619` | the put was issued in every run and the store never contained the text (0 of 54 under 440 ms) | shared with Canvas |
| **H3 (confirmed)** | No cap on the unsaved interval during continuous typing | repeated edits keep resetting the timer | `scheduleSave` | 12 s of typing, 0 writes | Writing-specific (a trailing debounce); Canvas has the same property |
| **H4 (confirmed)** | The save label says "Saved" while an edit waits in the debounce | `markBusy(true)` only at enqueue | `saveStatus.ts`, `BoardSaveStatus.tsx` | label "Saved in this browser" while the edit was not stored | shared label |
| **H5 (confirmed)** | A failed write is not retried until the next edit | the job stays pending; no timer | `saveQueue.ts` | idle 6 s: still "Not saved", not stored; next edit stored both edits | shared queue |
| **H6 (confirmed)** | Whole-record last-writer-wins, with no existence or revision check | a stale tab's `put` recreates the note or writes for a deleted board | `saveNote` plain `put` | I.2 | Writing-specific; the board record has the guard and the note does not |

**What is not a cause (verified):**
- **Load path:** the reopened editor matched storage in 72 of 72 runs.
- **Initialization:** it overwrote nothing (0 of 72).
- **Identity:** no write went to the wrong note (the note count was stable in 72 of 72).
- **Editor teardown:** the settle-on-unmount path keeps content.
- **Serialization or storage speed:** a commit takes 7 to 21 ms.
- **Application-controlled transitions:** none lost the edit.

**Causality demonstrated by temporary source changes (restored):**
- Setting the debounce to **100 ms** moved the reload loss boundary from about 510 ms to about 110 ms: lifecycle at 22 to 86 ms lost 6 of 6; at 114 to 336 ms it kept 9 of 9.
- Setting it to **0 ms** moved it to about 35 ms: 19 to 32 ms lost 3 of 3; 46 to 109 ms kept 6 of 6.
- An init-script prototype that wrote the editor text to `localStorage` at pagehide **survived 27 of 27** endings (reload, navigation, close at 0, 100 and 400 ms), while IndexedDB held it in 0 of 27.

## I. Failure and concurrency

### I.1 Interrupted and failing writes (`failure.jsonl`; faults injected by an init-script hook)

| Scenario | Result |
|---|---|
| One write aborted, then idle | status "Not saved" (an alert); not stored; **still unsaved after 6 s** |
| One aborted, then the next edit | the retry stored **both** edits (the newer snapshot replaced the pending job); status back to "Saved" |
| Quota error three times, then success with later edits | "Not saved" shown; later edits stored the newest content; the queue never wrote an older snapshot over a newer one |
| A write fails, a newer edit is made, then reload at +100 ms | neither edit stored (the pagehide flush cannot commit): the whole interval is lost |
| Status during the debounce | **"Saved in this browser"** while the edit was not yet stored |

- The failure is surfaced to the person (an alert and the label), and recovery on the next edit works.
- An obsolete queued write cannot overwrite a newer one in the same tab.
- The Stage 1 Canvas safety contract was not touched.

### I.2 Concurrent tabs (`tabs.jsonl`; two pages of one profile)

| Scenario | Result |
|---|---|
| Both tabs load the note; A saves an edit, then B saves a different edit | the committed note has **B's edit only**; A still displays its own; a fresh tab loads B's |
| A edits first, B edits 150 ms later | the committed note has B's edit (the later write) |
| A deletes the note while B has it open; B types | the deleted note is **recreated** by B's save (2 notes afterwards) |
| A deletes the board while B has a note open; B types | an **orphan note record for the deleted board** is written; B's label says "Saved in this browser" |

- This is whole-record last-writer-wins by write time, as the Step 6C report states for the board record (accepted behaviour).
- **Accidental resurrection and orphan writes are not accepted behaviour:** a plain `put` has no existence check.
- **Not tested, source-grounded:** a hidden tab's timers are throttled by the browser, so an older edit can write after a newer edit from another tab.
- A proposed recovery copy must not overwrite a newer committed note (section M.3).

### I.3 Abrupt termination (`crash.jsonl`)

A renderer crash (`Page.crash`) ran no lifecycle event at all. Edits within 400 ms of the crash were lost (0 of 6); at 700 ms they were kept (3 of 3). **Not exercised:** browser-process termination, operating-system shutdown, power loss. The application cannot protect edits that have not left the renderer's memory; the last recoverable state is the last committed write (at most about 500 ms old, but unbounded while typing continuously, H3).

## J. Candidate solutions

**A. Correct capture and flush ordering.** Not the cause here: capture is already synchronous and every application-controlled operation flushes and waits. It would change nothing for reload, navigation or tab closure.

**B. Earlier or more frequent IndexedDB writes.** Measured with a temporary change:
- debounce 100 ms: boundary about 110 ms; debounce 0: about 35 ms; with 0 ms the typing session issued 86 writes in 12 s and the edit was never more than 119 ms old;
- cost: typing latency unchanged (keystroke to frame median 9.1 ms at 4,000 characters and 11.0 ms at 200,000), and put issue time 11 and 28 ms (median); a note with 3 pictures (3.6 MB) had a median 62 ms (max 90 ms) of serialization per write, plus a 12 to 21 ms commit, rewriting 3.6 MB each time;
- it **cannot reach zero**: the page can always end between an edit and the next commit.

**C. Local recovery snapshot (`localStorage`).** Synchronous; the prototype survived 27 of 27 endings.
- **Cost:** `setItem` 0.1 ms at 60,000 characters, 0.2 ms at 200,000 (max 0.7), 3.3 ms at 1.2 million, 7.1 ms at 2.4 million.
- **Limit:** exactly **5,000,000 characters** per origin (`QuotaExceededError` beyond). A 3.6 MB picture note alone nearly fills it, and storing both the Markdown and the document would not fit. So the snapshot must store **one representation**, may need to be skipped for very large notes, and must handle the quota error.
- It does not protect against a crash if written only at pagehide.

**D. Incremental edit journal.** Not justified: measured typing cost is flat to 200,000 characters, a whole-note write is 7 to 21 ms, and a journal adds replay, schema, ordering, compaction and undo interaction for no demonstrated gain.

**E. Other browser storage (Origin Private File System, others).** Not justified: the loss is at the lifecycle boundary, not in the storage engine, and the same pagehide timing applies to any asynchronous write. No reason to replace IndexedDB.

### J.1 Comparison matrix

| Criterion | A: ordering | B: earlier IDB | C: exit snapshot | D: journal | E: other store | **Recommended (C + B-lite)** |
|---|---|---|---|---|---|---|
| Solves the demonstrated root cause | no | narrows it | yes for exits | partly | no | yes |
| Ordinary reload protection | none | window about 110 ms | **zero loss (27/27)** | needs an exit write | none | zero |
| Navigation protection | none | same | zero | same | none | zero |
| Application-controlled transitions | already safe | n/a | n/a | n/a | n/a | already safe |
| Abrupt termination protection | none | up to the debounce | none at exit only | per-step only if sync | none | bounded by the capped interval (≤ 2 s) |
| Remaining loss window | about 510 ms | debounce + 10 ms | crash only | crash only | about 510 ms | crash only (≤ 2 s); power failure |
| Serialization cost | none | per write | once at exit (≈ 0.5–9 ms) | per step | none | about the same as today |
| Storage-write frequency | 1 per pause | 1 per keystroke at 0 ms | +1 snapshot per exit | very high | same | about 1 per 250 ms, at most 4 per second |
| Typing latency | none | none measured to 200,000 characters; 40–90 ms of main-thread time per write on a 3.6 MB note | none | unknown | none | none measured |
| Large-document suitability | n/a | amplification above about 1 MB | quota 5 M characters | good in theory | n/a | snapshot skipped past the quota; IDB path unchanged |
| Multiple-tab implications | none | unchanged | per-note key, last writer | high | none | per-note key, base-revision check |
| Recovery complexity | none | none | moderate | high | none | moderate |
| Privacy and deletion | none | none | duplicate copy in `localStorage`; delete on commit and on note or board deletion | duplicate | none | as C |
| Compatibility with current IndexedDB | full | full | full, no schema change | full | migration | full |
| Future remote storage | neutral | neutral | stays useful offline; add a destination | needs rework | neutral | compatible (section L) |
| Implementation complexity | low | trivial | small | large | large | small |
| New dependencies | none | none | none | maybe | maybe | none |

## K. Performance assessment

All figures are measurements on one Windows machine (Chromium 153, dev server); the production build matched on lifecycle behaviour.

- **Debounced save (current):** one write per edit; issued 503 to 522 ms after the last keystroke for 300 to 200,000 characters (about 3 to 22 ms of that is serialization, queue and timer slop); commit 7 to 16 ms.
- **Markdown derivation:** 0.5 ms (4,000 characters), 4.4 ms (60,000), 9.1 ms (200,000, max 12.6), 13.6 ms (1 picture, 1.2 MB), 39.6 ms (3 pictures, 3.6 MB).
- **Typing:** keystroke to next frame about 9 ms median and 17 ms p95, flat from 300 to 200,000 characters, unchanged with 0 ms scheduling.
- **Write frequency:** debounce 500 ms: 1 write per pause (0 writes in a 12 s continuous burst); debounce 0: 86 writes in 12 s (about 7 per second at 120 ms typing); the recommended 250 ms with a 2 s cap would give about 1 per 250 ms during pauses and 1 per 2 s at minimum during continuous typing (**extrapolation**).
- **Write amplification:** each write is the whole note; at 200,000 characters that is about 200 KB (twice that with the document); with pictures 1.2 to 3.6 MB. Per-keystroke writes on picture notes are not advisable (62 ms median serialization at 3.6 MB).
- **Snapshot:** `setItem` 0.1 to 7 ms for 60,000 to 2.4 million characters; one `getMarkdown` at exit adds 0.5 to 40 ms.
- Large documents: only the two largest synthetic sizes (200,000 characters, picture notes) were measured; nothing is extrapolated beyond them.

## L. Future storage compatibility

- **Principle (agreed earlier):** the chosen destination holds the authoritative copy. The recovery snapshot must be **an uncommitted local overlay on a known committed revision**, never a second authority.
- **Identities:** note ids are stable and generated locally; a snapshot keyed by note id plus the **base revision** (the committed record's `updatedAt`, or a remote revision later) is enough. A destination field can be added without changing the mechanism.
- **Remote boards:** the snapshot stays useful for interrupted connectivity. If the remote revision has advanced past the snapshot's base, it must not overwrite; it becomes a conflict copy (a product decision, deferred).
- **No generic storage-provider framework** is proposed. The local mechanism needs only "committed revision" and "commit acknowledged", which `persistNoteSnapshot` already provides for IndexedDB.
- **Replacement risk:** the snapshot's recovery rule (base revision) carries over; the `localStorage` storage detail could change without touching the rule.

## M. Recommended solution

### M.1 Selected approach: exit snapshot plus a bounded debounce

1. **Exit snapshot (the necessary part).** At `pagehide` and `visibilitychange` (hidden), for every dirty note, **synchronously** write one `localStorage` record: `mic:note-recovery:<noteId>` = `{ noteId, boardId, baseUpdatedAt, seq, savedAt, markdown }`. Keep the existing IndexedDB flush too: it still helps when the page survives (tab switch).
2. **Bounded debounce (the hardening).** Reduce the trailing debounce to about **250 ms** and add a **maximum of 2 s** between writes during continuous typing (a trailing debounce with a max wait). Values are a decision (P.2); the evidence supports anything from 100 to 500 ms, and the cap is what removes the unbounded window.
3. **Acknowledge and delete.** When a write commits (`persistNoteSnapshot`), delete the note's snapshot if its `seq` is the committed `seq` or older.

### M.2 Why this and not the alternatives

- It is the **smallest** change that fixes the measured root causes: the pagehide write that cannot commit (H2) is replaced by a write that can, and the debounce window (H1, H3) is bounded.
- It needs **no schema change, no new dependency and no change to Canvas** persistence.
- A journal (D) and a storage replacement (E) address problems the measurements do not show (storage speed, typing latency).
- B alone cannot reach zero; C alone leaves an unbounded window in a crash; together the residual window is a crash only, at most about 2 s.

### M.3 Recovery rules (to prevent stale overwrites, deletion resurrection and loss of intent)

On load, for each note with a snapshot:
1. **Note or board missing** (deleted) → discard the snapshot. Never recreate.
2. **Committed `updatedAt` equals `baseUpdatedAt`** (nothing newer committed) and the Markdown differs → apply the snapshot as the note's content and let the ordinary save commit it; show a one-line notice (P.1).
3. **Committed `updatedAt` is newer** (another tab or session saved since) → keep the committed note; keep the snapshot only as a recoverable copy (decision P.1), never overwrite.
4. **Identical content** → delete.
5. **No preference by length or recency of content:** an empty or shorter snapshot is a valid latest state. A timestamp alone never decides; the base revision does.
- Only **dirty** notes are snapshotted; the record is deleted on commit, note deletion and board deletion; if `setItem` throws (quota), skip silently (the IndexedDB path still exists) and report nothing new.

**Representation:** store the **Markdown** (smaller; derivation 0.5 to 9 ms to 200,000 characters; the "Markdown only, no document" road already exists for older notes). A question for P2 is whether any custom node loses fidelity through Markdown. Storing the document JSON instead is larger and nearly doubles the quota use.

### M.4 Modules that would change

- `notesState.ts` (the debounce, a snapshot writer, acknowledgement, a load-time recovery step).
- A small recovery module (read, write, delete).
- `App.tsx` lifecycle handlers (call the synchronous snapshot, not only the async flush).
- `saveStatus.ts` or `BoardSaveStatus.tsx` only if the label decision (P.4) is taken.

### M.5 New state and storage

- A per-note `localStorage` key only. No IndexedDB schema change, no archive change, no local-recovery-version change (the existing local recovery concerns the Canvas presentation, not notes).

### M.6 What it can guarantee, and what remains

*(Reworded after P2. The 250 ms and 2 s figures are **scheduling targets** under normal operation, not guarantees. A busy main thread, a throttled background tab or a failing write can stretch them. "Expected" below means predicted from the P1 measurements, not proven.)*

| Condition | Expected after P2 |
|---|---|
| Ordinary editing | a write is **scheduled** about 250 ms after the last keystroke, and at most 2 s after the first unsaved keystroke during continuous typing; it is durable only once its transaction commits |
| Panel switches, modes, board switch, share, export | unchanged (already safe) |
| Reload, navigation, tab close | the latest edit is kept by the synchronous recovery copy, **if** the copy fits the 5 M-character `localStorage` quota and no other tab committed a different version meanwhile (then it is kept as a conflict copy, not applied) |
| Tab hidden or switched | flushed while the page is alive |
| Renderer crash (`Page.crash`, measured) | loses at most the unsaved interval (the targets above); no lifecycle event runs |
| Browser-process termination | **not exercised**; expected to behave like a renderer crash, unverified |
| Power or operating-system failure | outside application control (relaxed IndexedDB durability and operating-system caching) |

**Remaining risks:** a note larger than the quota (P1 proposed skipping it silently; P2 warns the person instead), a crash within the capped interval, a non-Chromium browser (untested), concurrent tabs (still last-writer-wins for ordinary saves; recovery only refuses to overwrite), and a custom node that does not round-trip Markdown (checked in P2: none found).

## N. Proposed implementation sequence

1. **Phase 1:** debounce 250 ms with a 2 s maximum; exit snapshot; acknowledge and delete; unit tests for the recovery rules.
2. **Phase 2:** load-time recovery with the notice; browser lifecycle tests.
3. **Phase 3 (small, separable):** the status label and the retry of a failed write (H4, H5), and an existence check on note writes (H6), each as its own decision.

**Canvas:** keep **separate**. It needs the document and the presentation recovery captured and saved as one coherent pair; do not split them for speed. Reuse only the **bounded maximum interval** idea and the same lifecycle test harness, after Writing is verified. Canvas kept 0 of 9 at ≤250 ms on reload and 4 of 9 on close, so the same analysis applies, but a canvas snapshot is a large tldraw document and a different design (not recommended in P2).

## O. Proposed acceptance tests (permanent, to replace the diagnostic scripts)

**Browser, real typing, independent IndexedDB reader, persistent profile:**
1. Reload, navigation and tab close at 0, 100, 250 and 400 ms: the latest text is in IndexedDB **or recovered into the note on reopening** (never lost); the tab-close variant opens no other same-origin page for at least 300 ms.
2. Continuous typing for 10 s with 120 ms gaps: the stored text is never more than the maximum interval behind.
3. Delete, clear, undo, redo then reload at 0 and 100 ms: the **latest intent** wins, including a shorter or empty note.
4. A committed note newer than the snapshot is **not** overwritten by recovery; a deleted note and a deleted board are not recreated.
5. A quota error on the snapshot does not break saving or typing.
6. The failed-write sequence (abort, then reload): the edit is recovered.
7. Two tabs: recovery in one does not overwrite the other tab's committed edit.
8. Switch board, share and export immediately after an edit still include it (existing behaviour, regression).
9. Large note (200,000 characters) and a note with pictures: write timing and typing latency within the limits below.

**Unit tests:** the recovery decision table (M.3), the max-wait debounce, snapshot size and quota handling, acknowledgement and deletion.

**Proposed thresholds** (from the measurements; confirm in P2):
- **Maximum unsaved interval:** ≤ 250 ms after the last keystroke; ≤ 2 s during continuous typing.
- **Typing latency:** keystroke-to-frame median within +2 ms of today's about 9 ms, p95 ≤ 20 ms at 200,000 characters.
- **Main-thread time per save at 200,000 characters:** ≤ 25 ms.
- **Exit snapshot:** ≤ 15 ms at 200,000 characters.
- **Zero** lost edits across the reload, navigation and tab-close matrix above.

## P. Decisions requiring owner approval

| # | Decision | Alternatives | Evidence | Recommendation | Consequence | Before P2? |
|---|---|---|---|---|---|---|
| P.1 | How a recovered edit is presented | silent restore; notice; ask | the recovery rule is safe when the committed record is unchanged; a conflict has no automatic answer | apply automatically with a one-line notice when the base matches; keep the committed note and keep the snapshot as an unseen recoverable copy otherwise | writing is protected without a prompt; a conflict copy needs a place to be seen (can wait) | **yes** (the base-matches case); the conflict case can follow |
| P.2 | Debounce and cap | keep 500 ms; 250 ms with a 2 s cap; 100 ms | window follows the debounce; costs flat to 200,000 characters; picture notes cost 40 to 90 ms per write | 250 ms with a 2 s cap | about 2 to 4 times more writes while typing; none while idle | **yes** |
| P.3 | A duplicate copy of recent writing in `localStorage` | accept; limit to dirty notes only (recommended); do not use | privacy is unchanged in kind (the same browser, same origin as IndexedDB); the quota is 5 M characters | accept, dirty notes only, deleted on commit | a short-lived second copy; very large notes skipped | **yes** |
| P.4 | Save status semantics | leave; show "Saving…" from the first keystroke | the label says "Saved" during the debounce (H4) | show it as unsaved while the note is dirty | a small UI change in a writing-focused app | no (can follow) |
| P.5 | Note existence check on write (H6) | accept last-writer-wins; refuse a write for a missing note or board | resurrection and orphan records demonstrated | refuse; keep a missing-note write out of storage | a failed write in a stale tab | no (can follow) |
| P.6 | Canvas | include in P2; separate | same window; coherent pair required | separate, later | Canvas keeps its 300 ms window | no |

### P.7 Owner decisions recorded

On 2026-12-05 the owner approved P.1, P.2 and P.3 as recommended:

- **P.1:** a recovered edit is applied automatically with a one-line notice when the committed note is unchanged since the snapshot's base; otherwise the committed note is kept and the snapshot is retained as an unseen recoverable copy (the conflict presentation can follow).
- **P.2:** trailing debounce of about 250 ms with a 2 s maximum while typing continuously.
- **P.3:** a short-lived `localStorage` copy of unsaved notes only, deleted on commit, note deletion and board deletion.

P.4 to P.6 remain open (not required before P2). P2 has not been started.

## Q. Final repository status

- **Production source unchanged:** `git diff HEAD -- src package.json package-lock.json` is empty (0 files). The only temporary source modification, the debounce value in `src/notesState.ts`, was reverted with `git checkout`.
- **Dependencies and lockfile:** unchanged. Versions are those in B.
- **Database 3, archive 3, local recovery 1:** unchanged (source unchanged).
- **Committed this exercise:** only `d2185bd` (the Stage 2D owner-review refinements), at the user's request, before the assessment began.
- **Retained, uncommitted:** this report and `docs/diagnostics/persistence-p1/`.
- **No deployment, push or merge.** The original worktree is as it was.
- A production build (`dist/`) was made once for the cross-check; it is ignored by git.
- `git diff --check` is clean (no tracked file changed).

## R. Answers to the 28 architecture questions

1. **When does a Writing edit become authoritative application state?** In the same tick as the editor transaction (`changeReporter` → `setActiveNoteDocument` updates `state.activeNote.document`).
2. **Can the editor display changes not captured outside it?** Not outside application state; but yes not yet in storage, for about 510 ms.
3. **What decides when Writing is serialized?** On demand only: a save, share, export, unmount or `describe()`. Not per keystroke.
4. **What decides when a note write is enqueued?** `scheduleSave`'s 500 ms trailing debounce, or a flush (lifecycle event, board operation, share, export).
5. **What decides when it commits?** The IndexedDB transaction; typically 7 to 11 ms after the put (16 ms at 200,000 characters).
6. **How long is an edit vulnerable?** From the keystroke until about 510 ms after the last one, and without limit during continuous typing.
7. **Why does reload lose Writing?** The edit is only in memory; the pagehide put never commits. Reproduced: 0 of 18.
8. **Why does navigation lose Writing?** The same cause: 0 of 18.
9. **Why did the earlier tab-closure result differ?** An artifact of the Step 6C diagnostic, which opened a same-origin page immediately after the close; with 50 ms or more of delay the edit is lost 9 of 9.
10. **Does switching boards protect the latest editor document?** Yes: it flushes and waits for the commit (2 of 2).
11. **Does switching Canvas and Editor modes protect it?** Yes: the content is kept in memory and saved by the debounce (2 of 2).
12. **Does hiding or unmounting a Writing panel protect it?** Yes (2 of 2); the unmount settles the Markdown and the debounce still fires.
13. **Can applying a layout lose pending Writing?** No (2 of 2); the usual window remains.
14. **Can sharing or export omit the latest edit?** No (10 of 10 archives contained it); both flush and wait.
15. **Can an older write overwrite a newer edit?** Within a tab no (queue order and replacement). Across tabs, yes by whole-record last-writer-wins.
16. **Can a stale write recreate a deleted note?** Yes, demonstrated across tabs (and a note for a deleted board).
17. **Does the current implementation accurately identify durable completion?** The queue does (transaction completion), but the label does not: it says "Saved" during the debounce.
18. **What is the smallest correction that addresses the demonstrated causes?** The exit snapshot with recovery; plus a capped debounce for the unbounded interval.
19. **Is a separate recovery mechanism necessary?** Yes for reload, navigation and tab closure: no IndexedDB-only change reaches zero.
20. **Is an incremental journal justified?** No.
21. **Recommended maximum unsaved interval?** 250 ms after the last keystroke; 2 s during continuous typing.
22. **Performance cost?** One extra write per exit (≤ 0.5 to 9 ms to serialize, ≤ 0.2 ms to store at 200,000 characters); about 2 to 4 times more IndexedDB writes while typing; no measured typing latency change to 200,000 characters.
23. **Realistic guarantees?** Expected (not guaranteed; see M.6): no loss at reload, navigation, tab close, tab hide and application-controlled operations, within the quota and absent a competing tab; at most the capped interval in a renderer crash. Browser-process termination is unmeasured.
24. **What remains outside?** Power or operating-system failure, browser-process kill, a note larger than the quota, cross-tab conflicts.
25. **Is a database migration required?** No.
26. **Compatible with future server and Google Drive storage?** Yes (section L).
27. **Can Canvas reuse part of it?** The maximum-interval idea and the lifecycle test harness; not the snapshot.
28. **What must be decided before P2?** P.1 (presentation), P.2 (the numbers) and P.3 (the duplicate copy).

**P1 assessment complete with explicitly identified decisions required before P2.**
