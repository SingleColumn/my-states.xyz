# Stage 1, Step 4B: automatic geometry and history consistency (implementation report)

> **Reading order.** Sections A to N describe the implementation as first delivered. **Section O, the final pre-commit verification, is authoritative**: it records the corrections made in that review, and supersedes the parts of A to N it names (marked *superseded* where they appear). Final test results are in O.6.

**Evidence labels:**

- **[S]** source;
- **[U]** unit tests (Vitest);
- **[B]** permanent browser tests;
- **[D]** temporary diagnostic (`docs/diagnostics/step4b/`, untracked);
- **[R]** reused earlier evidence (Step 4A);
- **[I]** inferred;
- **[N]** not verified.

## A. Executive summary

**What was implemented** (on top of Step 3, `477d3ed`; uncommitted):

1. **Full-screen maintenance (A′, D1, D3).**
   - One canonical full-screen calculation, using the toolbar's *flush* height.
   - A reactive maintenance that keeps the active full-screen panel filling the window as the window, camera, toolbar, read-only state or tool change, outside undo history.
   - It writes through the store's public remote-change path, with its own containment.
   - The ±1 px tolerance of Step 3 is no longer needed by the new tests, which compare exactly. The Step 3 spec keeps its helper unchanged.
2. **Music search collapse (Model B, D2, D4, D5, D6).**
   - A `searchCollapse: Record<panelId, { restoreHeight }>` entry in the existing session facts.
   - Search visibility is derived from it.
   - Hide search, Show search and Clear music are grouped presentation commands; collapse sits below focus and full screen.
   - The page-lifetime Map entries `search-collapsed` and `height-before-hiding-search` are retired.
3. **Measured heights joined to their command (Gate 1).**
   - The Music focus fit and the hide-search fit are measured in the same synchronous call, straight after the command's own publication, and published into that same undo step.
   - This goes through a narrow `joinOpenStep` option of the existing publication helper, guarded by a write watcher and record identity.
4. **Event-driven expansion (D8, D9).**
   - The first letters typed are their own undo step.
   - Choosing music (panel, URL, API) grows the panel *inside the choice's own write*.
   - The condition-triggered effect and the read-only queue are retired.
5. **Music zoom maintenance (§49–50).**
   - A fitted panel follows its player outside history.
   - "Fitted" means the panel's height is one the app itself fitted it to this visit (or the last measured target). A height set by hand is never pulled back.
   - Replay that restores a height fitted at another zoom is corrected.
6. **Freshness fixes.**
   - A playlist link answered after another board opened no longer writes to that board's Music panel.
   - The return-from-Spotify collapse acts only on the music that was used.
   - Fit state is cleared on board load and on unmount.
7. **A narrow validation change (§L.2).** A height the app fits to content (Music only, a new `heightFittedToContent` registry flag) is valid below the hand-resizing minimum. The Step 4A finding that a fitted focus height (163) was below the 210 floor made this necessary; it also fixes a latent Step 3 rejection.

**Acceptance criteria:** met, with the bounded limitations in L and M.

**Technical gates:** all four passed, with the mechanisms and evidence in C.

**Material decisions remaining:** one confirmation is requested: Editor-mode hide search changes the fact only (L.3).

**Ready to commit:** *superseded by O* (committed after the final verification; see O.8).

## B. Repository and scope

| Item | Value |
|---|---|
| Branch | `feature/canvas-layout-presets` |
| Worktree | `C:\local-dev\my-states-canvas-layout-presets` |
| HEAD | `477d3ed` at start and now; nothing committed; Steps 1–3 (`99e3586`, `d0dd7b9`, `477d3ed`) verified as ancestors |
| tldraw | 3.15.6 (unchanged) |

**Files changed:**

- **New:**
  - `src/presentationAmendment.ts`
  - `src/presentationMaintenance.ts`
  - `browser-tests/automatic-geometry.spec.ts`
  - this report
- **Modified:**
  - `src/App.tsx`
  - `src/AppChrome.tsx`
  - `src/PanelHeader.tsx`
  - `src/canvasApi.ts`
  - `src/global.d.ts`
  - `src/panelLayout.ts`
  - `src/panelRegistry.ts`
  - `src/panelStore.ts`
  - `src/panels/SpotifyPanel.tsx`
  - `src/presentationCommands.ts`
  - `src/presentationPublication.ts`
  - `src/presentationRestoration.ts`
  - `src/spike/SpikeEditorLayer.tsx`
  - `src/spotifyState.ts`
- **Modified tests:**
  - `src/presentationCommands.test.ts`
  - `src/presentationRestoration.test.ts`
  - `src/presentationRules.test.ts`
  - `src/spotifyAnonymousSearch.test.ts`
  - `src/panels/spotifySearch.test.ts`
  - `browser-tests/presentation-integration.spec.ts`

**Preserved and untracked:**

- `docs/diagnostics/` (including the new temporary `step4a/` and `step4b/`);
- the four earlier assessment reports, including `stage-1-step-4A-…`.

**Original worktree:** unaffected (`7f32491`, its own `images.css` change only). No dependency or lockfile change.

## C. Technical acceptance gates

### Gate 1: grouping post-render geometry

