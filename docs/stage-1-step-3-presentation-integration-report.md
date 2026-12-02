# Stage 1, Step 3: production integration of history-aware presentation restoration

## A. Executive summary

**What was migrated.** Every production command that changes how a panel is presented now runs on the Step 2 restoration model and publishes through the Step 1 grouped helper. Each command is planned as one change covering:

- geometry, rotation and focus view;
- visibility and stacking order;
- selection;
- the restoration facts.

The commands are:

- full screen on, off and switching between panels;
- focus view on and off;
- restore default size;
- reset the selected panel;
- reset the panel layout;
- hide and show;
- `myStates.dispatch` for `panel.setFocusView` and `panel.setVisible`.

**Legacy state.** The legacy React state, refs and browser-memory writer are retired. Full-screen identity is now derived from the records. Browser memory is now only a projection of the restoration facts.

**Coordinated activation is complete.** Board open hydrates the facts inside the load, with no undo entry, and starts a projection for that board only. It stops the outgoing board's projection first. Board deletion also retires that board's memory.

**Acceptance criteria.** They are met, with two qualifications recorded in section M:

- panels inside groups are refused presentation commands instead of being expanded incorrectly;
- the Music focus-view player fit and the full-screen window refit stay outside undo history, unchanged, for Step 4.

**Blockers.** No material blockers remain.

**Ready to commit:** yes, subject to review. The work is uncommitted, as instructed.

## B. Repository and scope

| Item | Value |
|---|---|
| Branch | `feature/canvas-layout-presets` |
| Worktree | `C:\local-dev\my-states-canvas-layout-presets` |
| Verified Step 2 commit | `d0dd7b9` "Keep full-screen and focus restore rectangles in undo history with the geometry" (Step 1 `99e3586` below it) |
| Starting HEAD / current HEAD | `d0dd7b9` / `d0dd7b9` (nothing committed) |

**Files changed:**

- **Modified:**
  - `src/App.tsx`
  - `src/presentationPublication.ts`
  - `src/presentationRestoration.ts`
  - `src/presentationRestoration.test.ts`
  - `src/canvasApi.ts`
  - `src/boardState.ts`
  - `src/global.d.ts`
  - `browser-tests/presentation-restoration.spec.ts`
- **New:**
  - `src/presentationCommands.ts`
  - `src/presentationCommands.test.ts`
  - `browser-tests/presentation-integration.spec.ts`
  - this report

**Preserved, not staged and not to be committed with Step 3:**

- `docs/diagnostics/` (including the Step 3 baseline diagnostics, `docs/diagnostics/step3-baseline/`);
- `docs/stage-1-presentation-history-report.md`;
- `docs/stage-1-presentation-history-follow-up-assessment.md`;
- `docs/stage-1-publication-safety-assessment.md`.

The original checkout (`C:\local-dev\music-images-canvas`) was read only.

## C. Final production architecture

**Ownership:**

- **Shape records** own each panel's current geometry, rotation, visibility, focus-view flag and stacking index.
- **`instance_page_state.meta.myStatesPresentation`** owns the restoration facts: the active full-screen panel and the remembered rectangles. It is in tldraw's undo history with the geometry.
- **Derived state:**
  - `useActiveFullScreenPanelId` gives the full-screen panel for React;
  - `isPanelFullScreen` reads it;
  - panels, Writing mode and the Music fit read it from there.
- **localStorage** `mic:full-screen:<boardId>` is a projection only.

**Command preparation** (`src/presentationCommands.ts`, new):

- `readCommandInputs(editor)` takes a read-only snapshot. It covers the facts plus, for each panel: geometry, rotation, visibility, focus view, whether it sits on the page, and the index that would bring it to the front.
- Pure planners (`planFullScreenToggle`, `planFocusToggle`, `planRestoreDefault`, `planResetLayout`, `planHide`, `planShow`) return either a ready change or a refusal.
- Every planner starts from `withoutStaleEntries(facts, panels)`, so dormant entries are dropped only as part of a published change.
- Nothing in this module writes.

**Grouped publication** (`App.tsx` `runPresentationCommand`):

1. Check that the canvas can change.
2. Read inputs and plan.
3. Run `preparePresentation`, then `publishPresentation`, from Step 1: validate, no-op check, capture-first save, one mark, one `store.put`, then containment.
4. Show a person-readable message for any refusal.

Every command returns `{ ok, reason }`, which the API reports.

**Projection.** `startFullScreenMemoryProjection(editor, boardId, …)`:

- writes or removes the board's memory only when the valid, live facts name a visible panel that is on the page;
- never writes while the board is loading, while the canvas cannot be saved, or when the editor shows a different board;
- shows a message if the write fails.

**Lifecycle.** `restoreCanvas` runs in this order:

1. Stop the outgoing projection.
2. Run `loadSnapshot`.
3. Hydrate the facts in the same ignored-history run.
4. Run `clearHistory`, then `markSaved`.
5. Start the incoming board's projection.

## D. Production command migration

