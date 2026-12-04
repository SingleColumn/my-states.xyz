# Stage 2B: layout preset catalogue and visual geometry authoring

Status: **technically complete and committed as the Stage 2B checkpoint** on `feature/canvas-layout-presets`. Not pushed, merged or deployed.

> **The eight layouts are DRAFTS awaiting the owner's visual approval.** Their geometry is a starting proposal, marked `status: 'draft'` in the catalogue. Nothing in this report is an approval of the designs.

**Evidence labels:**

| Label | Meaning |
|---|---|
| **Source** | code inspection |
| **Unit** | permanent Vitest |
| **Browser** | permanent Playwright, Chromium |
| **IDB** | stored IndexedDB records read back |
| **Diag** | temporary script in `docs/diagnostics/stage2b/`, not committed |

---

## A. Executive summary

**Implemented:**

| Piece | Where |
|---|---|
| The catalogue: eight draft definitions, catalogue validation and access functions | `src/layoutCatalogue.ts` |
| A pure extractor that reads a layout from selected canvas panels | `src/layoutExtraction.ts` |
| A **development-only** layout authoring tool: extract, inspect, copy or download JSON; keep or paste a layout; apply drafts or kept layouts through the production `applyArrangement`; fit the camera for review | `src/LayoutAuthoringDialog.tsx`, opened from Settings > Developer |

**Catalogue status:**

- **Complete and valid:** exactly the eight agreed family, variant and ratio combinations.
- **Exact references:** each reference is the composition's outer bounds and matches its declared ratio exactly.
- **Arrangement rules:** every entry passes `validateArrangementDefinition` (minimums from `getPanelMinimumSize`; no overlaps).
- **Applies cleanly:** every entry applies through the production operation (Browser).

**Authoring tool status:**

- **Workflow:** working end to end. Extract, then move, then apply, gives back the sizes and relative positions; one undo restores the board.
- **Read-only:** extraction changes nothing (Browser: board, facts, selection, camera, history and stored record are identical).
- **Not shipped:** the tool is absent from the production bundle.

**Draft geometry status:** eight drafts, screenshotted with real content and Spotify's real embed. Three were revised after the first screenshots (D). They are ready for owner review, **not approved**.

**Equal-geometry witness deletion (Part J): corrected.** Deleting the panels whose records witnessed an equal-geometry establishment no longer releases Music. It was reproduced before the correction; the uninterrupted and reloaded sequences now agree (H).

**Verification:** tsc clean; Vitest 849/849; script tests 13/13; complete Chromium 431 tests: 416 passed, 13 known baseline failures, plus 1 new intermittent camera-reload result under load that passes 5/5 alone (I), 1 skipped; build clean, with no authoring code in the bundle.

**Readiness:**

| Determination | Result |
|---|---|
| Owner visual review | ready |
| Stage 2C technical work | can begin |
| User-facing activation | waits on the owner's approval of the geometry (and Stage 2C/2D) |

## B. Repository and scope

**Baseline:**

| Item | Value |
|---|---|
| Branch | `feature/canvas-layout-presets` |
| Worktree | `C:\local-dev\my-states-canvas-layout-presets` |
| Starting commit | Stage 2A `b7dbf1c355a5587a66afef4555815dbb10ad9745`, on Step 6C `e8e1bb6`. Steps 1, 2, 3, 4B, 5B and 6B are in its ancestry (verified). |
| Versions | tldraw 3.15.6; IndexedDB 3; archive format 3; recovery version 1. No dependency or lockfile change. |
| Sharing | composition-preserving sharing on (`SHARE_AS_COMPOSED_APPROVED = true`) |
| Original worktree | only its two known entries (read-only check), untouched |

**Files:**

| File | Kind |
|---|---|
| `src/layoutCatalogue.ts` | new; catalogue types, eight drafts, validation, access |
| `src/layoutExtraction.ts` | new; pure extraction and JSON |
| `src/LayoutAuthoringDialog.tsx` | new; development-only tool |
| `src/AppSettings.tsx` | Developer section: "Open layout authoring", guarded by `import.meta.env.DEV` |
| `src/App.tsx` | lazy, development-only loading of the tool; the witness-deletion correction (H) |
| `src/layoutCatalogue.test.ts`, `src/layoutExtraction.test.ts` | new, unit (9 + 7) |
| `browser-tests/layout-authoring.spec.ts` | new, browser (4) |
| `browser-tests/layout-arrangement.spec.ts` | +2 browser tests (witness deletion, with and without reload) |