**Hypothesis.** A measured height can join the command's undo step with a real guarantee, without `editor.run`, private history or an open transaction.

**Complete synchronous preparation was rejected [S, D].** The fitted height depends on layout that exists only after the transition:
- the "Find music" button appears;
- the search elements disappear;
- the focus embed is 80 px instead of 152 px;
- the player frame stretches with the panel (209 px at height 720, 204 px fitted [D gate1-measure]).

A pre-transition measurement is therefore wrong.

**Selected mechanism** (`presentationAmendment.ts`, `App.tsx` `runMeasuredCommand`):

1. The command is published normally (mark, bare `store.put`, Step 1 containment).
2. Only if it was `published`, in the same call: `flushSync` draws it, and the canvas copy's measurer computes the height.
3. That height is published through `publishPresentation(..., { joinOpenStep: true })`. This is the existing helper with every check (validation incl. `busy`, `stale` by record identity, read-only, unsafe, geometry, facts), capture-first, the bare `store.put` and containment. The only difference is that no stopping point is made.

**Grouping guarantee:**
- **Same call.** Run-to-completion means no input event, undo or redo can be handled between the command and its height.
- **Write watcher.** Every record write between the publication and the height is watched with store side-effect handlers on *all* record types. Any write abandons the height (`skipped: intervening-change`). Every app stopping point in this codebase is followed by a write (`writePanelShape`, `withPanelEdit`, the helper, delete) [S grep], so a mark without a write cannot occur in that window.
- **Identity.** The panel and page-state records must still be the very objects the command left.

**Measurement convergence.** The measurer lays the panel's own DOM frame (`.canvas-panel-shell` style only, never the store) out at each candidate height until the answer is stable (at most four passes), then gives the frame its size back. Before this, the recorded 326 was refitted to 320 afterwards [D]. Now the recorded height equals the settled one (320 immediately) [D, B].

**Failure boundaries.** The command's own result (P) is never rolled back by a height failure. Results are distinct:

| Result | Meaning |
|---|---|
| `published` | no height needed or available |
| `amendment: 'applied'` | height joined the step |
| `amendment: 'not-needed'` | panel already had the measured height |
| `amendment: 'unavailable'` | nothing could be measured |
| `amendment: 'skipped'` | a write happened between command and measurement |
| `amendment: 'rejected'` | validation refused the height |
| `amendment: 'failed'` | write failed and was contained: records back to P, undo history cleared under the approved contract, message shown |
| `amendment: 'unsafe'` | write failed and containment failed: canvas stopped |

Capture-first captures P (in memory only) before the height's write, so if saving must stop, P with any earlier unsaved work is what is saved.

**Diagnostic matrix (§20):**

| # | Scenario | Result | Evidence |
|---|---|---|---|
| 1 | focus fit | joins the step; one undo gives exactly R; redo gives exactly the fitted height; 2 writes then only undo and redo (no replay refit) | [B] |
| 2 | hide fit | joins; undo restores visibility and height together; redo exact | [B] |
| 3 | no-op | `not-needed` | [B] |
| 4–5 | undo or redo before a delayed amendment | structurally impossible: no delayed amendment exists | [S] |
| 6 | intervening write | `skipped` | [B] |
| 7–9 | new resource, presentation exit, board switch or deletion before the amendment | structurally impossible in the same call; caught by the watcher and validation (`board-changed`, `missing-panel`) | [S] |
| 10 | active gesture | the command itself is refused `busy` (Step 1); the height cannot follow it | [S, Step 1 B] |
| 11 | validation failure | `rejected: invalid-geometry` | [B] |
| 12 | measurement throws | `unavailable` | [B] |
| 13–14 | failure in an after-change handler, after the command committed | `failed`: P kept, undo cleared, message, later commands work | [B] |
| 15 | containment failure | `unsafe: history-not-cleared` | [B] |
| 16 | persistence of the latest valid state | the earlier unsaved move and P were saved | [B] |
| 17 | writing | typing still works after `unsafe` | [B] |
| 18 | continuation | the next measured command after `failed` works | [B] |

**Alternatives rejected:**
- `editor.run` with no mark, because a failure there crashes the editor;
- `squashToMark`, which merges unrelated edits [R H2];
- `record-preserveRedoStack`, which loses the write on redo [R H1];
- a separate delayed recorded step: unnecessary now, and Hide search must not split.

**Remaining uncertainty:**
- `flushSync` is a no-op if a command were ever run during a React render. The measurer then sees the old layout, its class check fails, and the result is `unavailable` with P intact [S]. No command is called during render today.
- The real Spotify embed's internal sizing is not exercised (G).

### Gate 2: Music selection timing [S, U, B]

| Path | New event? | Recorded? | Synchronous? | Expansion | Fit |
|---|---|---|---|---|---|
| Search result (playlist), track result | yes | yes (`updateConfig`, one mark) | yes (click) | in the same write | maintenance if focused or collapsed |
| Curated playlists | yes | yes | yes | in the same write | as above |
| Playlist link | yes, at the answer | yes | no: write after `fetch`; the panel id is now checked, and a missing panel writes nothing (was: any Music panel) | in the same write | as above |
| API `panel.update` with music | yes | yes | yes | in the same write | as above |
| Spotify login and return | no selection | — | `visibilitychange` | — | collapse (D4) |
| Board open, duplicate, import, share, undo or redo of a choice | no | — | — | none (the condition trigger is retired) | maintenance only |
| Artwork lookup | no (ignored config write) | no | async | none | — |