| Command (entry points) | Previous | Now | Facts | History | Limitations |
|---|---|---|---|---|---|
| Full screen on (panel menu, Writing header) | `fullScreenPanelId` state + `previousPanelGeometryRef` + memory effect; bring-to-front a separate write | `planFullScreenToggle` → grouped publish, front index in the same change | `fullScreen` set to the current rect (rotation included) | one step | grouped panels refused (`nested`) |
| Full screen off (menu "Restore previous panel size", toggle) | ref or browser memory | remembered rect from facts | `fullScreen` removed | one step | none |
| Full screen on B while A is full screen | A restored by a separate path | one change: A restored, B expanded and to the front | `fullScreen` moved to B | one step | if A's rect fails validation, whole operation refused |
| Focus view on (Music) | `preFocusPanelGeometryRef`, separate bring-to-front | one change, x clamped into view, to the front | `focus[id]` set (from under full screen if on; full screen ends) | one step | none |
| Focus view off (Music) | ref, or default size | remembered rect; if full screen on top, both left at once | entry removed | one step | missing memory → default size where it stands (manual fallback) |
| Focus view (Images, Video) | flag toggle | flag only | none | one step | none |
| Restore default size (panel menu) | geometry write; facts not touched | canonical place and size, out of focus view and full screen | panel's own entries removed | one step | refused (`invalid-restoration-state`) when the facts as a whole are malformed; Reset layout recovers (section P) |
| Reset selected panel (toolbar) | geometry write | default size in place, out of focus view and full screen | panel's own entries removed | one step | — |
| Reset panel layout (toolbar) | per-panel writes + state reset | one change in `reset` mode: canonical, upright, shown, unlocked, nothing selected | all facts cleared (malformed included) | one step; camera fit is not a step | — |
| Hide (panel menu, `panel.setVisible`) | flag + separate state clear | one change; full-screen panel restored to its rect as it hides | `fullScreen` removed if it was this panel | one step | — |
| Show (Panels menu, `panel.setVisible`) | flag + separate bring-to-front | one change, to the front | none | one step | — |
| `panel.setFocusView` (API) | direct flag write | the focus toggle above | as above | one step | `unchanged` when already in the requested state |
| Delete (panel menu, Delete key) | `deleteShapes` + state clear | `deleteShapes` only | entries left dormant (deletion contract) | one step | — |

## E. Presentation behaviour

Each behaviour is tested in `browser-tests/presentation-integration.spec.ts` through the real commands: menus where a person can reach them, otherwise `window.__presentation.commands()` (development builds only), which calls the same functions.

- **Full-screen activation and restoration:**
  - the menu expands the panel and the facts hold R;
  - the menu brings back exactly R, and the memory is cleared;
  - undo and redo of each restores geometry, facts and memory together;
  - history restores the records exactly, checked in the same moment as the undo. *Corrected in section P:* the refit can then re-fit the full-screen panel to the window by about a pixel, or by more after a camera change. That happens outside history, for Step 4.
- **Switching:**
  - one call restores Writing and expands Images in front;
  - one undo restores both records and both indexes;
  - redo returns the switched state.
- **Geometry-changing focus (Music):**
  - enter gives 520×210 and remembers R;
  - undo, redo, leave and undo-of-leave all behave as expected.
- **Visual-only focus (Images):** the flag only, no facts, and the rectangle is unchanged. Under full screen, toggling the view leaves full screen on.
- **Nested presentations:**
  - R→F→S→leave full screen gives F, then leave focus gives R;
  - R→F→S→leave focus leaves both in one step, and undo returns S with both rects;
  - R→S→focus ends full screen and remembers R, then leave focus gives R.
- **Missing-memory fallback:** after a reload with Music in focus view and no facts, leaving focus gives the default size (460×720) where the panel stands. No rect is invented, and undo works.
- **Resets:** restore default size on one panel keeps the others' facts. On a focused panel, it clears that entry and keeps another panel's full screen. On the full-screen panel, it ends full screen. Reset selected and reset layout each clear what they should in one step.
- **Visibility:**
  - hiding the full-screen panel restores R, hides it and ends full screen, and the memory is cleared;
  - showing it gives the ordinary panel, and two undos give back S;
  - a hidden Music panel keeps its focus view and remembered rect.
- **Rotated panels:**
  - full screen keeps rotation 0.3, and the memory includes it;
  - after a reload the panel is still full screen and rotated;
  - restore gives back R with rotation 0.3;
  - Music focus on a rotated panel keeps rotation both ways.
- **Grouped (nested) panels:** refused with a message, and the records are unchanged.

## F. Stacking order and history

`PresentationChange` gained `index?: IndexKey` (and `rotation?`). `readCommandInputs` computes `editor.getHighestIndexForParent(parentId)` for any panel not already at the front. Planners put that index on the panel being expanded, focused or shown, and `preparePresentation` writes it into the same record as the geometry. Stacking is therefore part of the one `store.put` and the one undo step, with no separate bring-to-front write.

The browser tests confirm the switch case: after the switch, Images' index is above Writing's. One undo restores both indexes exactly, and redo reapplies them.

**Helper extensions:**

- `PrepareOptions.mode`:
  - `presentation` allows rotated panels;
  - `arrangement` keeps the Step 1 upright rule for future presets;
  - `reset` allows nested, locked and hidden panels so Reset layout stays a recovery path.
- `PrepareOptions.selectedShapeIds` lets reset and hide clear the selection in the same change.

## G. Legacy state retirement

**Retired from `App.tsx`:**

