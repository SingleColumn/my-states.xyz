# Stage 1, step 2 — history-aware presentation restoration state

Evidence labels: **[S]** verified in source, **[U]** unit test, **[B]** browser test on the real editor and history, **[I]** inferred, **[P]** prepared but not yet activated, **[N]** not assessable here.

## A. Executive summary

- **Implemented:** a small restoration model for full screen and Music's resizing focus view, kept in `instance_page_state.meta` under the existing `myStatesPresentation` key. It has strict validation and pure functions to enter, leave and resolve each presentation. The grouped publication helper now publishes the facts together with the shape changes. It also covers reactive reading, a browser-memory projection in the existing full-screen format, and hydration from that memory.
- **Acceptance criteria:** all 17 met, with 10 and 13 in their "prepared" form. Hydration and the projection are built and tested but not yet wired to the board-open step, and deletion uses a "dormant entry" contract (section I). As the brief requires for Step 2, no production command uses the model yet.
- Testing caught an outgoing-board memory write during loading (section H). Review then found a stale-entry trap and three validation gaps; all are fixed and covered by tests (sections L and M).
- **No material decision is required to proceed.** Two choices are reported for confirmation in section K: dormant entries on deletion, and refusing a second full-screen panel.

## B. Repository and scope

| Item | Value |
|---|---|
| Branch / worktree | `feature/canvas-layout-presets`, `C:\local-dev\my-states-canvas-layout-presets` |
| Starting commit / HEAD | `99e3586` (Step 1), unchanged: Step 2 is uncommitted for review |
| New files | `src/presentationRestoration.ts`, `src/presentationRestoration.test.ts`, `browser-tests/presentation-restoration.spec.ts`, this report |
| Changed files | `src/presentationPublication.ts` (facts validated and published; `focusView` in a change; `null` removes the facts), `src/fullScreenMemory.ts` (writers return whether the browser kept the value), `src/App.tsx` and `src/global.d.ts` (development-only test hook gains the restoration functions), `browser-tests/presentation-publication.spec.ts` (its arbitrary `{ restore: null }` meta replaced by a valid empty state `{}`) |
| Preserved, uncommitted | `docs/diagnostics/`, `docs/stage-1-presentation-history-report.md`, `docs/stage-1-presentation-history-follow-up-assessment.md`, `docs/stage-1-publication-safety-assessment.md` |
| Original worktree | Unchanged (its own pre-existing `images.css` and nested worktree changes only) |
| Reference documents | All seven read (the two earlier assessments in place, read only) |

## C. Existing restoration behaviour [S]