All new selections expand inside their own recorded write, so there is no separate step and nothing to append. Undo of the choice takes back both [B "choosing music grows the panel in the choice itself"].

### Gate 3: asynchronous freshness

| Path | Freshness |
|---|---|
| Player-block ResizeObserver report | Measured at once against the shape's current height. App re-checks: panel exists, treatment active, not full screen, fitted, writable, safe, idle, board current. No captured request. |
| Music fit reaction | Microtask; re-reads everything. |
| Full-screen maintenance | Microtask; re-reads everything. |
| Playlist link answer | Panel id required to still exist (fixed) [U]. |
| Return from Spotify | Act only for the music used (`usedEntityRef`); one-shot flags; reset on board change [U]. |
| Editor-mode full-screen exit timer | Its effect depends on `outer`, a new object on every App render, so any App render (board switch included) clears the pending timer. It re-checks full screen when it fires. |
| Fit targets and fitted heights | **Fixed:** cleared on board load and when the panel unmounts, so a target measured at another board's camera cannot be used. |

**ABA:** *superseded by O.3.* The playlist-link `fetch` does capture intent across an asynchronous gap, and a selection sequence was added for it. The other paths re-derive.

**Remote player readiness:** no geometry depends on it. The embed heights are fixed by the app (152 and 80 screen px) [S].

## D. Final automatic geometry policy matrix

| Operation | Category | Trigger | State | Mechanism | History | Grouping | Replay | Redo | Freshness | Persistence | Evidence |
|---|---|---|---|---|---|---|---|---|---|---|---|
| Full-screen activation, switch | B | command | record plus facts | helper | recorded | one step | exact | normal | Step 1 | durable | B |
| Full-screen maintenance | C | identity, record, viewport, camera, toolbar, read-only, tool | record S | `mergeRemoteChanges` | outside | — | recomputed | never touched | live recompute; idle, writable, safe, current | durable S (projection unchanged) | B |
| Focus enter plus fit | B | command | record plus facts | helper plus joined height | recorded | one step | exact, incl. fitted height | normal | same call | durable | B |
| Hide search plus fit | B | menu, Find music, return | facts plus record | helper plus joined height | recorded | one step | exact | normal | same call | facts session, h durable | B |
| Show search (incl. full screen, D5) | B | menu, Find music | facts plus record | helper | recorded | one step | exact | normal | — | as above | B |
| Clear music (collapse ends) | B | Reset this panel | config plus facts plus record | helper (`panel` change) | recorded | one step | exact | normal | — | durable | U, B |
| Return-from-Spotify collapse | B | real return for used music | as hide | as hide | recorded | own step | exact | invalidates (a new event) | entity check, one-shot | as hide | U |
| First typed query expansion | A | query empty to non-empty | record | helper | recorded | own step | exact; no re-expansion | invalidates (new) | event only | durable | B |
| Expansion on choice | A | choice | record plus config | the choice's own write | recorded | in the choice | exact | normal | event only | durable | B, U |
| Music zoom fit | C | player resize, height change | record h | `mergeRemoteChanges` | outside | — | corrected if fitted | never touched | fitted-height rule; cleared on load or unmount | durable | B |
| Camera fit (reset, Editor exit, board open, Moment View) | D | events | camera | `setCamera` | outside | — | full-screen maintenance follows | — | — | camera | S, B |
| Editor entry ends full screen | B | mode change | as command | command | recorded own step (existing) | — | exact | invalidates | cleared on re-render | durable | S |

## E. Full-screen maintenance

- **Canonical calculation.** The top is the viewport top plus `AppChromeRect.flushHeight` (height minus the computed top border, which is 0 once flush). The full-screen CSS changes only the border, margin, width and radius. Command, switch, redo and maintenance all use `fullScreenBoundsFor` [S].
- **Reactive inputs:**
  - the active identity (facts plus records);
  - the active record;
  - `getViewportScreenBounds`, which tldraw updates on resize;
  - the camera, through `screenToPage`;
  - the toolbar height signal (a tldraw `atom`);
  - read-only;
  - `isIn('select.idle')`, so that a gesture ending without a record change also re-runs it.
- **Execution boundary.** A microtask after the triggering transaction, never re-entrant. `mergeRemoteChanges` refuses inside an atomic operation anyway.
- **Before any write**, it checks:
  - the editor and board are current, and no board is loading;
  - the panel is visible, unlocked and on the page;
  - it is not read-only (Moment View, board operations);
  - the canvas is safe;
  - no gesture is under way;
  - the geometry and record are valid;
  - the result differs exactly.
- **Equality:** exact. No tolerance is needed: the activation writes once, and replay at the same window writes nothing [B].
- **History.** It never enters the undo history (remote source) and never touches facts or other panels. Redo survives resize, pan and zoom [B].
- **Exit** gives R exactly after several refits [B].
- **Reset layout undo** restores S and the facts exactly in the same moment; then S fills the window; redo is exact [B].
- **Failure.** Rollback is checked. Contained: no history involvement, so nothing to clear. Unverifiable: capture-first save, then the canvas stops [S].
- **Projection.** The `mic:full-screen` memory holds R and the identity, not S, so maintenance causes no memory writes [S].
- **Browser zoom and DPR:** follow from the measured toolbar and viewport [I]; not tested [N].