**Diagnostics (untracked):**

- `docs/diagnostics/stage2b/`: `drafts.diag.ts` and the screenshots in `screens/`, logs.
- The earlier diagnostics and the six Stage 1 assessment reports are preserved, untracked.

## C. Catalogue representation (`src/layoutCatalogue.ts`)

```ts
export type LayoutFamily = 'images-writing-music' | 'images-writing' | 'images-music'
export type LayoutAspectRatio = '16:9' | '1:1'
export type LayoutStatus = 'draft' | 'approved'
export type LayoutFamilyVariant =
  | { readonly family: 'images-writing-music'; readonly variant: 'classic' | 'writing-led' }
  | { readonly family: 'images-writing'; readonly variant: 'balanced' }
  | { readonly family: 'images-music'; readonly variant: 'balanced' }
export type LayoutPresetDefinition = ArrangementDefinition & LayoutFamilyVariant & {
  readonly aspectRatio: LayoutAspectRatio
  readonly status: LayoutStatus
}
```

**Structure:**

- **No second copy of the geometry:** an entry *is* an `ArrangementDefinition`.
- **Picker metadata:** family, variant, aspect ratio, id and status are fields beside it. The planner ignores them.
- **No unsupported combinations:** the discriminated union rules out family and variant pairs that don't exist.
- **Required slot types:** `LAYOUT_FAMILY_SLOT_TYPES`.

**Validation** (`validateLayoutPreset`, `validateLayoutCatalogue`):

1. `validateArrangementDefinition` (finite, positive, inside the reference, no overlaps, supported types, minimums from the production geometry).
2. A known family and variant.
3. A known ratio and status.
4. Exactly the family's slot types.
5. The reference equals the slots' outer bounds, from (0, 0).
6. The ratio is exact (`aspectRatioDifference` = 0, to 1e-9 relative).
7. For the catalogue: unique ids, unique combinations, and all eight present.

**Access:** `getLayoutPresets()`, `getLayoutPreset(id)`, `getLayoutPresetsByFamily(family)`. All data is deep-frozen.

**Ids:**

- `images-writing-music-classic-16-9`, `-classic-1-1`, `-writing-led-16-9`, `-writing-led-1-1`
- `images-writing-balanced-16-9`, `images-writing-balanced-1-1`
- `images-music-balanced-16-9`, `images-music-balanced-1-1`

**Not board state:** ids identify catalogue entries only. They are never stored with a board or shared (Stage 2A I already checks that stored records and archives carry no layout information).

The catalogue is imported by the development tool and tests only. It is not in the production bundle yet, and no user-facing command exists.

## D. The eight draft layouts (awaiting owner visual approval)

All geometry is in canvas units with a **20-unit gap** between panels. Screenshots are the real application at 1440×900 and 1280×720. After applying, the camera was fitted to the arranged panels as a separate step, for viewing only. The content was:

- the bundled sample image collection;
- a page of Writing (heading, paragraphs and a list);
- a track in Spotify's real embedded player (it shows a 30-second preview; nothing was played).

**Screenshots:** `docs/diagnostics/stage2b/screens/<id>-1440x900.png` and `-1280x720.png` (untracked).

In every case the real player loaded and nothing was cut off (`cut 0`).

### Images + Writing + Music, Classic

**16:9** (`images-writing-music-classic-16-9`), reference 1600×900:

| Panel | x | y | w | h |
|---|---:|---:|---:|---:|
| Images | 0 | 0 | 760 | 900 |
| Writing | 780 | 0 | 820 | 540 |
| Music | 780 | 560 | 820 | 340 |

- **Rationale:** Images is the tall anchor on the left, with Writing over Music on the right. Writing's 820 units give a comfortable line length. Music's 340 height holds the search row, the buttons and the sharp 152 px player.
- **Observations:** a balanced first impression. The image fills its height.

**1:1** (`images-writing-music-classic-1-1`), reference 1200×1200:

| Panel | x | y | w | h |
|---|---:|---:|---:|---:|
| Images | 0 | 0 | 700 | 700 |
| Music | 0 | 720 | 700 | 480 |
| Writing | 720 | 0 | 480 | 1200 |

