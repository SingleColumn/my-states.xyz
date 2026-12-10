# Stage 2A: Canvas layout arrangement planner and publication

Status: **complete; committed as the Stage 2A checkpoint** on `feature/canvas-layout-presets`. Not pushed, merged or deployed.

**Evidence labels:**

| Label | Meaning |
|---|---|
| **Source** | code inspection |
| **Unit** | permanent Vitest |
| **Browser** | permanent Playwright, Chromium |
| **IDB** | stored IndexedDB records read back |
| **Mutation** | temporary source change, restored and checked byte-identical |
| **Diag** | temporary script in `docs/diagnostics/stage2a/`, not committed |

---

## A. Executive summary

**Implemented, as production code:** layout arrangement. A fixed-unit **definition** and an **explicit assignment** of existing panels to its slots produce one coherent, undoable change to the board:

- participants placed in their slots, anchored on their ordinary rectangles;
- every temporary presentation resolved, for participants and nonparticipants;
- every other panel hidden, with its content and ordinary geometry kept;
- arranged Music made protected composition (Policy B);
- one publication, through the existing command path.

**Pieces:**

| Piece | Where |
|---|---|
| Pure planner | `src/arrangement.ts` |
| Operation | `applyArrangement` in `src/App.tsx` |
| Bounded extensions | command plan, command inputs, publication validation, classification carry |

**The architecture was sufficient.** No new state, history, persistence or archive mechanism was introduced, and no preset identity exists anywhere.

**The equal-geometry case is resolved.** A Music record the arrangement leaves unchanged is protected by a decision held by objects that this step creates and history puts back exactly. Earlier history states keep their own classification (H.4, scenario F).

**Stage 2A is complete. Stage 2B can begin.** The catalogue, matching UI and picker are not implemented, as specified.

**Limitations:**

1. When protection is the *only* difference (Case D), the arrangement is unchanged and Music stays unprotected (the no-op contract).
2. If every witness record of an equal-geometry establishment is later deleted while the Music record is still the same object, that establishment no longer applies (H.4).
3. Revealed participants keep their stacking order and are not brought to front (M.3).
4. The Stage 1 release items are unchanged (N).

## B. Repository and scope

**Baseline:**

| Item | Value |
|---|---|
| Branch | `feature/canvas-layout-presets` |
| Worktree | `C:\local-dev\my-states-canvas-layout-presets` |
| Starting commit | Step 6C `e8e1bb6b4afc54ab68e9d1f145eb09eed3801b4d`, on Step 6B `619e4ba`. Steps 1, 2, 3, 4B and 5B are in its ancestry (verified). |
| Versions | tldraw 3.15.6; IndexedDB 3; archive format 3; recovery version 1. No dependency or lockfile change. |
| Sharing | `SHARE_AS_COMPOSED_APPROVED = true`, unchanged |
| Original worktree | only its two known entries; read-only check, untouched |

**Files changed:**

| File | Kind | Change |
|---|---|---|
| `src/arrangement.ts` | new, production | definition, assignment, validation, pure planner, outcome type |
| `src/presentationCommands.ts` | production | `CommandPanel.locked` and `ancestorLocked`; `CommandPlan.arrangement` |
| `src/presentationPublication.ts` | production | arrangement-mode rotation and minimum checks apply only to writes that change geometry |
| `src/App.tsx` | production | `applyArrangement`; arranged-panel carry rules; composition establishment; release decisions generalised to ordered decisions (`decisionsRef`) |
| `src/arrangement.test.ts` | new, unit | 25 tests |
| `browser-tests/layout-arrangement.spec.ts` | new, browser | 17 tests |
| `browser-tests/layout-arrangement-node.d.ts` | new | test-only type shim for reading a download |

**Temporary diagnostics (untracked):** `docs/diagnostics/stage2a/` (mutation script and logs).

**Earlier untracked material preserved:** `docs/diagnostics/` (6A, 6B, 6C) and the six Stage 1 assessment reports.

## C. Definition and assignment contract