## F. Music restoration

**Representation** (`presentationRestoration.ts`):

```ts
searchCollapse?: Record<string, { restoreHeight: number }>
```

**Validation** [U]:
- exact shape;
- a finite, positive height;
- Music panels only (`search-collapse-not-music`);
- `restoreHeight` at least the ordinary minimum;
- stale entries are dormant;
- malformed entries refuse ordinary commands, and Reset layout clears them [B].

**Derived visibility:** the search is hidden for Moment View, for focus view, or for (entry and music chosen) (`musicPanelView`, unchanged; the entry is read through `isSearchCollapsed`).

**Supported transitions** [B]:
- R→C→R;
- R→C→F→C→R;
- R→C→S→C→R;
- R→C→F→S→F→C→R;
- Find music under full screen gives the underlying rectangle the larger height (D5);
- collapse with no geometry change (Editor mode, full screen) is still one undoable step.

**Manual resize (D6):** show search gives max(current, `restoreHeight`) [B, both directions]. No delta tracking.

**Ordinary resolution.** `resolveOrdinaryGeometry` now undoes full screen, then focus view, then the collapse, with the same max rule; missing memory is reported. Focus toggling uses `resolvePresentationExit`, which keeps the collapse [U].

**Resets and lifecycle:**
- Restore default size and Reset selected remove the panel's entries.
- Reset layout clears all facts.
- Hide and show the panel keep the collapse.
- Delete leaves a dormant entry, and undo restores it.
- A copy has a new panelId, so no entry.

[B, U]

**Clearing the music** ends the collapse in the same step (`PresentationChange.panel`) [B].

**Missing memory:**
- after reload, the search shows at the durable height and nothing is invented; Show search is refused as `not-applicable`; Restore default size recovers [B];
- A→B→A loses the facts (D7, a known limitation), the same as reload, with no leak to board B [B].

**The legacy Map** entries `search-collapsed` and `height-before-hiding-search` are no longer read or written. `panelSessionState` still keeps the query and search type.

## G. Player fitting

| Step | Mechanism |
|---|---|
| Synchronous target | not possible (C) |
| Post-render measurement | converged in the frame (C) |
| Grouping | same-call join (C) |
| Delayed legitimate adjustments | none remain |

**Environmental maintenance:**
- On a player-block size change (zoom), and on any height change, a fitted panel (focused or collapsed, not full screen) is refitted outside history.
- **"Fitted"**: *superseded by O.2.* The rule that inferred fitting from equal heights was replaced by identity-based tracking of sizes set by hand.
- **Replay:** undo that restores a height fitted at zoom 0.6 while at zoom 1 is corrected to the zoom-1 fit [B].

**Feedback:** the measurement is independent of the current height, the write is a no-op once fitted, and nothing is ever recorded in history [B: two writes for focus, then none on replay].

**Real Spotify:** in the tests the iframe is the real embed (`open.spotify.com/embed`); the heights the fit uses are set by the app. Playback, readiness events, resource switching and DPR were **not verified** [N]. They are required at final integration.

## H. Event-driven expansion

- **First query.** In the field's change handler, empty → non-empty calls the command (own step). Undo stays undone; redo is exact; a remount (hide or show) does not re-expand; a later new event (clear, then type again) does [B].
- **Choice** expands inside its own write [B, U].
- **The read-only queue is retired** (D9). During a board-operation pause the app root is `inert`, so there is no typing or clicking. Moment View hides the search. Choices that arrive later (link answers, API) carry the expansion in their own write. So nothing needed deferring [S].
- **Return-from-Spotify:** a collapse step only for a genuine return after using the player with the same music; never a repeat without new use [U].

## I. Freshness and lifecycle

See Gate 3. In addition:
- **Gestures:** maintenance skips during a drag and catches up when it ends or is cancelled, for full screen and for Music [B].
- **Read-only:** no maintenance during Moment View; it refits afterwards [B].
- **Unsafe canvas:**
  - no maintenance [B];
  - commands refused (Step 1);
  - the amendment refuses through validation (`canvas-unsafe`);
  - expansion refused (helper);
  - the choice expansion goes through the existing ordinary write, which a read-only (unsafe) editor refuses [S].
- **Board transitions:** fit state is cleared; facts come from the load; full screen refits after A→B→A at a new window [B].
- **Editor mode:** windows neither measure nor report. Hide search there records the canvas fact only (`amendment: 'unavailable'`) [B].

## J. Exceptional recovery and persistence

- **The Step 1 contract is unchanged:** validation and no-op before the mark; one bare put; capture-first in memory, with no extra IndexedDB write; containment; unsafe mode.
- **Amendment failure:** see Gate 1. The latest valid state P is captured in memory first [B].
- **Maintenance failure:** rollback is checked, with no history involvement; if unverifiable, a capture-first save, then unsafe [S].
- **No durable schema, archive or localStorage changes.** The `mic:full-screen` projection is unchanged.

## K. Verification (first implementation; superseded by O.6)