- **Rationale:** independently authored, a different topology from 16:9. The first draft kept the left Images column (580×1200), but the slideshow's picture area grows only to the panel's width, leaving large empty bands above and below. Images therefore became a square, with Music beneath it and Writing as a full-height 480-wide column (about 60 characters per line).
- **Observations:** the Images panel is now well filled. Music has spare height below its player.

### Images + Writing + Music, Writing-led

**16:9** (`images-writing-music-writing-led-16-9`), reference 1760×990:

| Panel | x | y | w | h |
|---|---:|---:|---:|---:|
| Writing | 0 | 0 | 1020 | 990 |
| Images | 1040 | 0 | 720 | 590 |
| Music | 1040 | 610 | 720 | 380 |

- **Rationale:** Writing takes the dominant left column, 58% of the composition's area, against 31% in Classic. Images and Music share the right column.
- **Observations:** Writing is clearly the subject. Its lines are long at full zoom (about 100 characters); the owner may prefer a narrower Writing column.

**1:1** (`images-writing-music-writing-led-1-1`), reference 1300×1300:

| Panel | x | y | w | h |
|---|---:|---:|---:|---:|
| Writing | 0 | 0 | 1300 | 820 |
| Images | 0 | 840 | 760 | 460 |
| Music | 780 | 840 | 520 | 460 |

- **Rationale:** Writing as a wide band on top, with Images and Music side by side beneath. Writing has 63% of the area.
- **Observations:** the Writing lines are very long at full width. At the fitted zoom the text is small at 1280×720, and the Music title is cut by the player's own layout. A narrower Writing panel with a side column is the main alternative for the owner to try.

### Images + Writing, Balanced

**16:9** (`images-writing-balanced-16-9`), reference 1600×900:

| Panel | x | y | w | h |
|---|---:|---:|---:|---:|
| Images | 0 | 0 | 820 | 900 |
| Writing | 840 | 0 | 760 | 900 |

- **Rationale:** side by side. Images is slightly wider, since a picture uses width while Writing reads best at about 760 units.
- **Observations:** this reads as balanced. The image fills its height.

**1:1** (`images-writing-balanced-1-1`), reference 1100×1100:

| Panel | x | y | w | h |
|---|---:|---:|---:|---:|
| Images | 0 | 0 | 600 | 1100 |
| Writing | 620 | 0 | 480 | 1100 |

- **Rationale:** side by side in a square. The first draft (540 and 540) left Images narrow; Images now has the extra width.
- **Observations:** two tall panels. The picture is still bounded by Images' width, with empty bands above and below. A stacked square would make Writing's lines too long. **This draft depends most on the owner's preference.**

### Images + Music, Balanced

**16:9** (`images-music-balanced-16-9`), reference 1600×900:

| Panel | x | y | w | h |
|---|---:|---:|---:|---:|
| Images | 0 | 0 | 1180 | 900 |
| Music | 1200 | 0 | 400 | 900 |

- **Rationale:** Images dominates, and Music is a narrow full-height column. The first draft gave Music 480 units, which mostly showed empty panel.
- **Observations:** the player is complete. The Music column is still mostly empty space around the player until a search shows results, which is how the Music panel behaves (no rendering change was made). The track title truncates at 1280×720.

**1:1** (`images-music-balanced-1-1`), reference 1000×1000:

| Panel | x | y | w | h |
|---|---:|---:|---:|---:|
| Images | 0 | 0 | 1000 | 620 |
| Music | 0 | 640 | 1000 | 360 |

- **Rationale:** Images over a wide Music strip.
- **Observations:** the player is complete and wide. Some empty space remains below the player.

**Constraints for the owner** (existing behaviour, not changed):

1. The slideshow's picture area is bounded by the panel's width, so tall Images slots show empty bands.
2. The Music player is a fixed-height strip (152 px sharp, 80 px compact). Tall Music slots show space around it until search results fill it.

## E. Geometry extractor

**Entry point:** Settings > Developer > **Open layout authoring**.

- **Shown only when** `import.meta.env.DEV` is true and App passes its handler.
- **Loaded with** `lazy(() => import('./LayoutAuthoringDialog'))` in a branch that production builds drop.
- **Not a modal:** a floating panel, so panels can be selected on the canvas while it is open.

**Selection:**