- the `fullScreenPanelId` `useState` and its setters;
- `previousPanelGeometryRef`;
- `preFocusPanelGeometryRef`;
- the effect that wrote `mic:full-screen` from React state;
- the board-open code that read memory into the refs;
- the separate bring-to-front calls in full screen, focus and show.

A search of `src/` for `previousPanelGeometryRef`, `preFocusPanelGeometryRef` and `setFullScreenPanelId` finds nothing.

`rememberFullScreen` and `forgetFullScreen` are called only from `presentationRestoration.ts` (the projection) and from `boardState.ts` (board deletion, `forgetFullScreen`). `readFullScreen` is called only by hydration.

## H. Hydration, projection and lifecycle

**Board open** (`restoreCanvas`):

1. Stop the previous projection and set `restoringCanvasRef`.
2. Run `loadSnapshot` and `initialiseRestorationState(readHydratedRestorationState(boardId, panels))` in one `editor.run` with `history: 'ignore'` and the restore write guard. The facts arrive with the board and never form an undo entry.
3. Run `clearHistory`, record the board id, and mark it saved.
4. Clear the loading flag and start the new board's projection.

**Legacy compatibility.** Existing `mic:full-screen:<id>` values are read as before, including those without rotation (taken as 0). Values that do not fit a panel on the board are not hydrated.

**Board isolation:**

- the projection checks `currentBoardId() === boardId` before each write, and does not write while the board is loading;
- tested: A→B→A through the board picker, with B's own full screen and B undone to empty, leaves A's memory untouched;
- A comes back full screen and restores by hand to its canonical rect;
- a new board starts empty.

**Board deletion.** `boardState.remove` calls `forgetFullScreen(boardId)`.

**Duplicated, imported and shared boards.** These get new ids, so they have no memory. This was checked by reading the source, plus the boards and share-receiver regression specs. No separate Step 3 test was added.

**Reload:**

- full screen on gives on after reload;
- off gives off;
- undo of activation gives off;
- undo of exit gives on;
- undo history is empty after reload.

**Persistence ordering.** Capture-first is unchanged. The test counts at most two board writes: the debounced save plus the possible refit. None comes before the change, and a rejected command adds none.

**Projection failure.** With `setItem` throwing, the change stays published and undoable. The message "did not keep the full-screen setting" appears, and nothing is stored.

A failed *removal* is covered in section P: there is a separate message, and a stale-memory limitation remains for Step 5.

## I. Dormant entries, deletion and duplication

- **Deletion is tldraw's own.** It uses the menu or the Delete key, makes one step, and leaves the panel's entries in the facts. While the panel is gone, nothing reads them: `getActiveFullScreenPanelId` requires a visible panel that is on the page, and the projection removes the memory.
- **Tidying happens only inside a change.** The next published command drops dormant entries in its own change, for example full screen on Images after Writing was deleted.
- **Undo brings everything back.** Undoing both steps restores the deleted panel and its entries, and restoring then gives back the exact R. A deleted focused Music panel is the same.
- **Duplication.** A copy of a full-screen panel gets a new panelId, so it has no facts. The original's facts are unchanged. Restore default size on the copy is the way out of its copied size.

## J. Automatic geometry interactions

**Existing mechanisms:**

- the full-screen window refit (App effect);
- Music `fitPanelToPlayer` through `setPanelHeight`, covering focus-view fit and search hiding;
- `expandPanelFromStartingHeight`, after first content;
- the camera fit after Reset layout.

**Changes needed for the migration.** The refit effect now:

- reads the derived full-screen panel;
- skips a hidden panel;
- skips when the panel already fills the window, so undo and redo at the same window size write nothing;
- does nothing while the canvas is unsafe;
- keeps `history: 'ignore'`.

`setPanelHeight` and `expandPanelFromStartingHeight` are unchanged in Step 3. They keep their Step 1 unsafe-canvas guard and `history: 'ignore'`.

**History feedback observed:**

- *Reset layout undo.* Reset layout fits the camera. Undoing it brings back a full-screen panel whose page rect matched the old camera, so the refit re-fills the window, ignored by history. This is visible as a different y after undo. The test now expects the window fill, not the old y.
- *Refit after undo or redo.* A full-screen panel restored by undo or redo is re-fitted to the window as measured then, which can differ by 1 px from the recorded rectangle.
- *History stomping.* Ignored refit writes can be overwritten by later undo and redo, because history diffs hold full records. This is the known Step 4 problem, unchanged.

**Remaining for Step 4:** see section N. The automatic resizing policy is **not** resolved by Step 3.

## K. Exceptional failure containment

Production fault tests inject an `after-change` failure on the page state during the publish. They cover:

- full screen on;
- a full-screen switch;
- Music focus on;
- restore default size.

**Recovery outcomes.** Each operation:

- returns `{ ok: false, reason: 'contained' }`;
- leaves the records and facts of all three panels as they were;
- leaves the memory unchanged;
- clears undo and redo, and shows the cleared-history message;
- carries on: the same command then works.

Earlier unsaved changes (a moved panel) are saved, not lost. Text typed just before stays in the note.

**When containment itself fails** (`clearHistory` throws), the canvas stops. These then return `canvas-unsafe` and change nothing:

- full screen;
- the switch;
- focus;
- restore default size;
- hide;
- show;
- reset layout.