| Check | Result |
|---|---|
| `tsc -b --noEmit` (app, browser tests, API) | clean |
| Vitest | 80 files, **751 passed** (739 + 12 new), 0 failed |
| Script tests | 13/13 |
| New `automatic-geometry.spec.ts` | 21 tests; **42/42** over two repeats |
| Step 1, 2 and 3 browser specs | included in the full run below |
| Full Chromium suite | 310 tests: **296 passed, 13 failed, 1 skipped**. The 13 are the verified baseline (11 `music-discovery`, `editor-mode-zoom:178`, `toolbar-menu-columns:59`) with error messages identical to the Step 3 run; the skip is the known debounce fixme. The Step 1, 2 and 3 presentation specs and the new spec all passed in this run. |
| Production build | `npm run build` succeeds. No `__presentation`, `amendHere` or test-command hook in `dist`; the maintenance and flush-height code is present; no dependency or lockfile change; tldraw 3.15.6. |

**Test expectations changed intentionally:**
- **Step 3 spec:** the measured focus command's outcome now carries `amendment` (`toMatchObject`).
- **Units:**
  - fitted Music heights are valid below the hand minimum;
  - choices pass `expandFromStartingHeight`;
  - the Music component harness provides the search commands.

## L. Deviations and remaining decisions

1. **`joinOpenStep`** is an option on the existing helper, not a general amendment API. It is used only by `publishMeasuredHeight` (typed: one panel, one height) and the dev hook.
2. **`heightFittedToContent` (Music).** The app's validity floor no longer applies to Music *heights*, while hand-resizing keeps its minimum. Without it, the fitted focus height (163) was rejected, and a fitted focus view under full screen could not be restored (a latent Step 3 rejection). This is narrow, but it is a rule change; please confirm.
3. **Editor-mode hide search** changes the canvas fact only. The canvas panel is not drawn in Editor mode, so it is not fitted (spare room until shown). Please confirm this as acceptable, or prefer hiding the control in Editor mode.
4. **Hide search while full screen** remembers the underlying height; nothing is fitted, since the panel is full screen.
5. **The temporary diagnostics** in `docs/diagnostics/step4a` and `step4b` are untracked and not part of the change.

No acceptance criterion is known to be unmet.

## M. Step 5 inputs

- **A per-board restoration cache (D7).** On A→B→A today, collapse (and focus) facts are lost; the search shows at the collapsed durable height; Restore default size recovers. The cache must be a *hydration source* for boards being opened, never a second authority for the open board.
- **Reload:** the search height is session-only by design.
- **Stale full-screen memory** after a refused removal followed by an immediate reload: unchanged. Maintenance now fits any hydrated full screen to the current window.
- **Document and projection ordering:** maintenance writes S durably (as before), and the memory is unaffected.
- **Deferred requests:** none remain beyond the reactions and observers described.
- **Real player:**
  - playback continuity across hide and show, focus and full screen;
  - readiness events;
  - resource switching;
  - browser zoom and DPR;
  - the embed's own size changes.

## N. Readiness

**Step 4B complete with specified bounded limitations.** The limitations are:

- **Board switching:** collapse and focus facts are lost on A→B→A, as on reload (D7; Step 5, before merging to main).
- **Real-player behaviour** is not verified (G).
- **Browser zoom and DPR** are not tested.

*Superseded by O:* both points were approved in principle (L.2 with its scope narrowed in O.1; L.3 as is). The final readiness is in O.8: committed with the limitations listed in O.7.

## Final review checklist (§84)

1. Step 3 commit verified (`477d3ed`). ✔
2. Gates performed (C). ✔
3. The amendment has a verified grouping guarantee (same call, write watcher, identity) [B]. ✔
4. The second failure boundary is handled (distinct outcomes; P kept) [B]. ✔
5. The latest valid unsaved state is protected (capture of P) [B]. ✔
6. Full screen follows the window and camera [B]. ✔
7. R stays exact [B]. ✔
8. One owner of collapse (the facts) [S]. ✔
9. The legacy Map is retired [S]. ✔
10. The sequences work [B]. ✔
11. Automatic geometry is in history where meaningful [B]. ✔
12. Replay makes no ordinary decisions [B]. ✔
13. Later events still work [B]. ✔
14. Manual resizing is protected [B]. ✔
15. Obsolete requests are prevented (Gate 3). ✔
16. Gesture cancellation is safe [B]. ✔
17. Unsafe recovery is effective [B]. ✔
18. Writing works [B]. ✔
19. No durable schema change. ✔
20. No second history. ✔
21. No presets. ✔
22. Final tests run against this code (K). ✔
23. Failures classified (K). ✔
24. The board-switch limitation is documented (F, M) [B]. ✔
25. Step 5 dependencies are explicit (M). ✔
## O. Final pre-commit verification

This section is authoritative where it differs from sections A to N. Evidence labels as above.

### O.1 Approved decisions, with the verified scope

**Fitted Music heights below the hand-resizing minimum.** *Corrected in this review:* the exemption was narrower in intent than in effect. Section L.2 applied it to every caller of `checkPanelGeometry`, including arrangement mode, which future layout presets will use. It is now an explicit option, `checkPanelGeometry(..., { allowFittedHeight })`, and it still applies only to Music (`heightFittedToContent`).