```ts
export const ARRANGEMENT_PANEL_TYPES = ['slideshow', 'notes', 'spotify'] as const   // Images, Writing, Music
export type ArrangementPanelType = (typeof ARRANGEMENT_PANEL_TYPES)[number]

export interface ArrangementSlot {
  readonly type: ArrangementPanelType
  readonly x: number; readonly y: number; readonly w: number; readonly h: number
}
export interface ArrangementDefinition {
  readonly id: string
  readonly reference: { readonly w: number; readonly h: number }
  readonly slots: readonly ArrangementSlot[]
}
export type ArrangementAssignment = Readonly<Partial<Record<ArrangementPanelType, string>>>   // slot type -> panel id
```

**Geometry:**

- **Fixed units.** Slots are canvas units relative to the reference origin (0, 0). They are never scaled: not to the window, the zoom or the panels' current sizes.
- **Reference rectangle.** It is only the authoring frame: slots must lie inside it. It is not a board frame and implies no aspect ratio.

**Identity and assignment:**

- **Slot identity.** A slot's type is its identity: at most one slot per type, which matches the agreed catalogue. No slot ids exist, so nothing could become a persistent assignment.
- **Assignment.** Slot type to an actual panel id, from Stage 2C matching. The planner never substitutes another panel of the same type.
- **Missing slots.** A slot with no assignment stays empty, at its authored place. There is no reflow and nothing is created. Zero assignments means `no-participants`; one assignment is valid.

**Definition validation** (`validateArrangementDefinition`; no clamping or repair):

| Rule | Detail code |
|---|---|
| Non-empty id | `id` |
| Finite, positive reference | `reference` |
| At least one slot | `no-slots` |
| Supported slot type | `slot-type` |
| One slot per type | `duplicate-slot` |
| Finite, positive rectangle | `slot-rectangle` |
| Inside the reference | `slot-outside-reference` |
| At least the panel minimum (`checkPanelGeometry`, strict: 320×260 for all three types) | `slot-below-minimum` |
| No two slots overlap (touching edges allowed) | `slots-overlap` |

**Assignment validation:**

| Problem | Result |
|---|---|
| Unknown slot | `invalid-assignment` / `unknown-slot` |
| One panel for two slots | `invalid-assignment` / `duplicate-panel` |
| Panel not on the page | `missing-panel` (never treated as an empty slot) |
| Type mismatch | `wrong-panel-type` |

**Future catalogue (Stage 2B):** the family and aspect-ratio metadata can be added alongside, as fields the planner ignores.

## D. Pure planner

**Signature:** `planArrangement(inputs: CommandInputs, assignment, definition): ArrangementPlanResult` in `src/arrangement.ts`.

**Input** is the same snapshot every presentation command reads: `readCommandInputs`, which reads the editor only. Its new fields are `locked` and `ancestorLocked`. It has no DOM, camera, viewport, Spotify, React or storage access.

**Output:**

- `{ status: 'ready', plan, anchor: { panelIds, dx, dy } }`, where `plan` is an ordinary ready `CommandPlan`:
  - `name: 'arrange panels'`, `mode: 'arrangement'`;
  - complete `changes` for every affected panel;
  - `meta`, the remaining facts;
  - `arrangement: { participants, establishesComposition }`.
- Or `{ status: 'refused', reason, panelIds?, detail? }`.

**Rejection reasons:**

| Reason | Meaning |
|---|---|
| `invalid-definition` | the definition breaks a rule in C |
| `invalid-assignment` | unknown slot, or one panel in two slots |
| `no-participants` | nothing assigned |
| `missing-panel` | an assigned panel is not on the page |
| `wrong-panel-type` | an assigned panel is not its slot's type |
| `nested` | a grouped participant, or a grouped panel that would need its rectangle changed |
| `rotated` | a rotated participant, or a rotated panel that would need its rectangle changed |
| `locked` | a shown panel locked on purpose, or a panel in a locked group, that the change would touch |
| `inconsistent-visibility` | a hidden panel that is not locked |
| `invalid-restoration-state` | the restoration facts are malformed |
| `restore-unavailable` | an ordinary rectangle cannot be recovered |
| `invalid-geometry` | a rectangle the change would write does not fit the panel |