- Only the **selected** panels are used: one Images, one Writing and/or one Music panel, forming one of the three families.
- **Refused:** two of a type (`duplicate-type`, never guessed), unsupported types, other combinations, a family different from the chosen one.
- **Each panel must be** visible, upright, ungrouped and in ordinary presentation. Not full screen, in focus view or with its search put away (`temporary-presentation`). Nothing is resolved or modified to make a panel eligible.

**Pure extraction** (`extractArrangement(selected, facts, { family?, variant?, aspectRatio? })`):

- **Source:** the panels' authoritative records (from `readCommandInputs`; no DOM or screenshot).
- **Normalisation:** the reference is the outer bounds (`max − min`), and each slot is `(x − minX, y − minY, w, h)`. No scaling or rounding.
- **Order:** slots appear in the arrangement types' order, whatever the selection order.

**Reported:**

- family, chosen variant and ratio;
- reference size and measured ratio;
- difference from the intended ratio;
- each normalised rectangle;
- `validateArrangementDefinition`'s result;
- warnings;
- `catalogueReady`;
- a schematic SVG preview drawn from the same rectangles.

**Drafts that still extract:** an overlap, a size below the minimum, or a ratio mismatch still extracts, reported and not catalogue-ready, so a draft can be inspected.

**Output:**

- **JSON** (`extractedDefinitionJson`): id, family, variant, aspect ratio, `status: 'draft'`, reference and slots. No board, panel, note or music identity; no content, theme, camera, history or classification (Unit and Browser).
- **Copy JSON** writes it to the clipboard.
- **Download JSON** saves `<id>.layout.json`.

**Read-only** (Browser): opening the tool, extracting, changing the choices, downloading and closing leave everything identical. That covers the panels (records, visibility, locks, focus, indices), facts, selection, camera, undo depth and the stored record's `updatedAt`.

**Production bundle:** see I. None of the tool's strings or code are in the bundle.

## F. Owner authoring procedure

1. **Start a development build.** Run `npm run dev` in the worktree and open the printed local address (as for any development work).
2. **Use a disposable board.** Board menu > New board. Applying a layout hides every other panel on the board.
3. **Open the tool.** Settings (gear, top right) > Developer > **Open layout authoring**.
4. **Start from a draft (optional).** On the canvas, select the panels to arrange: drag a selection box, or Shift-click one Images, one Writing and one Music panel. Then choose a draft under *Apply a catalogue draft* and press **Apply draft to selection**. **Fit view to selection (camera only)** frames it for looking.
5. **Move and resize** the panels with the normal canvas handles until the composition looks right.
6. **Select exactly the layout's panels.** *Extract from the selection* updates as you go.
7. **Inspect.** Choose the *Variant* and *Aspect ratio*, then read *Reference* (size, measured ratio, and how far it is from the chosen ratio), *Validation*, any warnings, and the preview. The catalogue needs the ratio **exact**.
   - The tool does not round or snap; drag the edges until the difference reads "exactly".
   - Or send the nearest draft and ask for it to be made exact: one dimension is adjusted, stated in the change.
8. **Extract.** Press **Copy JSON** or **Download JSON**, and send the JSON with the id it shows. It replaces that entry in `src/layoutCatalogue.ts` (the coding agent keeps `status: 'draft'` until you approve it, then sets `'approved'`).
9. **Reapply to confirm.** Press **Keep to apply**. Move the panels anywhere, select them, and press **Apply kept layout to selection**: the sizes and relative positions come back, placed by the arrangement's anchor. One undo returns the board. Revised JSON can also be pasted into *Layout to apply*.

No arrangement code needs to change to revise a layout.

## G. Round-trip evidence (Browser, `layout-authoring.spec.ts`)

**Extraction:**

| Panel | Composed on the canvas (x, y, w, h) | Extracted slot |
|---|---|---|
| Images | (100, 50, 600, 700) | (0, 0, 600, 700) |
| Writing | (720, 50, 640, 420) | (620, 0, 640, 420) |
| Music | (720, 490, 640, 330) | (620, 440, 640, 330) |

The extracted reference is 1260×770. The layout was kept.

**Reapplying:**

- **Panels moved:** Images to (−720, −300, 460, 720), Writing to (−220, …) and Music to (280, …), all at the default sizes.
- **Applied the kept layout** (published).
- **Sizes:** 600×700, 640×420, 640×330, identical.
- **Relative offsets:** Writing and Music sit (620, 0) and (620, 440) from Images, identical.
- **Anchor:** the shown panels' ordinary bounds were −720…740 × −300…420, centre (10, 60), and the arranged bounds' centre is (10, 60).
- **One undo:** the panels exactly as before.