The option is set only for:
- presentation-mode publications: commands, their measured heights, remembered rectangles given back;
- maintenance writes;
- restoration-fact checks.

Everywhere else the minimum applies:
- arrangement mode (presets);
- reset mode;
- the API resize (which clamps to the minimum);
- tldraw's native resize (the panel's own minimum).

Evidence:
- [U] default refuses, the option allows (Music only), and the width floor stays;
- [B] an arrangement publication of h 150 is rejected `invalid-geometry`; the API resize to 100 gives 260; a fitted focus view of 163 under full screen is given back exactly.

**Editor-mode hide search** records the canvas fact only; the canvas copy is not drawn there, so nothing is measured. Back in Canvas mode:
- the search stays hidden;
- no restoration information is invented;
- no further undo step is made;
- the facts are coherent;
- undo or Show search recovers it.

[B: "Editor mode: ...", outcome `amendment: 'unavailable'`, rect unchanged, collapsed, then undo.]

**Not changed:** with the numeric rule gone (O.2), Music maintenance fits *any* panel in a fit treatment whose size was not set by hand. So the unfitted collapsed panel is now fitted by maintenance, outside history, once the canvas copy measures it after returning to Canvas mode [I from the mechanism].

**Hide search during full screen** remembers the underlying height and is not fitted while full screen. After full screen ends, the panel is fitted by maintenance when a measurement or record change triggers it [I]. No new recorded fitting step was introduced.

**History amendment:** verified as O.4.

**Environmental maintenance:** verified as O.5.

### O.2 Fitted height or set by hand

**Defect reproduced** [B]. A collapsed panel was fitted to C1 = 320, set by hand to M, then set by hand to exactly 320. At zoom 0.7 it was pulled to 276. The rule "a height the app fitted this visit, or the last target" treated an equal number as intent.

**Correction: identity, not numbers (`App.tsx`).** tldraw history puts back the very record objects that were current before (Step 4A, [R]), so a record's provenance can be kept with the object:
- **The tracker.** A store side effect marks a *new* Music record "set by hand" when its size changed through anything but the app's own presentation writes, or when it keeps the size of a record that was. App writes are identified by `isPresentationWriteInProgress()` around the helper's `store.put` and the maintenance write.
- **Records history puts back** have been seen before and keep their mark unchanged.
- **After a command (`carryHandSizes`):**
  - the mark is kept where a command kept the size (hide, show, stacking);
  - a rectangle a command remembers from a marked record is marked;
  - a record given back from such a rectangle is marked. Remembered rectangles are also preserved by identity through undo and redo.
- **Maintenance** never refits a marked record. The fitted-heights list and the last-target rule are removed.

**Ownership and lifetime:**
- `handSizedRef` and `seenRecordsRef` are WeakSets keyed by record objects, for the page lifetime, and need no clearing.
- `fitTargetsRef` holds the measurement only: cleared on board load and on unmount; the panel reports afresh on mount.

**Results [B "fitted or set by hand"]:**

| Case | Result |
|---|---|
| Native resize to M | kept through a zoom |
| Set by hand to exactly C1 (API resize: a native drag cannot land on a fractional height) | kept through a zoom |
| Undo of a resize, back to the fitted record at another zoom | refitted |
| Redo, back to the record set by hand | kept |
| Size set by hand, through focus view and full screen round trips | kept |
| Fitted panel hidden and shown (a remount) | still fitted; follows the zoom |
| Collision with a *previously* fitted height | inherently excluded: a record set by hand is never "fitted", whatever its number |

**Questions answered:**

1. **What is tracked:** individual Music shape *record objects* (and remembered-rectangle objects in the facts) whose size the person set. It is tracked per record, not per panel or per number.
2. **Where it is stored:** two in-memory WeakSets in `App.tsx`, not in the board, the facts or history. Nothing authoritative is copied: the geometry stays in the record.
3. **Native resize versus automatic fitting:** the app's fitting and maintenance writes run inside `runAsPresentationWrite`, so the tracker skips them. tldraw's resize tool writes new records with a changed size outside that scope, so they are marked [B, native drag on `selection.resize.bottom`].
4. **API resize** (`panel.resize`) is an ordinary write with a changed size, so it is marked as set by hand [B]. Selection expansion inside a choice is also "a size change outside presentation writes". It only happens from the starting height, outside any fit treatment, so the mark has no effect there [I].
5. **Undo and redo** put back record objects that were already seen, and the tracker leaves their mark as it was.
6. **A fitted rectangle put back** by history is an unmarked object, so maintenance refits it for the current zoom [B].
7. **A rectangle set by hand that is put back** is a marked object, so it is kept [B].
8. **Equal to an earlier fitted height:** irrelevant, because classification never compares heights [B].
9. **Why identity is sound here although it was unsafe for staleness (Step 1 ABA).** For *staleness*, identity fails because undo can put back the very object an old request saw, making the request look fresh. Here the question is the reverse: *what was this exact record?* Undo putting back the same object is precisely what lets its classification come back with it. New edits always create new objects. An object can only be "seen again" if history or the app put it back, and in both cases its earlier classification is the correct one.
10. **Unmount and remount** (hide and show, Editor mode) do not touch the WeakSets. The measurement target is dropped on unmount and re-reported on mount [B: hide and show of a fitted panel, then zoom].
11. **Hidden and shown:** the same size, so the mark (or its absence) carries over through `carryHandSizes` [B].
12. **Canvas and Editor mode:** Editor windows neither measure nor report. Records are unchanged by mode switches, so marks persist [S]. A size set in an Editor window is window-local and does not touch the record [S, existing].
13. **Board switching:** the fit targets are cleared. The WeakSets need no clearing: another board's records are different objects, and a board reloaded from storage gets new objects (so its provenance is unknown, as after a reload).