The API is refused with "canvas is paused", and the memory is untouched. Typing in the open note still works.

## L. Verification

*These are the results of the initial Step 3 run, kept for the record. The final results on the committed code are in section P.6.*

| Check | Result |
|---|---|
| `tsc -b --noEmit` | clean |
| Vitest, full | 79 files, 723/723 (full run); new planners file `presentationCommands.test.ts` 14/14, run after it was added |
| `presentation-integration.spec.ts` (new, production commands) | 24 tests; 72/72 over three repeats on the final code |
| `presentation-restoration.spec.ts` (Step 2, updated for activation) | 15/15 |
| `presentation-publication.spec.ts` (Step 1) | 8/8 |
| Full Chromium browser suite (283 tests, run before the last two integration tests were added) | 269 passed, 13 failed, 1 skipped; the failures are listed below |
| `vite build` | succeeds; `__presentation` and the test command hook absent from `dist`; projection present |

**Verified by source inspection:**

- legacy writers retired (G);
- duplicated, imported and shared boards carry no memory (new ids);
- no board schema or archive change;
- no presets.

**Verified by unit tests:**

- planners (`presentationCommands.test.ts`, 14): every command's change, refusals, dormant-entry tidying, and the switch planned as one change;
- restoration model (`presentationRestoration.test.ts`, 28): rotated rects valid, and hidden panels never active.

**Verified by production browser tests:** everything in E, F, H, I and K, plus:

- the grouped refusal;
- the switch refused whole when the first panel cannot go back;
- Editor mode (an expanded panel goes back as one step and focus facts are kept);
- Moment View (no change to records, facts or history);
- capture-first write count.

**Inferred:** the Video focus view behaves as Images (same `focusViewResizes` rule; not separately driven).

**Not verified:** a real storage-quota failure (simulated with a throwing `setItem`); touch input.

**Deferred to Step 4:** history behaviour of the refit, the Music fit and the starting-height expansion.

**Full-suite failures, all outside Step 3:**

- **Known baseline failures (12).** These failed identically in the pre-Step 3 baseline:
  - `editor-mode-zoom.spec.ts:178` (Editor focus-view size);
  - 11 tests in `music-discovery.spec.ts`.
- **The skipped test (1)** is the `boards.spec.ts` fixme.
- **`toolbar-menu-columns.spec.ts:59` (narrow menu).** It fails consistently, 3/3: at 360×520 px the toolbar is wider than the window, so the options button is off-screen.
  - **Cause, attributed but not reproduced:** commit `7f32491` ("adjust name board in dropdown", before Step 1) changed the toolbar's board-name styling in `app-chrome.css` after this spec was last updated. Step 3 changes no CSS, no toolbar component and no toolbar props; the only toolbar-adjacent line moved is Reset layout's camera fit.
  - **Baseline attempt:** I tried to rerun the spec at `d0dd7b9` from a scratch export, without a new worktree or branch. The exported app did not load: every test, including ones that pass here, timed out opening the app. So the failure was **not reproduced at the baseline**, and this attribution is reasoned from the diff and the screenshot.
- **Screenshots.** The toolbar specs rewrite `docs/screenshots/*`. These were restored with `git restore docs/screenshots` and are unchanged.

**Flake found and resolved in the new spec.** After an undo or redo that brings full screen back, the refit effect re-fits the panel to the window as measured at that moment. That can differ by 1 px from the recorded rectangle (fractional page coordinates, toolbar measured after the fact).

- The integration tests compare a full-screen panel's rectangle within ±1 px. *Tightened in section P:* the tolerance now applies only after the refit has run, and history's own result is checked exactly first.
- Everything else is compared exactly: facts, stacking, focus view, visibility, and the other panels.
- This is the refit-outside-history interplay recorded for Step 4 (section N).

## M. Deviations and remaining decisions

**Authorised behaviour changes, as specified:**

- full screen on B while A is full screen restores A and expands B in one step, refused whole if A cannot be restored;
- leaving focus under full screen leaves both;
- focus from full screen ends full screen and remembers R;
- the missing-memory fallback is explicit.

**Decisions made without explicit guidance:**

1. **Hiding a full-screen panel ends its full screen** in the same step. The baseline hid the panel but left it as the full-screen panel in React state, which then went stale. With derived identity, a hidden panel cannot be the visible full-screen panel, so ending full screen is the coherent reading. Showing the panel again gives the ordinary panel.
2. **Grouped panels are refused presentation commands** (`nested`, with a message). In the baseline these commands wrote page coordinates into a group-relative shape and misplaced the panel, so no working behaviour is removed. Reset layout still works on them (`reset` mode).
3. **Rotation is preserved, not normalised.**
   - Restore rects accept any finite rotation, and `presentation` mode allows rotated panels.
   - The upright rule stays for `arrangement`, the future presets.
   - Valid rotated memory is hydrated.
   - Two Step 2 unit expectations changed for this reason (rotated rect valid; tilted memory hydrated with its rotation).