**The specification's fixture (§27):** the Stage 2A rectangles extract to the reference 1600×900 and slots (0,0,700,900), (720,0,880,580), (720,600,880,300) exactly (Unit and Browser). The JSON matches; the read-only state is identical.

**Missing assignment** (Browser): `images-writing-music-classic-16-9` was applied with only Images and Writing selected.

- Their slot sizes and relative position (780, 0) are exact.
- Music is hidden, as a nonparticipant, and no Music panel is created.
- The definition is unchanged afterwards.

**All eight drafts** (Browser), each applied to the selected panels with a Video panel also on the board:

- every slot exact;
- every other panel hidden;
- Music protected exactly when the layout has Music;
- camera unchanged;
- one undo restores panels and facts exactly.

**Persistence:** the arrangement's persistence is Stage 2A's, unchanged (IDB evidence there). Extraction saves nothing: the stored `updatedAt` is unchanged.

## H. Equal-geometry witness deletion (Part J)

**Reproduced** (Browser, before the correction; `layout-arrangement.spec.ts`, "deleting the witness panels…"):

- **Setup:** Music released, at its slot. Images hidden, so the arrangement writes only Images, which is the only witness. Music's record is unchanged, and Music becomes protected.
- **Without a reload:** deleting Images made Music **unprotected** (the assertion failed).
- **With a reload before the deletion:** Music **stayed protected**, because capture had saved protection and the loaded record is marked directly.
- **So the two sequences differed.**

Two side findings:

- **Hidden panels can't be deleted.** `deletePanel` does not delete a hidden, locked panel (tldraw skips locked shapes), so hidden nonparticipant witnesses always survive. Only revealed participants and moved records can be deleted.
- **Undo depth:** my first test assumed one undo per deletion; the corrected test only deletes panels that can be deleted.

**Correction** (`App.tsx`, `deletedWitnessesRef` and an after-delete side effect):

- **Deletion:** when a record holding decisions is deleted, it is kept per panel record id, and goes on holding its decisions while that id stays deleted.
- **Undo of the deletion** puts the record itself back (a witness again).
- **Other deletions:** deleting a record that never witnessed anything, for example in another branch of history, replaces the entry, so a stale decision cannot reach a branch that never had the arrangement.
- **Board opening:** the map is cleared when a board is opened.
- **No new state:** nothing is persisted, no mark is removed, no geometry or property changes, and there is no new history.

**After the correction** (Browser, both variants):

1. Deleting Images and then Writing leaves Music protected.
2. Zoom and a return from the player leave it unchanged (search not put away).
3. Stored `composition.current` is present.
4. Undo and redo of each deletion keep it protected.
5. Undoing past the arrangement makes it unprotected.
6. In that branch, deleting Writing (never a witness there) leaves it unprotected.
7. A resize by hand still releases it.

**Regression:** the 7 earlier equal-geometry tests pass; the 6B/6C history sequences, metadata releases and music-choice tokens pass in the complete run, as does the identity compatibility test.

**Remaining:** none for this case.

## I. Verification

All results are for the final Stage 2B implementation.

| Check | Result |
|---|---|
| TypeScript, `tsc -b --force` | clean |
| Vitest | **86 files, 849 tests passed** (833 + 9 catalogue + 7 extraction) |
| Script tests | 13 passed |
| `layout-authoring.spec.ts` (new) | 4/4 |
| `layout-arrangement.spec.ts` | 19/19 (17 + 2 witness deletion); the witness tests failed before the correction |
| **Complete Chromium suite** (29.4 min; `src`, `api` and `browser-tests` checksummed identical before and after, `9227d86b…`) | **431 tests: 416 passed, 14 failed, 1 skipped.** See the breakdown below. |
| Production build | succeeded; 3 JS chunks, the same as before (no authoring chunk) |
| Bundle checks | absent: "Layout authoring", "Keep to apply", the tool's test ids, `extractArrangement`, the catalogue ids, `__presentation`. Present, as production code: Stage 2A's arrangement and the panel report. |
| Other checks | no picker or user-facing layout command; tldraw 3.15.6; IndexedDB 3; archive format 3; recovery version 1; dependencies and lockfile unchanged; sharing on; export and duplication defaults unchanged |
| Generated screenshots | `docs/screenshots` restored |