**Remaining limitation (reload):** provenance is session-only. After a reload, a Music panel in a fit treatment whose height was set by hand in an earlier session is treated as fitted, so a later zoom can refit it. This is the same as before Step 4. Only focus view survives a reload (collapse facts do not). Recorded for Step 5.

### O.3 Asynchronous selection freshness

**Defect reproduced in reasoning, now covered by tests.** A playlist link `fetch` holds intent across an asynchronous gap, and the panel-id check alone did not order requests.

**Correction:** a selection sequence in `spotifyState` (narrow; not durable; not global). Every choice, clearing the music, opening another board, and the Music panel leaving or returning moves it on. A link's answer is applied only if nothing moved it while Spotify answered. Choices are also refused while the canvas is stopped. [U, "Choosing music: the latest choice stands"]:

| Scenario | Result |
|---|---|
| Link A pending, link B answered first, then A answers | B stands; A writes nothing (no expansion, fit, facts, history or save, since nothing is written) |
| Pending link, then a choice from the results | the choice stands |
| Pending link, then clearing the music | stays cleared |
| Board A → B → A, then the old answer | dropped |
| Panel deleted, deletion undone, then the old answer | dropped (the same panel id does not bring back the intent) |
| Stopped canvas | a choice is not written |

**Where and what [S]:**
- `selectionRef` in `useSpotifyState` is one sequence per app session, for the active board's Music choice. One Music panel is allowed per board.
- New intents that move it on: `chooseBoardPlaylist` and `chooseBoardTrack` (results, curated playlists, a link's own answer), `removeMusic` (including the panel's Reset), the start of every link load, a board change, and the Music panel id appearing or disappearing.
- When a link's answer arrives, its number must still be current; then the existing panel-id check applies.
- **Undo and redo** of a choice are tldraw record changes, not intents, so they do not move the sequence. A pending link answering after an undo still applies if nothing else moved the sequence, as a newer action than the undo [I; not separately tested].
- **No request cancellation** is used (the `fetch` is not aborted); only the result is checked.
- **Panel component unmount** does not affect it: the hook lives in the app state, not in the panel [S].
- **No obsolete answer writes anything**, so music, geometry, facts, history and the saved board are all unchanged: every refused case asserts that `updateConfig` was not called [U].

**Return from Spotify.** The use belongs to the music the player had. A change of music clears it, even a change back to the same music. Cases [U]:
- music A used, changed to B, back to A, return: no collapse;
- a new use and return: collapse;
- repeated returns without a new use: nothing (the existing one-shot test);
- board switch: reset (existing code; not separately tested);
- undo of an automatic collapse, then a return without a new use: nothing, because the use was already consumed (one-shot) [U, the repeated-return case];
- a later genuine use and return: one recorded collapse [U].

**Conclusion:** one bounded sequence was needed (for the link fetch). No other path captures state across a gap; they re-derive.

### O.4 Amendment verification

- **Mark-only operations.** tldraw 3.15.6 makes stopping points only through `Editor.markHistoryStoppingPoint` and `Editor.mark` (the only callers of `history._mark`) [S]. Both are now shadowed on the editor instance during the window, as public methods, restored in `finally`. A mark alone gives `skipped: intervening-mark` [B]. The guarantee no longer rests on a source search.
- **Re-entrancy, found and fixed.** With the numeric rule gone, the Music panel's observer, run by `flushSync`, reported a measurement and maintenance wrote *inside* the window. The watcher correctly skipped the amendment [B, before the fix]. Music maintenance now writes in a microtask, after the triggering call, as full-screen maintenance always did. The measurement callbacks write nothing synchronously [S, B].
- **Watcher cleanup [B].** Across intervening-mark, intervening-write, no-op, unavailable, measurement exception, validation rejection, applied and contained failure:
  - side-effect registrations and disposals balance (net 0);
  - no shadowed method remains on the editor.
  - The unsafe path uses the same `finally` [S].