**Purity:**

- **Deterministic and immutable:** a unit test runs it twice on deep-frozen inputs, definition and assignment, gets equal plans, and finds the serialised inputs unchanged. Assignment key order is irrelevant: slots are processed in definition order.
- **No side effects:** it writes nothing and marks nothing (no history, no maintenance, no save, no camera).

**Relationship to the existing planners:** it is one more `plan…` function, alongside `planResetLayout`. It uses the same inputs and the same publication, and its result is consumed by `runPresentationCommand` exactly like theirs.

**Representative actual input and plan** (Unit, the mandatory fixture). Panels:

| Panel | x | y | w | h | Shown |
|---|---:|---:|---:|---:|---|
| Images | −800 | −300 | 460 | 500 | no (locked) |
| Writing | −220 | −300 | 460 | 720 | yes |
| Music | 280 | −300 | 480 | 700 | yes |

The facts are `{}`, and the definition is `test-three-panel-layout` (1600×900). The result:

```
anchor: { panelIds: [notes-1, music-1], dx: -890, dy: -390 }
plan.changes:
  images-1: x -890, y -390, w 700, h 900, rotation 0, focusView false, visible true
  notes-1:  x -170, y -390, w 880, h 580, rotation 0, focusView false, visible true
  music-1:  x -170, y  210, w 880, h 300, rotation 0, focusView false, visible true
plan.meta: {}
plan.arrangement: { participants: [images-1, notes-1, music-1], establishesComposition: [music-1] }
```

## E. Restoration

**The starting facts:**

- `inputs.facts` must be `valid`; malformed facts give `invalid-restoration-state`.
- **Dormant entries** for panels no longer on the page are dropped by `withoutStaleEntries`. That cleanup happens only in a published change (the meta of the plan). A refused arrangement changes nothing.

**Participants:** `resolveOrdinaryGeometry(state, panel)`, applied in turn with the evolving state, resolves full screen, then a resizing focus view, then a put-away search, which comes back by the existing larger-height rule (`max(current, restoreHeight)`).

| Resolver result | Ordinary rectangle |
|---|---|
| `resolved` | its rectangle; its facts are removed |
| `not-active` | the current rectangle |
| `missing` or `full-screen-on-top` | **refused** with `restore-unavailable` and the panel id; nothing is invented |

- **Non-resizing focus** (Images, Writing): checked separately, because the resolver returns `not-active`. Every participant's change sets `focusView: false`, and undo restores the flag.
- **Rotated ordinary rectangle:** if the rectangle a participant goes back to is rotated, the arrangement is refused (`rotated`).

**Nonparticipants:**

- A panel in any temporary presentation (focus flag, full screen, focus entry or search collapse) is resolved the same way.
  - If its ordinary rectangle differs, it is written: on-page and upright only, otherwise `nested` or `rotated`.
  - Its focus flag is cleared; a grouped panel's flag cannot be cleared, so that is `nested`.
  - Then it is hidden.
- Missing memory refuses the whole arrangement.
- An **already-hidden ordinary** panel is left out of the change entirely, so its record is not replaced.
- An already-hidden panel *with* a temporary presentation is resolved to ordinary: hidden Music in focus view keeps its focus entry when hidden, as before.

**Nested chains:** verified for Music in focus view over a put-away search, after being made taller by hand (Unit; Browser scenario A, which goes 480×700 → collapsed → focus → 480×700) and for nonparticipants (Browser D).

## F. Anchoring and geometry

```
anchorSet   = participants shown before the arrangement, or all participants when none is shown
source      = centre of the union of the anchorSet's ordinary rectangles
target      = centre of the union of the same participants' slots
dx, dy      = source - target
participant = { x: slot.x + dx, y: slot.y + dy, w: slot.w, h: slot.h, rotation: 0 }
```

- **Excluded from the anchor:** nonparticipants, empty slots, the camera and the window.
- **No rounding.** No scaling. Full-screen and focus rectangles never anchor; the resolved ordinary ones do.

**Numerical evidence** (Unit unless noted):