**The 14 Chromium failures:**

- **13** are exactly the known baseline: 11 `music-discovery`, `editor-mode-zoom:178`, `toolbar-menu-columns:59`. The skip is `boards.spec.ts:373`.
- **1 is new in this run: `boards.spec.ts:116`** ("the camera survives a reload after a pan and a zoom").
  - **What failed:** the test takes the on-screen camera right after a Ctrl+wheel zoom. Under the suite's load the zoom was still changing: 0.9644 was taken, and 1.0608 was saved and restored.
  - **Re-run alone:** passed 5/5.
  - **Why it is not Stage 2B:** Stage 2B changes no camera, save or wheel code. The test deletes no panel and does not open the tool.
  - **Classification:** a **new intermittent result under load**, likely test synchronisation, not proven. It is recorded here and **not** counted as baseline or as resolved.

**Test inventory:**

- **Browser:** 425 → **431** (+6).
- **Unit:** 833 → **849** (+16).
- **Changed expectations:** none.
- **Removed or weakened:** none.

## J. Decisions made without explicit guidance

1. **The catalogue entry is the arrangement definition**, with metadata and `status` beside it (`'draft'` or `'approved'`). The status keeps the approval boundary visible in the data.
2. **Exact ratio, no tolerance.** Catalogue entries must match to floating-point precision (1e-9 relative). The extractor reports the difference but doesn't snap, so reaching "exactly" by dragging may take care, or a stated one-dimension adjustment (F.7).
3. **Draft geometry:**
   - **Gap:** 20 units.
   - **Square slots for Images where possible:** the slideshow's picture area is bounded by width.
   - **Writing widths of 480–1020:** narrower in square layouts, for line length.
   - **Topology:** independently chosen per ratio. Classic 1:1 and Classic 16:9 differ in topology.
4. **Authoring tool:**
   - **Entry:** Settings > Developer (the existing development location), shown in development builds only, even where the panel report is enabled in production.
   - **Placement:** a non-modal floating panel.
   - **Keeping a layout:** an explicit "Keep to apply" step, because live extraction follows the panels and would otherwise reapply their new geometry.
   - **Pasting:** pasted JSON is checked with `validateArrangementDefinition` before applying.
5. **Assignment from the selection, for authoring only:** exactly one selected panel per slot type. Two of a type are refused. Selected panels of types the layout doesn't have are ignored; unselected panels become nonparticipants (hidden). This is not the Stage 2C matching policy.
6. **Witness-deletion correction:** a deleted witness keeps its decisions per record id (H). **Approval:** recommended acknowledgement, since it extends the Stage 2A mechanism.

## K. Stage 2C handoff

- **Catalogue:** `getLayoutPresets()`, `getLayoutPreset(id)`, `getLayoutPresetsByFamily(family)`. Entries are `LayoutPresetDefinition` (C).
  - **Slot types:** `LAYOUT_FAMILY_SLOT_TYPES` (`slideshow`, `notes`, `spotify`).
  - **Metadata:** family, variant, aspect ratio, id and status.
  - **Thumbnails** can be drawn from the slots, as the tool's `Preview` does.
- **Operation:** `applyArrangement(definition, assignment)` in `App.tsx`, with the assignment `{ slideshow?, notes?, spotify? }` holding panel ids. Outcomes are `{ ok, reason, panelIds?, detail? }` (Stage 2A D and I).
- **Outstanding:**
  1. Owner visual approval of the eight drafts, with possible revisions through F.
  2. Matching and ambiguity UI.
  3. The picker.
  4. Stage 2A M.3 (stacking of revealed panels) to confirm in the picker design.
- **No remaining technical activation blocker** from Part J.

**Release conditions** (unchanged; not addressed here):

- recent-edit durability;
- logged-in playback;
- browser zoom and OS scaling;
- the deployed-preview share test;
- the Music-discovery tests;
- the Editor focus-size and narrow-toolbar decisions;
- the intermittent tests.

## Final distinctions

1. **Technical catalogue completion:** complete.
2. **Visual approval of the catalogue geometry:** **not given.** Eight drafts await the owner.
3. **Readiness to activate the user-facing preset feature:** not yet. Stage 2C (matching, picker) and the owner's approval come first.
4. **Production-release readiness:** conditional on the release items in K.