4. **Malformed facts as a whole.** *Corrected in the pre-commit review (section P).* As first written, Restore default size, Reset selected, visual-only focus and Show published their geometry and left the malformed facts in place, because publication accepts malformed facts that do not change. Every ordinary command now refuses malformed facts before any write. Reset layout is the one recovery path.
5. **Test-only command access.** The development-only `__presentation.commands()` reaches the real command functions where no control is reachable (a full-screen panel covers the other panels' menus). It is absent from production builds.

**Acceptance criteria not fully satisfied:** none known. The Music focus-view fit adjusts height outside history after focus is entered. This is unchanged and listed for Step 4.

## N. Step 4 implementation inputs

| Operation | Trigger | Source | Geometry | History now | Restoration facts | Undo/redo | Timing | Stale request exposure |
|---|---|---|---|---|---|---|---|---|
| Full-screen refit | full-screen panel id or toolbar bottom changes | `App.tsx` refit effect | full-screen panel x, y, w, h | `ignore` | none (the facts hold R, not S) | after undo or redo that re-activates, re-fills if the window differs; later undo can overwrite the refit | React effect after render | low: re-reads the records and skips no-ops and hidden panels |
| Music player fit | focus view on or music changes; search hidden | `SpotifyPanel.tsx` `fitPanelToPlayer` → `setPanelHeight` | Music h | `ignore` | focus entry holds R, so the fitted height is not remembered (by design) | undo of focus entry restores R; redo restores 520×210 and the fit re-runs | layout effect | medium: measures the DOM, which may be from before an undo |
| Starting-height expansion | first content in a panel | `panelStore.expandPanelFromStartingHeight` | h | `ignore` | none | later undo can overwrite | queued while read-only | medium: queue survives a read-only period |
| Camera fit after reset | Reset layout | `fitBoundsInUsableViewport` | camera only | not a step | none | triggers the full-screen refit on undo of reset | synchronous | none |

**Step 4 needs to decide:**

- whether each automatic adjustment joins the step that caused it, becomes its own step, or stays out of history;
- how to stop later undo and redo from overwriting ignored writes;
- whether the Music fit should be part of the focus-entry change.

## O. Readiness recommendation

*Superseded by section P.8, after the pre-commit review.*

**Step 3 complete and ready to commit**, subject to the reviewer's acceptance of three points:

1. the decisions in M.1 to M.4;
2. the `toolbar-menu-columns` failure. *Superseded by section P:* it is now verified at the baseline and introduced by `7f32491`.
3. the refit 1 px rounding, left for Step 4.

The implementation is uncommitted. Nothing is staged, and the unrelated reports and diagnostics are untouched.

## Final review checklist (section 67)

1. Step 2 commit verified: `d0dd7b9`. ✔
2. Current geometry stays authoritative in shape records. ✔
3. Restoration facts have one owner: the page-state meta. ✔
4. No legacy restoration refs are active (search clean). ✔
5. Full-screen identity is derived (`useActiveFullScreenPanelId`). ✔
6. No legacy browser-memory writer competes with the projection. ✔
7. Geometry and facts share one undo history (one step per command, tested). ✔
8. Full-screen switching is coherent: one step, refused whole on failure. ✔
9. Nested restoration works (three sequences tested). ✔
10. The manual missing-memory fallback is available. ✔
11. Stacking order is included in the grouped change. ✔
12. Dormant entries are handled safely: kept on delete, tidied only in changes. ✔
13. Board hydration happens inside the load, with ignored history. ✔
14. The outgoing projection is stopped before load and checks the board id. ✔
15. Rejected operations cannot become durable through projection (the memory is unchanged in fault and unsafe tests). ✔
16. Exceptional failure containment is intact (four production commands tested). ✔
17. Unsafe canvas restrictions are intact (all presentation commands and the API refused). ✔
18. Independent writing stays functional. ✔
19. Capture-first persistence is intact. ✔
20. The automatic resizing history policy has not been silently changed (all stay `ignore`). ✔
21. No supported functionality has been silently removed. Rotation is kept, and the grouped-panel refusal replaces broken behaviour (M.2). ✔
22. No board schema or archive changes. ✔
23. No layout presets. ✔
24. Tests run against the final implementation (P.6; L was the initial run). ✔
25. Remaining Step 4 work is documented (N). ✔

## P. Final pre-commit verification

This section records the pre-commit review of the conditionally approved Step 3. Where it differs from sections A to O, this section is authoritative.

**Evidence labels used below:**

- **[src]** source inspection;
- **[unit]** Vitest;
- **[browser]** Playwright on Chromium;
- **[inferred]** reasoned, not tested;
- **[deferred]** explicitly left for a later step.

### P.1 Approved decisions

These are recorded as the Step 3 contract:

1. **Hiding a full-screen panel ends full screen** in the same step. The panel goes back to its full-screen restoration rectangle, is hidden and locked, and the full-screen entry is removed. An underlying focus view stays, together with its focus entry. Showing the panel gives the ordinary panel (or its focus view), never full screen. Undo restores the whole previous presentation.
   - [browser] plain case: `hiding a full-screen panel ends its full screen…`;
   - [browser] focus under full screen, added in this review: `hiding a focused panel that is also full screen ends only full screen…`. Hiding gives back F (the focus rectangle) with the focus entry, the panel locked and the memory cleared. Showing gives F with focus view, not full screen. Leaving focus gives R. Undo returns to exactly S, as history recorded it.
2. **Grouped (nested) panels:** full screen, focus view (including visual-only focus) and hide are refused as `nested`, with a message. Nothing changes and no history entry is made [browser]. No coordinate transformation was added.
   - Reset layout still recovers grouped panels [browser, extended in this review]. It is one step. The geometry is valid: canonical size, upright, shown, unlocked. All facts are cleared, the derived full-screen state ends, and undo restores the exact previous records.
   - **Position:** as before Step 3, the canonical place is written in the group's own coordinates. A moved group carries the panel with it, and the panel stays in its group. This matches the Step 2 baseline code path (`writePanelShape` with page-canonical x and y into a group child), so it is not a Step 3 change. The geometry is valid, not contradictory, and no restoration facts remain.
3. **Rotation is preserved:**
   - `presentation` mode allows rotated panels;
   - `arrangement` keeps the upright rule, unchanged in `validatePresentation` [src; Step 1 publication tests];
   - `reset` makes panels upright.
   - Full-screen activation keeps rotation, restore gives back the original rectangle and rotation, and Music focus on and off keeps rotation. Rotated memory hydrates after reload [browser], and rotated restore rects are valid [unit].
   - Undo and redo carry rotation in the same records [browser: snapshots compare `rotation` exactly].
4. **Reset layout** is the comprehensive recovery for malformed facts (P.2).
5. **The temporary ±1 px full-screen tolerance** is retained pending Step 4, narrowed as described in P.5.

### P.2 Malformed restoration metadata

**Before this review [src].**

- Full screen on or off, Music focus on or off, and Hide refused malformed facts (`startingFacts` returned null, so `invalid-restoration-state`).
- Four commands did not refuse them:
  - Restore default size;
  - Reset selected panel;
  - visual-only focus (Images, Video);
  - Show.
- Those four reached publication with the facts unchanged. `validatePresentation` (`presentationPublication.ts`, the restoration check) accepts malformed facts that do not change. So they **published geometry and left the malformed facts in place**, which contradicts the required behaviour.

**Correction.** In `presentationCommands.ts`:

- `planRestoreDefault` now uses `startingFacts` and refuses when it is null;
- `planFocusToggle` refuses malformed facts before the visual-only branch;
- `planShow` refuses malformed facts.

Publication semantics are unchanged. The refusal message for `invalid-restoration-state` now points to "Reset panel layout" only, since Restore default size no longer works in that state (`App.tsx` `presentationRefusalMessage`).

**Behaviour now, with malformed facts as a whole [unit, browser].**

| Command | Preparation | Publication | History mark | Records | Facts | Memory | Message |
|---|---|---|---|---|---|---|---|
| Full screen on, off | refused (`invalid-restoration-state`) | not reached | none | unchanged | unchanged | unchanged | yes |
| Focus on, off (Music and visual-only) | refused | not reached | none | unchanged | unchanged | unchanged | yes |
| Restore default size, Reset selected | refused | not reached | none | unchanged | unchanged | unchanged | yes |
| Hide, Show | refused | not reached | none | unchanged | unchanged | unchanged | yes |
| Reset layout | ready, `reset` mode, facts set to `null` | validated (facts change to none) | one | all canonical | cleared | reconciled (removed) | — |

**Other evidence:**

- Derived full-screen identity is null while the facts are malformed [browser].
- The projection does not write while they are malformed (`read.status !== 'valid'` returns early) [src], so the memory is unchanged [browser].

**Kept distinct [unit, browser]:**

- valid empty facts;
- a missing focus entry after reload (the manual default-size fallback still works);
- a dormant entry for a deleted panel (does not cause refusals, and is tidied in the next change);
- legacy memory that cannot be hydrated (discarded at board open; the facts stay valid and empty);
- a valid entry for another panel.

**Recovery and its history [browser]: `malformed restoration facts: … Reset panel layout recovers`.**

1. With malformed facts, every ordinary command is refused, and records, history and memory are unchanged.
2. Reset layout gives canonical panels, cleared facts, no full-screen styling and no memory.
3. Undo of the reset brings back exactly the earlier records *and the malformed facts*: one step, as for any command. Those facts are then refused safely again, with no crash and no partial change.
4. Redo recovers again, and ordinary commands then work.

No extra history clearing was added. **Not a safety problem:** undo can only return to the malformed state the person was already in, and the refusals hold there.

### P.3 Browser-memory removal failure

**Shared path [src].** Every removal goes through the one projection, `startFullScreenMemoryProjection`, which reacts to the facts and panels and calls `forgetFullScreen`:

- exit by the menu or command;
- undo of activation;
- hide;
- delete (the panel is gone, so the memory is no longer usable);
- reset layout.

The only other removal is board deletion (`boardState.remove`).

**Deduplication and retry [src, browser].**

- `lastWritten` is set only after the storage call succeeds.
- A failed write or removal is therefore not recorded as done, and is retried at the next evaluation of the projection. That happens on the next change to the facts or panels.
- Nothing polls, and no background retry was added.

**Primary diagnostic, now a permanent test** (`a refused removal of full-screen memory: the exit stands…`). Production commands and persistence, `removeItem` refused for that one key:

1. R recorded; full screen gives S with the fact `{ fullScreen: { notes, restore: R } }`, and the memory matches.
2. After the save debounce, removal is refused and the menu's "Restore previous panel size" is used.
3. **Live:** the panel is back at R, facts `{}`, no full-screen panel, so the exit is committed.
4. **History:** undo is available and redo is empty, as for any step. History was not cleared.
5. **Message:** "did not clear the full-screen setting … may open full screen again" (new, P.4).
6. **Memory:** still the old entry. **Durable board (IndexedDB):** the panel saved at R.
7. Writing in the note still works.
8. With the fault removed, the next board change (moving Images) retries and clears the memory. A reload then opens at R, not full screen.

**Immediate reload, before any retry** (`…followed straight away by a reload brings full screen back (a known limitation)…`):

- The board is saved at R, but the left-over memory names a visible panel and a rectangle that fits it. So hydration brings back full screen, and the refit expands the panel after reload.
- **Reversible:** "Restore previous panel size" puts it back at exactly R and clears the memory.
- The durable document stays valid throughout. Only the browser-local memory is stale.

**Hidden panel** (`a refused removal when hiding a full-screen panel does not bring full screen back after a reload`). Hydration now discards memory for a hidden panel (`panel-hidden`, P.4), so after reload the panel stays hidden and not full screen. Showing it gives R.

**Other paths [inferred from the shared path; not run separately]:**

- *Delete:* stale memory names a panel that is gone after reload, so it is discarded (`panel-missing`).
- *Undo of activation:* equivalent to the primary case.
- *Reset layout:* equivalent to the primary case. The memory names a visible panel, so full screen can return after an immediate reload, and the same recovery applies.

**Compared with the Step 2 baseline [browser, in a disposable detached worktree at `d0dd7b9`; not committed].**

| | Baseline (`d0dd7b9`) | Step 3 |
|---|---|---|
| Message after failed removal | none (failure swallowed) | yes |
| Retry | none: the effect only re-ran when `fullScreenPanelId` changed, and a later board change did not clear the memory | yes, on the next change |
| Restore exit, immediate reload | full screen comes back (the probe recorded `fullScreenAfterReload: 1`) | same (limitation) |
| Hide | did not even leave full screen; panel hidden at S; after reload, Show gave full screen | full screen ended; stale memory discarded; Show gives R |

**Classification:** an existing limitation of non-atomic persistence across IndexedDB and localStorage, **reduced but not eliminated** by Step 3. It is not introduced or worsened. The live state, history and writing are correct, the user is warned, and a recovery route exists.

**Step 5 dependency:** stale browser memory can reactivate full screen after an immediate reload. The smallest prospective fix is in hydration: do not hydrate full screen when the durable board shows the panel at the remembered rectangle. A board saved with the panel full screen holds the expanded rectangle, not R.

This was not done in Step 3. A reload inside the save debounce could make a genuine full screen look stale, and that needs the Step 5 lifecycle work to resolve safely.

**Durable restoration consistency across reloads is therefore not claimed complete.**

### P.4 Bounded corrections made in this review

All are within the existing architecture. There is no new store, schema, service or dependency.

1. **Malformed facts refused** by every ordinary planner (P.2): `presentationCommands.ts`, plus refusal message wording in `App.tsx`.
2. **Hydration discards memory for a hidden panel** (`panel-hidden`) in `presentationRestoration.ts`. A hidden panel is never full screen, so such memory can only be left over from a refused removal. This stops showing the panel from reactivating full screen.
3. **The projection reports which operation failed** (`ProjectionFailure { kind: 'remember' | 'forget' }`). The app shows a separate, accurate message for a failed removal (`FULL_SCREEN_MEMORY_NOT_CLEARED_MESSAGE`). The old message said the panel "may not open full screen", which is the opposite of the risk.
4. A misleading comment in `fullScreenMemory.ts` (`forgetFullScreen`) was corrected.
5. **Tests, all permanent:**
   - malformed recovery;
   - the three removal-failure tests;
   - hide over focus;
   - grouped-panel refusal of focus and hide, plus Reset layout recovery of a moved group;
   - exact history checks (`replay`) before every tolerant comparison;
   - lock state in snapshots;
   - planner refusals and the dormant-entry case [unit];
   - hydration of a hidden panel [unit].

### P.5 Automatic geometry: what is exact and what is not

**Exact [browser].** Every undo and redo of a user command restores, in the same moment and before React effects run, exactly the records and facts history recorded:

- geometry, rotation, focus view;
- visibility, lock, stacking index;
- the restoration facts;
- every other panel.

Tests read these with `replay`, which undoes, redoes or runs a command and reads in one evaluation, and compare with `toEqual`.

**Not exact: the settled geometry afterwards.** The full-screen refit (outside history) then re-fits a full-screen panel to the window as measured at that moment.

- **Rounding.** This can differ by about 1 px from a rectangle measured earlier.
- **After Reset layout undo.** It differs by more than rounding, because the reset moved the camera. The test shows that only that panel's rectangle changes. The facts, identity, the other panels, and every other property stay exact.
- Redo of the reset is exact, and leaving full screen still gives back the remembered rectangle exactly.

**Redo of an activation** gives back the record as the command published it, at the window size measured then, not the later refitted one. The tests compare redo with the published record.

**Where the ±1 px tolerance applies** (`expectSame`): only to the rectangle of the panel that is full screen, by identity, in both snapshots, and only after `settle`. It never applies to:

- remembered or focus rectangles;
- other facts;
- rotation, visibility, lock or stacking;
- other panels;
- ordinary geometry.

**Deferred to Step 4 [deferred]:**

- the full-screen refit's place in history;
- the camera and refit interaction after Reset layout undo;
- Music player fit, focus-view height, search hiding and remembered search height;
- first-content expansion and deferred requests.

Step 3 adds no history entries for any of these.

### P.6 Final results on the code being committed

| Check | Result |
|---|---|
| `tsc -b --noEmit` (app, browser tests, API) | clean |
| Vitest, full | 80 files; 739 passed, 0 failed, 0 skipped (was 79 files and 723; +14 planner tests, +2 added in this review; one hydration assertion added to an existing test) |
| Script tests (`node --test scripts/*.test.mjs`, part of `npm test`) | 13/13 |
| Step 1 `presentation-publication.spec.ts` + Step 2 `presentation-restoration.spec.ts` | 23/23 (8 + 15) |
| Step 3 `presentation-integration.spec.ts` | 29 tests; 87/87 over three repeats. The extended grouped test passed 3/3 again after its last change. |
| Full Chromium suite | 289 tests: **273 passed, 15 failed, 1 skipped** (run took 1.2 h under heavy machine load) |
| `npm run build` | succeeds; see the details below |

**Production build details:**

- no `__presentation`, test command hook or fault-injection hook in `dist`;
- the projection (`mic:full-screen`) and both new messages are present;
- no new dependency; `package.json` and the lockfile are unchanged from `d0dd7b9`.

**Full-suite failures, classified:**

- **Verified baseline failures (12):**
  - `editor-mode-zoom.spec.ts:178`;
  - 11 tests in `music-discovery.spec.ts`.
- **`toolbar-menu-columns.spec.ts:59`: verified baseline failure.**
  - It fails 3/3 at `d0dd7b9`, run in a disposable detached worktree with its own `npm ci`. The lockfile is identical. A smoke test passed there first.
  - It fails at `7f32491` ("adjust name board in dropdown") and passes at its parent `2c2ca40`, so that commit introduced it, before Step 1.
  - A probe measured identical geometry on `d0dd7b9` and on Step 3. At 360×520 the toolbar content is 639 px wide and the options button sits at x=380, off-screen. At 700×550 it fits. The failure is a real layout overflow, not timing.
  - No correction was made. The earlier scratch export failed because its `node_modules` was a junction and the app did not load, so it was not evidence either way. It has been replaced by this result.
- **`notes-editor.spec.ts:295` (Images-to-Writing picture insertion):** previously seen failing on an unmodified baseline, cause unresolved. It passes 3/3 in isolation on Step 3.
- **`images-collection-browser.spec.ts:58`: newly observed.** It timed out after 45 s waiting for a collection button during the slow, loaded run.
  - It passes 3/3 in isolation on Step 3.
  - Step 3 does not touch the Images collection browser or its remote catalogue.
  - Classified as a load-related flake not attributable to Step 3 [inferred]. It was not run against the baseline.
- **Skipped (1):** the known debounce-related `boards.spec.ts` fixme.

**Generated files.** The toolbar specs rewrote `docs/screenshots/*`, which were restored with `git restore docs/screenshots`. Diagnostic probes lived only in disposable worktrees and the scratchpad, both now removed. Nothing generated is committed.

### P.7 Architecture and scope [src]

**Ownership:**

- shape records own geometry and `focusView`;
- `instance_page_state.meta.myStatesPresentation` owns the restoration facts;
- full-screen identity is derived (`useActiveFullScreenPanelId`);
- `mic:full-screen` is written only by the projection, and read only by hydration and board deletion.

**Search results:** no `previousPanelGeometryRef`, `preFocusPanelGeometryRef`, `setFullScreenPanelId` or memory effect remains. The remaining `bringToFront` calls are the separate `panel.bringToFront` API verb and Editor-mode window ordering, both pre-existing.

**Publication:** every presentation command publishes geometry, rotation, focus view, facts, visibility and lock, stacking and, where it applies, selection, in one `store.put` through the Step 1 helper. The Step 1 contract is unchanged:

- validation and no-op detection before marking;
- no async boundary;
- capture-first, with no save before publication;
- containment and unsafe-canvas refusals (tested).

The "at most two board writes" are the ordinary debounced save and the possible refit save, both after publication.

**Deletion and camera:** deletion stays tldraw's own (menu and Delete key). The camera fit after Reset layout is not a history step, as before.

**Scope:** none of the following:

- presets or preset UI;
- Editor-mode presets;
- aspect ratio;
- background music;
- search-height migration;
- automatic resizing policy;
- persistent history;
- a second store;
- schema or archive changes;
- cross-device memory;
- tldraw changes;
- unrelated refactors.

### P.8 Readiness

**Step 3 committed with explicitly documented limitations, ready for Step 4.** Remaining qualifications:

- automatic geometry outside history and settled-geometry differences (P.5; Step 4);
- stale browser memory after a refused removal followed by an immediate reload (P.3; Step 5);
- the grouped panel's Reset layout position, in group coordinates as before (P.1);
- verified unrelated baseline failures;
- one newly observed, load-related flake (P.6);
- no touch-device testing.