| Case | Anchor | Offset | Result |
|---|---|---|---|
| Mandatory fixture | source bounds x −220…760, y −300…420, centre (270, 60); target bounds 720…1600 × 0…900, centre (1160, 450) | (−890, −390) | Images −890,−390,700,900; Writing −170,−390,880,580; Music −170,210,880,300 (exact) |
| All shown | all three | (−820, −390) | — |
| All hidden | all three | (−820, −390) | — |
| One participant (Writing) | itself | (−1150, −230) | −430,−230,880,580 |
| Missing Music slot | — | — | Images and Writing keep 700×900 and 880×580, Writing exactly 720 to the right of Images |
| Negative and fractional | — | — | carried exactly |
| Nonparticipant 4000×3000 at (50000, −90000), and one at (−70000, 20000) | — | — | identical result to the board without them |
| Full-screen participant | its remembered rectangle | — | identical to the ordinary board |
| Nested Music | its ordinary rectangle | — | identical to the ordinary board |

**Browser results:**

| Scenario | Result |
|---|---|
| A (full board) | exactly the mandatory fixture's three rectangles |
| B (missing Music) | the two participants' bounds keep their centre (−240, 60) |
| I (all shown) | Music at (−70, 210) |

**Camera:** it is never read or written by the plan or the operation. Browser A reads the camera in the same moment as the publication and after it, and both equal the camera before. The mutation check that moves the camera fails A.

## G. Visibility, locking and eligibility

**Participants:**

- **Must be:** on the page (not grouped), upright, of the slot's type, not locked while shown, and not in a locked group.
- **Hidden participants** are revealed: `visible: true` and unlocked, through the existing visibility patch. Undo restores hidden and locked (Browser A, Images).

**Nonparticipants** are hidden and locked through the same visibility patch, never deleted. This covers:

- the other panels of a matched type;
- panels of other types (including Video);
- shown panels not chosen.

Content, configuration and ordinary geometry are kept: Browser C reveals one again by hand, with its own text at its own rectangle.

| Kind | Handling |
|---|---|
| **Grouped** nonparticipant | hidden by a visibility-only write (Step 6C rule) unless it needs a rectangle or focus change (`nested`) or its group is locked (`locked`) |
| **Rotated** nonparticipant | hidden with its rotation kept. Publication now rejects rotation in arrangement mode only for writes that change geometry. |
| Visible locked panel | refused with `locked` |
| Hidden but unlocked panel | refused with `inconsistent-visibility` |

Nothing is skipped silently and nothing is applied partially.

**Selection:** prepare's existing rule drops panels that become hidden from the selection and keeps the rest. Nothing is selected or cleared otherwise; Browser A keeps the selected Writing selected. Undo restores the exact selection.

**Stacking:** indices are preserved; revealed participants are not brought to front (decision M.3). Undo restores the indices exactly (Browser A compares `index`).

## H. Composition protection

### H.1 Interface

`CommandPlan` (ready) gains:

```ts
arrangement?: { participants: readonly string[]; establishesComposition: readonly string[] }
```

Both hold panel ids. The planner sets `establishesComposition` to the participating Music panel.

### H.2 Classification carry

`carryHandSizes(prepared, plan)` runs after a published change. For the arrangement's participants:

- **Hand-set sizes:** a mark is kept only when the arranged size equals the previous record's size. That is the same logical size, retained, and is shown in Browser F, where Music was sized by hand to exactly 880×300. No hand mark is given back from a remembered rectangle and none is manufactured from numerical equality (Writing gets none).
- **Composition:** nothing is carried to participants (released). Their protection comes only from establishment.
- **Nonparticipants** follow the existing rules: a restored rectangle gets back its own marks.

The arrangement's writes run inside the existing presentation write, so the record tracker never classifies them as manual resizing. In Browser A, stored `provenance[music]` is absent after the arrangement.

### H.3 Establishment

After a published arrangement, for each panel in `establishesComposition`:

| Case | Situation | What happens |
|---|---|---|
| **A** | The Music record was replaced (its rectangle changed) | The new record is added to `composedRef`. No earlier history state refers to it. Undo puts back the earlier record with its own classification. |
| **C** | The record is unchanged and already protected | nothing |
| **B** | The record is unchanged and not protected | H.4 |
| **D** | The whole arrangement is a no-op | Publication returns `unchanged`; there is no step, no save and no classification change. When protection is the only difference, Music stays unprotected (Browser F). |

### H.4 Equal geometry: history-safe establishment

**The problem:** tldraw keeps the same record object for an equal write (Step 6C compatibility test). The pre-arrangement history state refers to it, so marking it would make that state protected too.

**The mechanism:** Step 6B's `releasedUnderRef` is generalised into `decisionsRef`. It maps a **witness** object to `{ record → { seq, composed } }`.

- **Witnesses** are objects that the deciding step creates and that history puts back exactly:
  - the page-state meta object, when the step replaced it;
  - for an arrangement, the panel records the step wrote.
- **Inheritance:** a witness that is not a history put-back passes its decisions to its successor. The existing meta tracker does this for meta objects; a new shape tracker does it for records.
- **Ordering:** every decision has a sequence number, and the latest decision present wins. With no decision present, the record's own mark stands.
- **Effective protection** (`composedMarks.has`, used everywhere: fitting, capture, carrying, playing music) evaluates this rule.
- **Releases** are recorded the same way. That is the 6B behaviour, now ordered against establishment, so a later release overrides an earlier establishment and vice versa.

**Verified (Browser F, actual history), one test per kind of other change:**

- **Kinds of change:** Writing moved within the arranged bounds; Images shown; restoration facts changed.
- **Same record:** the Music record object is identical before and after the arrangement.
- **Each test then checks:**
  1. Protected after the arrangement, and stored `composition.current` present.
  2. Undo: the same object, **unprotected**, and stored composition absent.
  3. Redo: protected.
  4. Writing moved afterwards (a witness replaced): still protected.
  5. Music moved (a new record, marked directly by the existing carry): protected.
  6. Undo both: protected.
  7. Reload: protected.

**Also covered:**

- already protected: `unchanged` both times;
- protection the only difference: `unchanged`, unprotected;
- an abandoned redo branch protects nothing;
- a different arrangement afterwards without Music: Music hidden, unprotected.

**Limitation:** if every witness record of a Case B establishment is later deleted by ordinary steps while the Music record is still the very same object, the establishment no longer applies (undo of the deletion brings it back). This is a rare sequence that is still history-consistent, and it is documented.

**No persisted state.** Capture saves the effective outcome; opening a board starts with no decisions and marks the loaded records from the saved classification.

### H.5 Later operations

**Verified for arranged Music (Browser E):**

- **Protection stays through:** zoom; a window resize; panning; a return from the player (the search is not put away); moving it; hiding and showing it; switching boards; reload. The player is uncut.
- **Released by:** a resize (set by hand) and a change of music. Undo of either restores protection; redo releases again.

Show search, Restore default, Reset and Clear Music follow the existing 6B rules, which are unchanged. The A → B → A music-choice tokens are untouched.

## I. Publication and history

**Entry point:** `applyArrangement(definition, assignment): ArrangementOutcome` in `App.tsx`.

- It plans inside `runPresentationCommand`, from `readCommandInputs` at that moment, so a choice made earlier is checked against fresh records.
- It then goes through `preparePresentation`, `validatePresentation` and `publishPresentation` (one stopping point, one `store.put`), then `carryHandSizes`.
- It is not exposed in the interface: no menu item, toolbar control or shortcut.
- Browser tests reach it through the existing development-only command hook (`window.__presentation.commands()`), which is absent from the production bundle. That is the same production function the UI will call, not a second path.

**Outcome:** `{ ok, reason, panelIds?, detail? }`.

- `published`, or `unchanged` (no step).
- A planner reason (D).
- Or a publication reason: `busy`, `read-only`, `canvas-unsafe`, `stale`, `locked`, `nested`, `rotated`, `invalid-geometry`, `invalid-restoration`, `board-changed`.

**Freshness:** the existing preparation checks apply (board, page, editor, records and page state unchanged, not mid-gesture).

**One step:**