- **Temporary frame style [B].** After measured commands, the panel frame's style equals the record's height (React's); restored in `finally` for every exit [S].
- **Convergence.** Four passes now *bound* the work. An answer not settled by then returns `undefined` (`unavailable`, provisional presentation kept), never the last guess [S]. The gate diagnostic showed the measured height equal to the settled one (320) [D gate1-measure]; the number of passes was not instrumented.
- **Remaining uncertainty:** `flushSync` while React is rendering would be a no-op. The class check then reports `unavailable` [S]. No such caller exists.

### O.5 Maintenance verification

- **Remote source.** The history interceptor ignores non-`user` sources (`HistoryManager.ts:44–45`) [S]. Store side effects and `store.listen({ source: 'all' })` see remote writes, so the debounced save, the hidden-tab save and the unsaved tracker all observe them [S, B].
- **Persistence [B].** With no other edit:
  - a full-screen refit after a window resize is in the saved board (shape geometry, not only the camera);
  - so is a Music zoom fit.
- **Capture-first [B].** A valid maintenance write was followed by one whose rollback could not be shown. The canvas stopped with saving suspended, and the board as saved is the valid write's rectangle, not the rejected one. Writing still works.
- **Fault injection [B]:**

  | Failure | Result |
  |---|---|
  | Before-change handler throws | records, facts, undo and redo unchanged; the saved board unchanged; canvas safe; works again once the cause is gone |
  | After-change handler throws | as above |
  | Unverifiable rollback | `unsafe: maintenance-not-restored`, saving suspended, further maintenance blocked |

- **Loop, found and fixed.** An after-change failure rolled the record back, which woke the reaction, which retried: a microtask loop that hung the page [B, before the fix]. A contained failure is now not retried for the same record and target; any new input retries. Measured: one attempt [B].
- **Gestures and lifecycle [B, S]:**
  - blocked during translation (tested) and during resize and rotation (the same `select.idle` rule);
  - blocked in Moment View and while a board loads;
  - blocked when unsafe;
  - resumes on cancellation without a record change (tested for full screen and Music).

### O.6 Final results (on the code being committed)

| Check | Result |
|---|---|
| `tsc -b --noEmit` | clean |
| Vitest | 80 files, **755 passed**, 0 failed |
| Script tests | 13/13 |
| `automatic-geometry.spec.ts` | **31 tests, all passed** in the full run below (the new groups were also run on their own while being written) |
| Step 3 `presentation-integration.spec.ts`, tolerance removed | 58/58 over two repeats; exact comparisons only |
| Full Chromium suite | **320 tests: 306 passed, 13 failed, 1 skipped** (13.9 min), on this exact code. In this run: Step 1 publication 8/8, Step 2 restoration 15/15, Step 3 integration 29/29, Step 4 automatic geometry 31/31; Music discovery 21 run (11 the known failures), boards 13, Moment View 15, undo 6. The 13 failures are the verified baseline (11 `music-discovery`, `editor-mode-zoom:178`, `toolbar-menu-columns:59`); every failure message matches the Step 3 run. The two intermittent tests (images collection, notes-editor picture) passed this time. The skip is the known debounce fixme. |
| Production build | `npm run build` succeeds on this code. No `__presentation`, `amendHere` or test-command hook in `dist`; the maintenance code is present; `package.json` and the lockfile are unchanged from `477d3ed`; tldraw 3.15.6. |

**Step 3 tolerance (§30):** `expectSame` is now an exact comparison. Where the window or camera changes, the Step 4 spec asserts the rectangle that fills the window.

### O.7 Limitations (accepted for this checkpoint; not resolved)

**Step 5:**
- restoration facts lost on A→B→A;
- restoration lifecycle and hydration ordering;
- stale full-screen memory after a failed removal followed by an immediate reload;
- consistency between document persistence and the browser-local projections.

**Step 6 or final integration:**
- Spotify playback continuity, readiness and resource switching;
- browser zoom and DPR;
- the remaining end-to-end checks.

**Before merging into main:**
- the nested-panel hide restriction;
- the unresolved intermittent browser failures;
- confirming the presentation architecture is ready for layout presets.

**Details:**

- Collapse and focus facts are lost on a board switch (D7; Step 5, before merging to main).
- Search restoration is session-only across a reload, as is hand-set provenance (O.2).
- Stale full-screen browser memory after a failed removal followed by an immediate reload (Step 5).
- Real Spotify playback, readiness and resource switching are not verified.
- Browser zoom and DPR are not verified.
- The verified unrelated baseline failures, and the debounce-related skip.
- The possibly unnecessary refusal to hide a nested (grouped) panel, from the Step 3 review, to revisit before merging to main.

### O.8 Acceptance criteria and commit

**Acceptance criteria** (from the pre-commit prompt §33):

| # | Criterion | Evidence |
|---|---|---|
| 1 | Decisions incorporated | O.1 |
| 2–3 | Fitted-height collisions and remounts verified; manual geometry protected | O.2 [B] |
| 4–5 | Obsolete selection answers and selection ABA handled | O.3 [U] |
| 6 | Amendment association established | O.4 [B]; marks and writes both watched |
| 7 | Measurement resources cleaned up | O.4 [B] |
| 8 | Maintenance persistence and recovery verified | O.5 [B] |
| 9 | Regressions found in review corrected | validation scope, collision, re-entrancy, retry loop, selection order |
| 10–11 | Permanent tests, TypeScript and build pass | O.6 |
| 12 | Step 1 contract intact | O.4; helper unchanged except `joinOpenStep` and the write scope |
| 13 | No competing restoration or history system | WeakSets hold classification only; history is tldraw's |
| 14 | No schema or archive change | [S] |
| 15 | Limitations documented | O.7 |

**No criterion is known to be unmet.**

**Commit.** Committed to `feature/canvas-layout-presets` as the Step 4B commit following `477d3ed`. The commit hash is reported by Git in the final response; it cannot be written into the commit that contains this report.