| | Full screen | Focus view |
|---|---|---|
| Identity | `fullScreenPanelId` React state (`App.tsx:91`), keyed by `panelId` | `props.focusView` on the shape |
| Remembered rectangle | `previousPanelGeometryRef` map of `panelId` → x, y, w, h, rotation (`:104`) | `preFocusPanelGeometryRef` (`:105`), Music only (only Music has a focus-view size, 520×210; Images' focus view changes nothing on the shape) |
| Enter | `togglePanelFullScreen` (`:445`): remember current rectangle, compute viewport rectangle, write it and bring to front (one undo step) | `togglePanelFocusView` (`:498`): remember the pre-full-screen rectangle if full screen, else the current one; end full screen; write 520×210 |
| Leave | same command: write the remembered rectangle including rotation | write the remembered rectangle (x, y, w, h), or fall back to the default size at the current position |
| Viewport | refit effect rewrites the full-screen rectangle when the toolbar changes, history ignored (`:493`) | — |
| Reload | effect writes `mic:full-screen:<boardId>` = `{ panelId, restore }` (`:477–481`); board open reads it (`:187`) and refits | not remembered: a reloaded focused Music panel falls back to the default size |
| Cleared | board open (`:178`), delete, restore default size, reset layout, entering focus view | board open, delete, restore default size, reset layout |

**Sequences.** (a) R → focus F → full screen S → leave full screen → F → leave focus → R. This is supported: the full-screen command remembers F, and focus still remembers R. (b) R → full screen S → focus F: focus ends full screen and remembers R → leave focus → R. (c) A second panel made full screen while one is: reachable, and accidental. The first panel stays large, its ref entry remains, and only the second is remembered across reload.

**Existing inconsistencies [S, B in earlier assessments]:**
- Undo of a full-screen step restores the geometry but not the ref, the React indicator or the browser memory.
- Leaving focus view while full screen is on top (sequence a) leaves the full-screen ref and indicator on.
- Deleting a panel drops its refs outside the undo history, so undo brings the panel back without its restoration.
- A focused Music panel loses its rectangle on reload.
- A copy of a panel gets a new `panelId`, so it never shares refs.

These shaped the invariants below: one full-screen panel, full screen always above focus view, and facts carried by the same records as the geometry.

Music's search-collapse height and first-use growth are separate React session state with history-ignored height writes. They are not changed here.

## D. Final metadata model

```ts
// meta.myStatesPresentation on the current page's instance_page_state
interface RestoreRect { x: number; y: number; w: number; h: number; rotation: number }
interface PresentationRestorationState {
  fullScreen?: { panelId: string; restore: RestoreRect }          // the one full-screen panel
  focus?: Record<string /* panelId */, { restore: RestoreRect }>  // resizing focus views only
}
```

- **Identity: `panelId`.** It is what the existing refs, panel commands and browser memory use, and it stays fixed within a board through undo, redo and reload. Copies get new ids (`App.tsx` copy handler); import reissues them together with the board, and session facts never travel with a board anyway.
- **Nothing redundant:** no separate "active full screen" flag or id (the single `fullScreen` entry is it); no focus flag (`focusView` on the shape is it); no board id, because tldraw wipes this record when any board is opened [S `Store.loadStoreSnapshot`, `loadSnapshot`; B]; no version number, because the value is session-only and never stored.
- **Invariants** (`checkRestorationState`) [U]:
  - entries refer to panels on the page; otherwise the entry is `stale`;
  - rectangles are finite and positive, and meet the minimum of the presentation they return to: under full screen, the focus-view minimum if the panel is focused; under focus view, the ordinary minimum;
  - focus entries exist only for focus views that resize the panel, and only while that focus view is on;
  - at most one full-screen panel;
  - nothing is ever clamped or repaired: malformed or unfit values are reported.
- **States:** missing (no key) = `{}`. `normaliseRestorationState` drops an empty `focus` map, so equal states compare equal.

Example (sequence a, middle state):
`{ fullScreen: { panelId: "music…", restore: {x:280,y:-300,w:520,h:210,rotation:0} }, focus: { "music…": { restore: {x:280,y:-300,w:460,h:280,rotation:0} } } }`.

## E. Restoration resolution [U, B]

- `enterFullScreen(state, panel)`: remembers the current rectangle. Refuses `other-panel-full-screen` (the caller chooses to end the first one in the same change) and `already-active`.
- `enterFocusView(state, panel)`: Music only. If full screen, it retires full screen and remembers the pre-full-screen rectangle (existing behaviour b).
- `resolveFullScreenExit`: back to the remembered rectangle; a focus view underneath stays.
- `resolveFocusExit`:
  - returns `full-screen-on-top` when full screen sits above the focus view, so it must be left first;
  - a focus view that doesn't resize gives back the current rectangle;
  - a resizing one gives back its remembered rectangle;
  - with nothing remembered, returns `missing` and never invents a rectangle.
- `resolveOrdinaryGeometry`: unwinds full screen, then a resizing focus view. The order comes from the model, because full screen can only sit above focus view: entering focus view always ends full screen. It returns `missing` with the part it could undo when the focus rectangle is unknown. This is what layout presets will start from; a `missing` result means the preset must refuse that panel or use the existing default-size fallback.

All results are pure values (`rect`, `focusView`, next `state`) ready for `publishPresentation`. Music search height would later enter here as a third, lowest layer, under focus view.

## F. Publication and history [B]

- **Helper extension:** `PresentationChange.focusView`. `presentationMeta = null` removes the facts. Facts that change are validated (parsed, and checked against the panels as they will be after the change) before the history mark; an invalid result is `invalid-restoration`. Other meta keys are always kept. No-op detection already compared the whole page state, so a facts-only change counts as a change and identical facts do not.
- **History:** geometry and facts are one undo step. Verified:
  - full screen entered, replaced by another arrangement T, undone: full-screen geometry *and* its remembered rectangle are back, and leaving full screen then returns exactly to the start;
  - redo of the replacement works, and a new edit replaces the redo branch;
  - Music focus view: entered, undone, redone, left;
  - both orders of focus view and full screen, with undo and redo across the middle step;
  - edits to other panels (move, resize, hide, select) in both directions of history never touch another panel's facts.
- **Rejections** (before any mark): malformed facts, a focus entry on Images, an entry for a missing panel, a rectangle below the minimum, a stale preparation, and the stopped canvas.
- **Failure:** an injected failure while leaving full screen rolled back geometry *and* facts and cleared history. The derived full-screen panel stayed correct, undo and redo did not bring back the rejected state, and the next attempt succeeded.

## G. Derived state

- `getActiveFullScreenPanelId(editor)` and the React hook `useActiveFullScreenPanelId` (tldraw `useValue`) read the records directly, so they follow edits, undo, redo and rollbacks with no separate state [B: observed sequence `null → panel → null → panel → null` through publish, undo, redo, undo].
- `observePresentationRestoration(editor, listener)` uses tldraw's `react`, reads the current records and only observes. Observing created no undo step and did not remove the redo branch [B].
- **Reconciliation after a contained failure** needs nothing extra once Step 3 derives the indicator this way. Nothing is set inside a store callback, unlike the selected-panel mirror fixed in Step 1.
- **No feedback loops:** none of these write the store.

## H. Persistence and hydration

**Durability [S].** The facts live in session state:
- they are not in the board's saved document, and not in tldraw's session snapshot (which keeps selection only);
- they are wiped when any board opens.

Reload behaviour therefore stays where it is, in the browser's full-screen memory.

**Projection** (`startFullScreenMemoryProjection(editor, boardId, options)`):
- writes or forgets `mic:full-screen:<boardId>` in the existing format, from the current records only;
- deduplicates its writes;
- skips writes when another board is open, a board is loading, saving is suspended, or the stored facts fail structural parsing. The projection checks panel presence but does not check rectangle fitness.

Tested [B]:
- memory follows full screen through undo and redo;
- a refused browser write is reported, while the change, its undo step and the live facts stay;
- the memory it writes is read by today's board-open code on reload, which opens the panel full screen as before.

**Defect found and fixed:** loading a board wipes the page state before the app records the new board's id. A running projection then saw the outgoing board with no full screen and erased its memory [B]. The projection now skips while a board loads (`isBoardLoading`). The contract for Step 3 is to also stop it before any board opens.

**Hydration:**
- `hydrateRestorationState(memory, panels)` (pure) and `readHydratedRestorationState(boardId, panels)` turn existing memory into facts. Memory written by today's full-screen command hydrates [B]. Damaged memory gives `none`; memory for a missing panel or an unfit rectangle gives `discarded`. Memory written before rotation was recorded is accepted [U]. Nothing is deleted.
- `initialiseRestorationState(editor, state)` writes the facts outside the history, for use only inside the board-open step before it clears history. Verified: no undo step [B].

**Ordering.** The board document (300 ms debounce, IndexedDB) and browser memory (localStorage, synchronous after each change) are not written atomically; this is unchanged from today. Projecting from records only removes one existing gap: undo now also corrects the memory. Board saving suspended means projection suspended too. A refused browser write leaves the previous memory, which a reload then uses, as today.

## I. Lifecycle handling

| Event | Behaviour | Evidence |
|---|---|---|
| Board open / switch | tldraw wipes the facts; another board never sees them; undoing everything on the new board never brings them back; the outgoing board's memory is untouched while another board is open | [S, B] |
| Return to a board | Facts empty until hydrated; its own memory hydrates them | [B] (hydration called by the test, as Step 3 will do in board open) |
| Panel deletion | **Dormant entry contract:** native deletion leaves the entry, which every reader ignores while the panel is absent (`stale`); undo restores panel and full screen together, redo removes both. A later grouped change may tidy stale entries away (`withoutStaleEntries`) as part of its own undo step | [B] |
| Panel duplication | The copy gets a new `panelId` and no entry; the original keeps its facts | [B] |
| Board delete, duplicate, import, share | Facts are never in the document or archive; memory is keyed by board id, so copies start without it | [S] |
| Reload | Facts gone; memory remains; today's board-open behaviour unchanged | [B] |
| Stopped canvas | Publishing facts refused; projection writes nothing while saving is suspended; board operations remain refused (Step 1) | [B] |

## J. Verification results

| Check | Result |
|---|---|
| `tsc -b --noEmit` | Clean |
| Full Vitest | **79 files, 723/723 passed** (28 in `presentationRestoration.test.ts`) |
| New `presentation-restoration.spec.ts` | **15/15 passed** |
| Step 1 `presentation-publication.spec.ts` (regression contract: one step, no extra board write, rejection/no-op, capture-first, stopped canvas, writing) | **8/8 passed** |
| Wider Chromium regression (run before the review fixes; both presentation specs, undo, boards, full-screen, moment-view, notes-editor, editor-mode-zoom, toolbar, music-discovery, keyboard validation, board-share-receiver) | **150 passed, 1 skipped, 12 failed**. All 12 are the documented baseline: `editor-mode-zoom.spec.ts:178` (focus size) and the 11 `music-discovery.spec.ts` tests. The skip is the known `boards.spec.ts:373` fixme. The Images-to-Writing insertion test that failed in the Step 1 run passed in this one, consistent with an environment-dependent failure. No new failures |
| Production build | Built. Neither the development hook nor the projection code is in the bundle (the projection is not yet used by production code, so it is not bundled) |

## K. Deviations and remaining decisions

- **Dormant entries on deletion,** not retirement inside the deletion's undo step. Native tldraw deletion (Delete key, menus) cannot include a page-state change, and the Step 1 helper writes records but does not delete them. Dormant entries give the same undo and redo results with no extra step and no cleanup effect. Confirm, or ask Step 3 to add deletion to the helper.
- **A second full-screen panel is refused by the model.** The app can reach this today by accident; Step 3 should end the first panel's full screen in the same change. That is a small behaviour change, flagged for confirmation.
- **Leaving focus view while full screen is on top** returns `full-screen-on-top` instead of doing it silently. Step 3 decides whether the menu leaves both in one change, which `resolveOrdinaryGeometry` supports.
- **`rotation` is kept** in remembered rectangles because the existing full-screen memory and command keep it, but only upright (0) rectangles count as restorable: the grouped helper refuses rotated panels, so a rotated one could never be given back.
- **The model's metadata key reuses `myStatesPresentation`** from Step 1, now validated strictly. The Step 1 browser test's placeholder meta changed to a valid empty state.

## L. Step 3 integration specification

**Already built and tested:** model, validation, resolver, publication of facts with geometry, reactive reads, projection, hydration.

**Production paths to migrate (coordinated, one change):**

For every command that changes restoration facts, first parse the page facts and report malformed input. Pass the parsed state through `withoutStaleEntries(state, panels)` **before** checking the full-screen slot or resolving a transition. Publish the resulting facts together with the command's geometry. A refused command must leave the dormant entries intact. Publication still rejects newly supplied facts for absent panels. The deletion browser test exercises both entering focus and expanding a different panel after deletion, then undoes the command and the deletion.

1. `restoreCanvas` (`App.tsx:151`):
   - stop the board's projection before loading;
   - after loading, inside the history-ignored block and before `clearHistory`, call `initialiseRestorationState(editor, readHydratedRestorationState(board.id, panels).state)`;
   - start the projection for the new board, with `isBoardLoading`.
2. Replace `fullScreenPanelId` state (`:91`) with `useActiveFullScreenPanelId(editor)`, and `isPanelFullScreen` (`:870`) with a read of the facts.
3. Retire `previousPanelGeometryRef` and `preFocusPanelGeometryRef` (`:104–105`) and their clears (`:178`, `:669`, delete, reset).
4. Remove the memory effect (`:477–481`); the projection takes over.
5. `togglePanelFullScreen` (`:445`) and `togglePanelFocusView` (`:498`): resolve with the pure functions, then `publishPresentation` (geometry, `focusView`, facts, bring-to-front kept as today or folded into the change).
6. `restorePanelDefaultSizeForId` (`:555`), `resetSelectedPanel` (`:621`), `resetPanelLayout` (`:641`): include `withoutPanels` / an empty state in the same change.
7. `deletePanel` (`:418`): nothing to do under the dormant contract.

**Left for Step 4:**
- the full-screen refit effect (`:493`; it should refit from the facts and decide its history policy);
- Music fit and search height.

## M. Readiness recommendation

Review found three validation gaps before cutover. All are fixed:

- **Unchanged facts, changed panel.** Turning off Music focus while passing the same facts could leave a focus entry on an unfocused shape. Publication now also judges the facts for every panel a change touches, even when the facts are unchanged; entries for untouched panels (a deleted panel's dormant entry) are still left alone. [U, B: the stale focus entry is refused before any undo step; an unrelated change beside a dormant entry still publishes]
- **Rotation.** A remembered rectangle must be upright to count as restorable (`checkRestoreRect`), at both entry points: hydration runs browser memory through the same rectangle parser as stored facts, so a non-number rotation is discarded, and a nonzero rotation is discarded as unfit. Memory without a rotation still means upright. [U]
- **`__proto__` focus key.** The parser rejects it as malformed (panel ids are always `panel-…`) and builds the map with `Object.fromEntries`, so the map checked is the map stored. [U]

The board-isolation test drives observer teardown and hydration explicitly. Step 3 still needs to exercise the production board switch and return through the UI after the new lifecycle is connected.