- **Undo:** one undo restores panels (geometry, rotation, visibility, lock, focus flag, index), facts, selection and camera **exactly**, read in the same moment history puts them back (Browser A). Classifications follow, and the stored recovery equals the one before.
- **Full screen after undo:** the restored full screen is then refit to the window by the existing maintenance, and its remembered rectangle is exact.
- **Redo:** one redo restores the recorded arrangement and its protection. It is not re-planned from any definition.

**Later edits are unrestricted** (Browser E2, H):

- arrangement → resize Music → move Writing → zoom: nothing pulls panels back;
- undo move → undo resize → undo arrangement, each state exact;
- two different arrangements, then undo, undo, redo, redo, each recorded result exact.

**Rejections** (Browser G): rotated participant, grouped participant, locked nonparticipant, invalid definition, stale assignment, no participants, read-only, an active drag (`busy`), and missing memory. Each leaves the panels, facts, selection, camera, history and protection unchanged.

**Failure containment** (Browser G2): an injected failure during publication is contained by the existing contract:

- the arrangement is not kept, and the earlier unsaved move is what storage holds;
- the canvas stays safe;
- the next arrangement publishes.

The unverifiable-rollback path (persistence suspended, earlier work captured first) is the existing publication path, unchanged; it is covered by `presentation-publication.spec.ts`. The arrangement adds no other failure mode.

**Classification boundary:** establishment runs synchronously right after `published`, in the same call stack, before any save capture (debounced listener) or maintenance can run. It performs WeakMap and WeakSet operations only.

## J. Persistence and portability

**Saving:**

- **Dirty tracking:** every arrangement changes records or facts, so the existing tracking saves it. The equal-geometry Case B always includes another record change.
- **Capture** saves the effective classification.

**IDB (Browser A, F, I):**

| Item | Stored |
|---|---|
| Document | arranged rectangles; nonparticipants hidden and locked |
| Recovery | facts `{}`; `composition[music].current` equal to the arranged rectangle; no Music provenance |
| After undo | composition absent (F); the whole recovery equals the one before (A) |

**Reopening (Browser A, E, I):** switching boards and reloading give the same ordinary board. History is empty and nothing is reapplied.

**Sharing (Browser I):**

- the real Share dialog (stubbed transport), then received in another window;
- arranged geometry, the hidden nonparticipant (with its text) and Music at 880×300;
- protected by the existing import policy;
- an independent copy.

**Exports and copies (Browser I):**

| Path | Result |
|---|---|
| Export | the ordinary archive, unchanged default; no `composition` and no layout information |
| Duplicate | unchanged default |

**No layout information stored:** the stored record and archive contain no definition id, "arrangement", "preset" or "slots".

## K. Permanent tests

**Unit, `src/arrangement.test.ts` (25):**

| Group | Tests |
|---|---|
| Anchoring | 10, including the mandatory fixture, determinism and immutability |
| Restoration | 7 |
| Visibility and eligibility | 5 |
| Definitions and assignments | 3 |

**Browser, `browser-tests/layout-arrangement.spec.ts` (17):**

| Scenario | Tests |
|---|---|
| A, B, C, D | 1 each |
| E | 2 (protection; unrestricted editing) |
| F | 7 (equal geometry) |
| G | 2 (rejection; failure containment) |
| H, I | 1 each |

**Mutation checks** (`docs/diagnostics/stage2a/mutate-arrangement.py`): each change made alone, the source restored and confirmed byte-identical (log `logs/mutate-arrangement.log`):

| Removed | Failed |
|---|---|
| Anchor on the shown subset (anchor on every matched panel) | 1 unit, 1 browser (A) |
| Nonparticipant temporary presentation resolved | 5 unit, 1 browser (D) |
| Extra panels hidden | 8 unit, 1 browser (C) |
| Arranged Music protected | 2 browser (A, E) |
| Equal-geometry decision (marking the kept record directly instead) | 3 browser (the three Case B history tests) |
| Not marked as set by hand (marking it instead) | 1 browser (A) |
| Camera untouched (moving it instead) | 1 browser (A) |

## L. Final verification

All results are for the final Stage 2A implementation.

| Check | Result |
|---|---|
| TypeScript, `tsc -b --force` | clean |
| Vitest | **84 files, 833 tests passed** (808 + 25 new) |
| Script tests | 13 passed |
| `layout-arrangement.spec.ts` | 17/17 |
| Related suites: composition protection (36), publication, presentation integration, automatic geometry, lifecycle safety, shared presentation, multi-tab persistence | **144/144**, including the tldraw identity compatibility test |
| **Complete Chromium suite** (24.8 min; `src`, `api` and `browser-tests` checksummed identical before and after, `444b215b…`) | **425 tests: 411 passed, 13 failed, 1 skipped.** The 13 are exactly the known baseline (11 `music-discovery`, `editor-mode-zoom:178`, `toolbar-menu-columns:59`). The skip is `boards.spec.ts:373`. No new failures. Both intermittent tests passed this run, which is not a resolution. |
| Production build | succeeded. The arrangement code is included (its strings are present, as production code). Absent from the bundle: `__presentation` (the development hook the tests use), the development share flag, `startProjectionHere`, the diagnostic `arrangeForDiagnostic`, and the test definition ids. `isCompositionProtected` is present, as before. |
| Versions | tldraw 3.15.6; IndexedDB 3; archive format 3; recovery version 1; dependencies and lockfile unchanged; sharing on; export and duplication defaults unchanged |
| Generated screenshots | `docs/screenshots` restored |

**Test inventory:**

- **Browser:** 408 → **425** (+17).
- **Unit:** 808 → **833** (+25).
- **Changed expectations:** none.
- **Removed or weakened:** none.

## M. Decisions made without explicit guidance

1. **Slot identity is the slot type.** It is simplest and matches the agreed catalogue (one per type). Explicit slot ids would only be needed if a catalogue ever had two slots of one type. **Approval:** not required.
2. **Equal-geometry witnesses.**
   - **Selected:** ordered decisions held by the step's new meta object and new records.
   - **Alternatives considered:**
     - meta object alone, which fails when the facts do not change;
     - forcing record replacement, which is prohibited;
     - marking directly, which corrupts history.
   - **Consequence:** the H.4 limitation (deleting every witness).
   - **Approval:** recommended acknowledgement.
3. **Stacking is preserved; revealed participants are not brought to front.**
   - **Why:** bringing several panels to front would need several new ordered indices (a new policy), and slots never overlap.
   - **Consequence:** a revealed participant may sit under an unrelated non-panel shape.
   - **Approval:** confirm in Stage 2C/2D.
4. **Hand-set marks on participants** are kept only for an unchanged size (H.2). **Approval:** not required (follows the specification's "genuinely retained").
5. **Arrangement-mode publication rules narrowed** to writes that change geometry, so rotated or fitted nonparticipants can be hidden (G). The minimum and rotation rules for arranged geometry are unchanged.
6. **Hidden panels with a temporary presentation are resolved** to ordinary (E). **Approval:** not required (follows §27).
7. **Case D stays unchanged:** a protection-only difference publishes nothing. **Approval:** a future product decision (§46).

## N. Stage 2B handoff

- **Consume:**
  - `ArrangementDefinition` (id, reference w/h, slots with type `slideshow` | `notes` | `spotify` and x/y/w/h);
  - `validateArrangementDefinition`, to check authored geometry at build or test time;
  - `applyArrangement(definition, assignment)`, the operation.
- **Coordinates:** canvas units from the reference origin. Slots inside the reference, not overlapping, each at least 320×260 (`getPanelMinimumSize`; strict), one per type. Family and aspect metadata may be added beside these fields.
- **Assignment:** `{ slideshow?: panelId, notes?: panelId, spotify?: panelId }`, built by Stage 2C matching.
- **Outcomes:** `{ ok, reason, panelIds?, detail? }`, as in I. Stage 2C maps reasons to copy.
- **Open catalogue questions:**
  - the eight rectangles;
  - whether Music slot heights should allow for the compact player at common zooms (rendering adapts; no constraint is needed);
  - whether family and aspect fields live on the definition or in the catalogue index.

**Remaining release conditions** (unchanged from Step 6C):

- recent-edit durability on reload or navigation;
- logged-in playback;
- browser zoom and OS scaling;
- the deployed-preview share test;
- Music-discovery tests;
- the Editor focus-size and narrow-toolbar decisions;
- the intermittent tests.

## O. Final readiness

1. **Stage 2A technical completion:** complete.
2. **Readiness for Stage 2B:** ready. The definition, validation and operation are stable inputs for catalogue authoring.
3. **Production-release conditions:** as listed in N. Not affected by Stage 2A.

## Final state ownership matrix

| Information | Authoritative owner | Arrangement input/output | Durable storage | History participation |
|---|---|---|---|---|
| Arrangement definition | caller (future catalogue) | input | none | none |
| Reference dimensions | definition | input (validation only) | none | none |
| Slot geometry | definition | input | none | none |
| Panel assignment | caller (future matching) | input | none | none |
| Current panel geometry | tldraw records | output (changes) | document | yes |
| Visibility | tldraw records | output | document | yes |
| Lock state | tldraw records (visibility invariant) | output | document | yes |
| Focus property | tldraw records | output (cleared) | document | yes |
| Restoration facts | page meta | input and output (`meta`) | recovery `facts` | yes |
| Manual-sizing provenance | `handSizedRef` (records) | carried (H.2) | recovery `provenance` | follows records |
| Composition protection | `composedRef` and `decisionsRef` (records, witnesses) | established (H.3) | recovery `composition` | follows records and witnesses |
| Music-choice intent | `musicIntentRef` | untouched | — | follows records |
| Selection | page state | hidden panels dropped | — | yes (session) |
| Camera | editor | not touched | record camera | no |
| Writing content | notes store | untouched | notes | no |
| Active preset identity | **does not exist** | — | — | — |

## Final architecture questions

| # | Question | Answer |
|---|---|---|
| 1 | Definition interface | `ArrangementDefinition` (C) |
| 2 | Assignment interface | `ArrangementAssignment`, slot type → panel id |
| 3 | Where is the pure planner? | `src/arrangement.ts`, `planArrangement` |
| 4 | What does it reuse? | `readCommandInputs`, `withoutStaleEntries`, `resolveOrdinaryGeometry`, `normaliseRestorationState`, `restorationMetaValue`, `checkPanelGeometry`, `CommandPlan`, `runPresentationCommand`, `preparePresentation`, `validatePresentation`, `publishPresentation`, `carryMarks` |
| 5 | Temporary presentations | resolved by the existing resolver, in one change |
| 6 | Missing memory | refused (`restore-unavailable`) |
| 7 | Nonparticipants | resolved to ordinary, then hidden and locked; never deleted |
| 8 | Missing slots | left empty, with no reflow |
| 9 | Hidden participants | revealed and unlocked |
| 10 | Anchor | the shown participants' (else all participants') ordinary bounds centre is aligned with the same participants' slot bounds centre |
| 11 | Viewport scaling? | No |
| 12 | Camera changed? | No |
| 13 | Locks and stacking | existing visibility invariant; indices preserved |
| 14 | Unsupported inputs | grouped or rotated participants; locked panels; hidden-unlocked panels; missing memory; malformed facts; grouped or rotated panels needing a rectangle |
| 15 | Publication entry point | `applyArrangement` |
| 16 | How one undo restores everything | one publication: one stopping point and one `store.put` |
| 17 | Manual-sizing provenance | kept only for an unchanged size; never created |
| 18 | Composition protection | `establishesComposition`, after publication |
| 19 | Equal geometry | ordered decisions held by the step's new objects (H.4) |
| 20 | Genuine no-op | records and facts equal: `unchanged`, no step |
| 21 | Later Music changes | the existing Policy B rules |
| 22 | Persistence | the existing atomic save |
| 23 | Preset information stored with the board | none |
| 24 | Preset information in the archive | none |
| 25 | New state, history or persistence systems? | No |
| 26 | Can Stage 2B build on this? | Yes |
| 27 | What remains | the catalogue (2B), matching and picker (2C), integration and acceptance (2D), and the release items in N |
