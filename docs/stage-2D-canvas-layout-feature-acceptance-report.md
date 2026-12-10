# Stage 2D: Canvas layout presets — final integration, refinement and acceptance

## A. Executive summary

**What was verified**

- The Stage 2C state is reconciled. The conditional framing is committed as `d408e82`, and the Stage 2C report has been corrected and given an authoritative checkpoint section (`45af5c8`).
- Framing was checked on every path that can reach it: missing slots, a genuine no-op, refusals, far off screen, zoomed in, full screen and focus, undo and redo, saving, reloading, and sharing at once.
- Choices in progress were checked while the board changes underneath them.
- The picker was checked while the window is resized, along with its labels, its notifications and its keyboard behaviour.
- The whole user path was checked end to end, including Music protection, saving, sharing and screenshot mode.
- Production builds were verified: the actual catalogue (build A) and an isolated fixture with approved entries (build B).

**Corrections made (all bounded, in the picker path)**

1. **A no-op moved the camera.** Choosing the layout already in place ("unchanged") still ran the conditional framing. Framing now runs only after a published arrangement.
2. **Framing bounds were indirect.** Framing used every shown panel. It now uses the assigned participants' final rectangles, explicitly.
3. **A choice in progress could silently substitute.** Panels matched without asking when the chooser opened were re-matched afresh at **Apply layout**, so a replacement could be used silently. Separately, a newly added candidate could make a settled slot ambiguous. Now:
   - the identified panels are kept while the chooser is open;
   - anything that has gone, or a newly filled slot, is reported;
   - the person applies again.
4. **The picker could stay clipped after a window resize.** It is now re-measured on resize while open.
5. **Two candidates with the same label could not be told apart.** They now get a neutral "(1 of 2)" number.
6. **A rejection could be announced twice** (in the picker and as a toast). Ordinary refusals now appear once, in the picker. The canvas-paused and contained-failure warnings remain the app's own toasts, and the picker closes for them.

**Status**

| Question | Answer |
|---|---|
| Technical completion | **Complete.** Every technical criterion in the brief is met, with the evidence in C to I. No material regression is open. |
| Visual approval | **Not given.** All eight layouts remain drafts; the owner review material is in F. |
| Production availability | **None.** With no approved layout, a production build shows no Layouts control (verified, H). |
| Deployment readiness | **Not ready.** Product activation awaits owner approval, and the application-wide release items in K remain open. |

## B. Repository and baseline

| Item | Value |
|---|---|
| Branch | `feature/canvas-layout-presets` |
| Worktree | `C:\local-dev\my-states-canvas-layout-presets` |
| Final Stage 2C | `7340fb5` (picker), then `d408e82` (conditional framing, committed) |
| Stage 2C report reconciliation | `45af5c8`, documentation only: section O, and the corrected bundle statement |
| Stage 2D start | `45af5c8` |
| Stage 2D final | the commit "feat(canvas): complete layout preset integration and acceptance", the child of `45af5c8` (hash in the final response) |

**Ancestry:**

- All of these are ancestors of the final commit: `99e3586`, `d0dd7b9`, `477d3ed`, `9339496` (given as `93394963`), `9907387`, `619e4ba`, `e8e1bb6`, `b7dbf1c`, `5580a9f`, `c0cd789`, `7340fb5`, `d408e82` and `45af5c8`.
- No reset, rebase or new branch was made.
- A detached, temporary worktree of `7340fb5` (`C:\local-dev\zz-2c-7340fb5`) was used only for the intermittent comparison in I, then removed. `git worktree list` is as before.

**Versions** (all unchanged):

| Item | Value | Where |
|---|---|---|
| tldraw | 3.15.6 | installed, and `package-lock.json` |
| IndexedDB | version 3 | `storage.ts` `DB_VERSION` |
| Archive format | 3 | `boardArchive.ts` |
| Local recovery | version 1 | `presentationRecovery.ts` |
| Sharing as composed | enabled | `SHARE_AS_COMPOSED_APPROVED = true` |
| `package.json` and lockfile | unchanged since before Stage 2A | |

**Original worktree** `C:\local-dev\music-images-canvas`: checked read-only. Its entries are still ` m .worktrees/feature-user-auth` and ` M src/styles/images.css`, untouched.

**Files changed in Stage 2D:**

- `src/App.tsx`: `applyLayout` frames only after publishing, and from the participants. A `quiet` option on `runPresentationCommand` and `applyArrangement`.
- `src/layoutMatching.ts`: `PendingLayoutChoice`, `openPendingLayout`, `pendingCandidates`, `settlePendingLayout`.
- `src/LayoutPicker.tsx`: uses the pending choice; re-measures on resize; `distinctLabels`; the "included" line; one notification.
- `src/styles/layout-picker.css`: `.layout-chooser-included`.
- `src/layoutMatching.test.ts`: 8 new tests.
- `browser-tests/layout-picker.spec.ts`: scenario F's expected wording updated (J.3).
- `browser-tests/layout-acceptance.spec.ts`: new, 13 tests.
- This report.

## C. Conditional framing

> **Historical evidence.** This section was written when the square layouts were their first size (references 1200, 1100 and 1000 units). The 1:1 layouts have since been redrawn at 75% (section M; current geometry in the F table). The framing **behaviour** is unchanged and its browser tests were re-run against the revised geometry (M). The full regression run and the production builds were not: they verify the earlier catalogue. Numbers below are the ones first tested unless marked "now".

**Behaviour** (`App.tsx` `applyLayout`, the picker's path only):

| Situation | Behaviour | Evidence |
|---|---|---|
| Result already fully visible | View unchanged | Stage 2C scenario A, which starts zoomed out |
| Outside the view, fits at the current zoom | Pans only; the zoom is identical | "far off screen" (20 windows away, zoom equal to 9 places); Stage 2C pan-only test |
| Too large for the view | Zooms out to fit, then centres | "zoomed in it zooms out": zoom equals the fit zoom for the square reference (1200 × 1200 when first tested; now 900 × 900) |
| Could be shown larger | Never zooms in (`noZoomIn`) | Mutation M16 (Stage 2C) |
| Refused (picker or planner) | View unchanged | "refused layouts leave the view"; "said once" (contained failure: camera equal) |
| Genuine no-op (`unchanged`) | View, panels, facts and history unchanged, even with the panels off screen | "quiet no-op" (whole snapshot equal). **Corrected** in 2D, mutation D1. |
| Contained failure | No framing; the app's warning only | "said once" |

**Bounds:**

- The union of the page bounds of the **assigned participants that are shown**, read after publication. So the bounds are the final ordinary rectangles. They are not:
  - the layout's reference rectangle;
  - empty slots;
  - hidden nonparticipants;
  - a full-screen rectangle;
  - the pre-arrangement geometry.
- Evidence:
  - "missing slots": with two participants (Classic 1:1, no Images: 1200 × 550 placed when first tested; now 900 × 412) and with one participant (1200 × 630; now 900 × 473), the zoom used is exactly `min(previous zoom, fit zoom for the placed panels)`, and is greater than the fit zoom for the square reference (1200 × 1200; now 900 × 900). The test now zooms in first, so that framing has to zoom out.
  - A hidden panel 20,000 units away does not widen the framing (mutation D2).
- The canvas holds only panels (Stage 1 architecture; `uiOverrides` removes the shape tools), so no other Canvas object can enter the bounds.

**Coordinates:**

- tldraw page space for the bounds.
- `isWithinUsableViewport` maps them to screen space as `(p + camera) × z + viewport origin`, and compares them with the usable viewport: below the toolbar (`chromeRect.bottom`) and inside 16 px margins.
- The fit uses the existing `calculateFitCamera`, with the maximum zoom limited to the current zoom.

**Order of events:**

1. Framing runs only when `applyArrangement` returns `{ ok: true, reason: 'published' }`, synchronously after publication. By then the arrangement's composition protection (Policy B) is already recorded.
2. The camera change is not an undo step, so tldraw history is unaffected.
3. The board save that the arrangement scheduled is still debounced. It captures `editor.getCamera()` when it runs, so it captures the framed camera.

**Full screen and focus:** Writing in full screen and Music in focus, then Classic 16:9. Afterwards the facts are `{}`, the panels are at their slot sizes, everything is on screen, and the zoom is at least the fit for 1600 × 900.

**Persistence:**

- Framed, saved and reloaded: the camera is restored to 6 decimal places and all panels are on screen.
- The existing debounced save carries the camera. No new save mechanism was added.
- The known distinction between a queued save and a durable write still applies. An immediate tab close is outside this exercise (K).

**Immediate sharing:**

- A second layout is applied, then **Share** is pressed without waiting.
- The archive's `presentation.framing.region` contains the arranged panels.
- The recipient receives the arranged geometry, visibility, Writing (shown and hidden), Images and protected Music, all on screen for the recipient.
- No layout id, slots or ratio are in the manifest.
- The recipient's own move survives reopening the link. Transport was **stubbed**.

**Undo and redo:**

- Undo restores the panels and leaves the framed view.
- Redo restores the recorded arrangement and leaves the view the person has, here deliberately zoomed in 3× before redoing. It does not frame again and does not re-read the catalogue.
- If that leaves panels off screen, the existing navigation and Fit controls apply.

**Zoom limits** (source-grounded, not exercised in a browser):

- `fitEditorToBounds` clamps to tldraw's minimum zoom (`zoomSteps[0] × baseZoom`). It does not override it.
- The largest catalogue composition is 1760 × 990, which fits at the minimum zoom of 0.1 whenever the usable area is at least 176 × 99 px. So no catalogue layout can exceed the limit at desktop sizes.
- If a larger composition ever existed and did not fit, it would be centred at the minimum zoom with its edges off screen. That is the existing clamping behaviour (unit test "clamps", `canvasView.test.ts`).

## D. Matching and freshness

**A choice in progress** (`layoutMatching.ts` `PendingLayoutChoice`, held only while the chooser is open):

| Case | Before 2D | Now | Evidence |
|---|---|---|---|
| Images A (matched without asking) is removed and Images D added while choosing Writing | **D used silently** at Apply | "The board changed. The Images panel is no longer available. "…" will be used instead. Check, then apply again." Nothing changes until the second Apply, which then uses D. | unit "a matched panel removed"; browser "not replaced silently"; mutations D3 and D4 |
| A matched panel becomes unusable, with nothing else of its type | Would have been hidden | Blocked: the planner's reason, **Apply layout** disabled, Cancel only | unit "can no longer take part" |
| A new second candidate appears for a settled slot | That slot became ambiguous | The identified panel is kept; no extra question | unit "new second candidate"; browser (second Images panel: the original is placed, the new one hidden) |
| A chosen panel is removed, with several left | "Choose again" (2C) | Kept, with the clearer "The Writing panel you chose is no longer available. Choose Writing again." | unit; Stage 2C F |
| A slot empty at opening gains a panel | Would have been placed silently | "Music: "…" will now be placed too. Check, then apply again." | unit "added" |
| Two slots to choose | not tested | Independent radio groups. Apply waits for both. Cancel changes nothing. One undo step. | browser "chosen independently" |
| Switch board and back | closes (2C) | Closed both ways, nothing applied to either board, and a fresh chooser on reopening | browser "switching to another board and back" |

**Other notes:**

- **The other slots are said.** Under the radio groups, a muted line names what **Apply layout** will also do, for example "Images: jaumecopilotos-ai · Music: Harbour Lights", or "Music: empty".
- **A new application is different from completing a choice.** A newly chosen card still matches the board fresh (Stage 2C). Only a choice already in progress keeps what it showed.
- **Board, page and editor identity:** checked by `settlePendingLayout` (`other-board`), by the board-switch and not-ready/read-only closes (both kept), and finally by publication's own `board-changed`, `page-changed` and `editor-changed` rejections. The pending choice never outlives the open chooser.

## E. Interface refinement

**The running picker was re-evaluated** from the Stage 2C screenshots and new captures (K-files below). No redesign was needed. Concrete changes:

- **Resizing while open.** The popover is re-measured on every `resize` while open, as well as on opening and on chooser changes. Browser test: 1440 → 900 → 1440, then the ratio changes, then 820 and 760 with the chooser open. It stays inside the window, returns to its anchor when widened, and keeps **Apply layout** visible. At a height of 420 the list scrolls and the last card can be focused and seen (mutation D5).
- **Candidate labels.** Source inspection: a curated collection's title is already stored in `folderName` (`settingsForCuratedCollection`). Bundled collections' manifest titles equal their ids (`public/sample-images/manifest.json`), so the label already shows the display title wherever one exists locally. Nothing new is fetched. Identical labels are now numbered ("(1 of 2)", "(2 of 2)") in board order. No internal id is shown (browser test asserts no `panel-` text; mutation D7).
- **One notification per refusal.**
  - A picker refusal (from the card or at Apply) is shown in the picker only; the browser test asserts no toast.
  - Publication rejections during a picker apply skip the presentation toast through `quiet`.
  - A contained failure shows the app's warning once, with the picker closed (browser test, mutation D6).
  - Other commands are unchanged.
  - **Limitation:** a planner refusal never produced a toast anyway. The quiet path for publication rejections is source-verified but was not triggered in a browser, because no ordinary picker sequence reaches a publication rejection after the planner accepts.
- **Keyboard and accessibility** (Stage 2C J, plus the new tests):
  - open with Enter;
  - focus starts on the ratio;
  - unavailable cards are focusable, with the reason in their accessible name;
  - the chooser uses radio groups named "Choose Images" or "Choose Writing", and arrow keys move within a group;
  - Apply and Cancel are reachable;
  - Escape is captured, so the canvas selection is unchanged;
  - focus returns to the trigger.

  **Screen readers are unverified.** No screen reader was available in this environment. Manual procedure:
  1. Start NVDA (Windows) or VoiceOver (macOS) on a development build.
  2. Tab to "Layouts" and press Enter. Expect: "Layouts, dialog", then "Aspect ratio, radio group, 16:9, checked".
  3. Tab to the cards. Expect each to read as "Classic layout, Images, Writing and Music, 16:9, draft", followed by the card's detail, for example ". Choose which Writing panel".
  4. Tab to an unavailable card. Expect "dimmed" or "unavailable", and the reason.
  5. With two Writing panels, press Enter on Classic. Expect "Choose panels for the layout, dialog" and "Choose Writing, grouping". Use the arrows to move between options. Check that the "Shown" or "Hidden" text is read.
  6. Change the board in another tab, then press **Apply layout**. Check that the status sentence is announced (it is `role="status"`).
  7. Press Escape twice. Expect focus to return to "Layouts, button, collapsed".
- **Visual:** one new muted line in the chooser (`.layout-chooser-included`), in the existing muted style. Nothing else changed.

Screenshots of the picker at 16:9 and 1:1, the chooser, the missing slot, the paper theme and the small window are the Stage 2C set in `docs/diagnostics/stage-2C-screens/`.

## F. Catalogue visual review (for the owner)

**Captures:** `docs/diagnostics/stage-2D-review/`. Each layout is captured in normal Canvas (`…-canvas.png`) and in screenshot mode (`…-screenshot-mode.png`), plus a contact sheet, `00-contact-sheet.jpg`.

**Conditions:**

- 1440×900, the default dark theme, development build, applied through the real picker.
- **Images:** the jaumecopilotos-ai sample collection, using picture 1 (portrait), 22 (square, 1440 × 1440) and 29 (landscape, 1439 × 803).
- **Writing:** a short passage, a six-paragraph text, or empty.
- **Music:** a saved track or playlist with square artwork, or empty. The player is a stand-in, so the normal-Canvas Music panel shows "Spotify player (stand-in)" in place of Spotify's own player.

> **The captures and the observations below for the four 1:1 layouts (02, 04, 06, 08, 10) were taken with their earlier, larger geometry.** The geometry column is current. The proportions are the same (the layouts were scaled uniformly, in 15-unit gaps), so the observations should still hold, but the square layouts' captures should be retaken before the owner decides. The normal-view check of the revised squares is in `docs/diagnostics/stage-2D-scale/final-all.jpg`.

**Observations that apply to all layouts:**

- **Normal Canvas** shows Images *contained* (letterboxed). A portrait picture in a wide slot leaves wide side bars (2, 6, 8, 10); a landscape picture in a tall slot leaves bars above and below (9). That is the ordinary Images behaviour, unchanged.
- **Screenshot mode** *covers*. Cards fill their panels and align with the arrangement in every capture. A portrait picture in a wide slot is cropped to a horizontal band (2, 10). A landscape picture in a 760-wide slot is cropped to its centre (9).
- **Music in screenshot mode** is square artwork with the title beside it, centred in the card. In wide, short slots (1, 7 and 8) much of the card is empty on both sides.
- **Empty panels:** an empty Writing sheet is shown as an empty card. An empty Music panel shows **no card** in screenshot mode, so a gap appears where the slot is (9). This is existing screenshot-mode behaviour, unchanged.

| Layout id | Geometry (Images / Writing / Music: x, y, w, h) | Intended use | Normal-view observations | Screenshot-mode observations | Proposed action | Owner status |
|---|---|---|---|---|---|---|
| `images-writing-music-classic-16-9` (01, 09) | 0,0,760,900 / 780,0,820,540 / 780,560,820,340 | Everyday three-panel board; widescreen sharing | A portrait picture suits the 760 × 900 slot. Writing is roomy for short and medium text, and Music's controls are all visible. | Balanced, with bottoms aligned. Music card: art centred with empty sides. A landscape picture is cropped hard to its centre (09). | Retain | Awaiting decision |
| `images-writing-music-classic-1-1` (02) | 0,0,900,473 / 0,488,510,412 / 525,488,375,412 | Square social post | A portrait picture is letterboxed in the wide Images slot. Writing at 510 × 412 suits short passages, not sustained writing. | Strong for landscape pictures. Music's square art suits its near-square slot. Portrait pictures become a band. | Retain (best with landscape pictures) | Awaiting decision |
| `images-writing-music-writing-led-16-9` (03) | 1040,0,720,590 / 0,0,1020,990 / 1040,610,720,380 | Sustained writing with context | Long text is comfortable. Lines of about 1,000 px are long for reading comfort (about 110 characters at this size). | Writing dominates as intended; the long text fits. Music card: playlist art with empty sides. | Retain. The owner may want narrower Writing for line length. | Awaiting decision |
| `images-writing-music-writing-led-1-1` (04) | 540,390,360,510 / 0,0,525,900 / 540,0,360,375 | Square post led by text | The tall Writing column holds the six paragraphs with about a third of the sheet spare. The Images and Music column is narrow but usable. | Coherent column layout. A square picture in the 360 × 510 slot is cropped at its sides. | Retain | Awaiting decision |
| `images-writing-balanced-16-9` (05) | 0,0,820,900 / 840,0,760,900 | Picture beside text; two equal columns | Portrait pictures suit it, and long text fits. | Clean and symmetric, the most even of the set. | Retain | Awaiting decision |
| `images-writing-balanced-1-1` (06) | 0,0,825,465 / 0,480,825,345 | Square post: picture over a caption | A short passage leaves most of the wide sheet empty. A landscape picture suits the top. | Good with landscape pictures and short text; a long text would be cut off at 345 tall. | Retain | Awaiting decision |
| `images-music-balanced-16-9` (07) | 0,0,760,900 / — / 780,270,820,360 | Picture with its soundtrack, widescreen | Music sits mid-height beside a tall picture, leaving empty canvas above and below it. | The Music card floats mid-right with large empty areas, which reads unbalanced. | **Revision suggested** (owner): for example, Music the full height of Images, or a narrower overall width | Awaiting decision |
| `images-music-balanced-1-1` (08, 10) | 0,0,750,465 / — / 0,480,750,270 | Square post: picture over its song | Wide Images slot; portrait pictures are letterboxed. Music is wide and short. | Landscape fills well. A portrait picture is cropped to a band (10). The Music card is wide with centred art and large empty sides. | **Owner decision: keep or remove** (see below) | Awaiting decision |

**`images-music-balanced-1-1`, keep or remove:**

- **For keeping:**
  - It is the only square layout without Writing, so a picture-and-song post has a square option.
  - The geometry is valid and the picture slot works well for landscape pictures.
- **For removing:**
  - The 750 × 270 Music card (1000 × 360 when captured) is mostly empty in screenshot mode.
  - Portrait pictures, which are most of the sample collections (125 of 130 images), are cropped to a band.
  - Its 16:9 sibling has a similar empty-space issue.
- **If removed:**
  - the catalogue's exactly-one-per-family/variant/ratio check, its tests and the inventory would change;
  - the picker would simply show one card fewer, because it is dynamic;
  - no stored board or archive refers to a layout id (H; Stage 2C I).
- **Not decided here.**

**Applying owner feedback:**

- Revised geometry: through the development authoring tool (Settings > Developer > Layout authoring, Stage 2B F), into `src/layoutCatalogue.ts`.
- Approval: change `status: 'approved'` per entry, and only on explicit instruction.
- No approval has been given, and none is inferred.

## G. End-to-end integration

**The whole path,** one browser test, through the picker:

1. A default board with a hidden extra Writing panel and a track.
2. Classic 16:9: applied at once, framed, and the extra Writing panel hidden.
3. Screenshot mode shows the three cards. Leaving it restores the arranged panels exactly, and Music protection holds.
4. Writing edited; Images moved; Music resized (protection released, as Policy B requires); a new song chosen (the hand-set size kept); the hidden Writing panel revealed.
5. Writing-led 16:9 applied with the revealed panel selected: placed, and Music protected again.
6. Undo walks back through the layout and the reveal; redo walks forward.
7. Saved and reloaded: geometry, visibility, every panel identity, Writing text (shown and hidden), the Images configuration and the Music track URI are all kept, with protection.
8. Nothing about the layout is in IndexedDB.

**Music protection under load,** another browser test:

- Applied through the picker with framing.
- Then: zoom × 0.4; the window resized to 900 × 640 and back; the player's blur and visibility events; an unrelated panel deleted.
- Music's rectangle is unchanged and still protected.

**Continuity, kept distinct:**

| Kind | Status |
|---|---|
| **Content** | Preserved: note ids and text, image collection configuration, Music track (verified) |
| **Configuration** | Preserved: panel config JSON equal before and after |
| **Mounting** | Hiding a panel unmounts its player, as the existing Hide always has |
| **Playback** | **Not verified, and not claimed.** The player is a stand-in, and a hidden Music panel's player is recreated when shown. |

**No active preset:**

- No layout state exists to constrain editing, as steps 4 and 5 show.
- No layout id or ratio is in storage, the archive or localStorage (this and Stage 2C I).

## H. Production verification

> **Historical evidence.** Builds A and B were made before the 1:1 layouts were redrawn at 75%, before the ratio memory and before the panel-heading token (section M). They verify the production filtering and framing path of the earlier catalogue. The revised catalogue is data only (validated by the catalogue unit tests), so the behaviour is not expected to differ, but **the production builds have not been re-run on it.**

**Builds** were served by `vite preview` and driven in Chromium. In production there is no `__presentation` hook, so the checks read the canvas through `myStates.describe()` and the DOM.

| Build | Source | Result |
|---|---|---|
| **A**, the actual catalogue | Final Stage 2D source (`npm run build`) | Build succeeded. **No Layouts control.** `window.__presentation` undefined. No authoring dialog in the bundle. No temporary modules. Draft geometry is present as catalogue data but unreachable (acceptable, per the brief). |
| **B**, the isolated fixture | Same source, with `images-writing-music-classic-16-9` and `images-writing-balanced-1-1` temporarily set to `approved` and built to `dist-b-tmp` | **Both ratios shown.** 16:9 offers only "Classic …, 16:9"; 1:1 offers only "Balanced layout, Images and Writing, 1:1". No Draft badge. The six drafts are not offered, so none can be applied. The board, panned so a panel was off screen, then the 1:1 layout applied: Images 1100 × 620 and Writing 1100 × 460 (the earlier geometry; now 825 × 465 and 825 × 345), the picker closed, **the view moved and every panel was on screen**. Toolbar Undo restored the exact panels and Redo re-applied them. Reload kept the arrangement, all on screen. |
| Restored | `src/layoutCatalogue.ts` checksum `0828354f…` before and after; 0 approved entries. `dist-b-tmp` and the check script deleted. | |

**Other production observations:**

- **A pre-existing debug handle.** `window.__spike` (the editor handle) **is present in production builds**. It comes from the Editor-mode prototype (`4cdb925`), which was on `main` before this branch, so it is not part of the layout feature. It is recorded in K.
- **Unchanged:** dependencies, the lockfile, the tldraw version, the database version, the archive format, the recovery version, the sharing flag, and the export and duplication defaults (no source changes there).

## I. Regression results

All results below are for **one source**: the final Stage 2D working tree. The checksum of the changed and new files under `src` and `browser-tests` is `4e2affd6…`, identical before and after the run. Production build A (H) was made from the same `src`: no source file changed after it, only a test file earlier and the deleted temporary capture spec.

| Check | Result |
|---|---|
| `tsc -b` | clean |
| Vitest | **87 files, 877 passed** (869 + 8 new in `layoutMatching.test.ts`). This includes catalogue validation (`layoutCatalogue.test.ts`), geometry extraction (`layoutExtraction.test.ts`), matching (`layoutMatching.test.ts`), arrangement (`arrangement.test.ts`) and view (`canvasView.test.ts`). |
| Script tests | 13 passed |
| Complete Chromium (`--project=chromium`) | **473 tests: 459 passed, 13 failed, 1 skipped** (26 min). That is 460 from before plus 13 new (`layout-acceptance.spec.ts`). It includes `layout-picker`, `layout-acceptance`, `layout-arrangement`, `layout-authoring`, `composition-protection` (with the tldraw object-identity test), `presentation-publication`, `presentation-restoration`, `presentation-integration`, `lifecycle-persistence`, `lifecycle-safety`, the sharing specs and `moment-view` (screenshot mode). |
| The 13 failures | **Exactly the known baseline:** 11 `music-discovery`, `editor-mode-zoom:178` and `toolbar-menu-columns:59`. The skip is `boards.spec.ts:373`. No new failure. |
| Intermittents in this run | `notes-editor:295` passed; camera reload `boards:116` passed. Neither is resolved by a pass. |
| Production build | Succeeded (build A, H) |
| `git diff --check` | clean |

**Changed expectations:** only scenario F's wording (J.3). Stage 2C scenario A's start (zoomed out) dates from `d408e82`.

**Mutation checks** (one at a time, then restored):

| # | Mutation | Result |
|---|---|---|
| D1 | Framing on `unchanged` | caught |
| D2 | Framing bounds include hidden panels | first **survived**; caught after a hidden far-away panel was added to the missing-slot test |
| D3 | Matched panels not kept while choosing | caught (unit and browser) |
| D4 | A changed proposal applied at once | caught |
| D5 | No re-measuring on resize | caught |
| D6 | The picker repeats a contained failure | caught |
| D7 | Identical labels not numbered | caught |
| D8 | `pendingCandidates` ignores the identified panels | **survived: equivalent.** An asked slot's candidates do not depend on how other slots are filled, so there is no behaviour to detect. |

**The intermittent `notes-editor.spec.ts:295`**, a focused comparison: run alone, `--repeat-each`, same machine.

| Revision | Runs | Failures |
|---|---|---|
| `7340fb5` (initial Stage 2C, before framing) | 10 + 20 + 20 | 0 + 2 + 1 = **3 of 50** |
| `d408e82` (framing) | 10 | **3 of 10** |
| Final Stage 2D source | 10 + 10 + 20 | 5 + 1 + 0 = **6 of 40** |

- **Pre-existing.** It fails on `7340fb5`, which has no framing code, so it is not introduced by framing or Stage 2D.
- **Rate not established.** Batches of the same source ranged from 5 of 10 to 0 of 20, so these samples cannot establish whether its rate changed.
- **Failure:** after a sample collection loads, the `/pic` menu item is still `aria-disabled` (or the menu is not found) within the timeout. It looks like test synchronisation against the Images panel's loaded state rather than application state, but that is not proven.
- It is unresolved and stays on the release list. No delay was added and the test was not weakened.

## J. Decisions made without explicit guidance

1. **What a changed choice-in-progress shows.** The brief asked for the change to be communicated, with a renewed Apply. The chooser keeps its form and adds one status sentence naming what changed, plus the "included" line. **Alternatives:** close the chooser, or re-open it fresh (both lose the person's choices). **Consequence:** one more click after a change. Owner approval is not needed (bounded, within the brief).
2. **A newly filled slot also requires a second Apply.** It is not in the brief's examples, but it is the same principle: never apply something the person did not see. Owner approval is not needed.
3. **Scenario F's expected text changed** from "A panel you chose is no longer available. Choose again." to the more specific sentence. The test is not weakened: it still asserts that nothing changes and that a new choice is required.
4. **`quiet` is opt-in and limited to the toast.** Other commands are unchanged, and important warnings are kept.
5. **Review screenshots are not committed.** They are kept with the earlier diagnostics (`docs/diagnostics/`), consistent with Stages 2B and 2C, because they are large generated files. The owner has them locally. If they should live in the repository, that is a later documentation commit.

## K. Release-readiness checklist

| Outstanding issue | Existing or new | Evidence | Recommended follow-up | Blocks layout technical acceptance? | Blocks deployment? |
|---|---|---|---|---|---|
| Owner approval of layouts (none approved) | Existing | F | Owner review of F; approve per entry | No | **Yes**, for offering layouts (otherwise the control is simply absent) |
| `images-music-balanced-1-1` keep or remove; `images-music-balanced-16-9` revision | Existing (owner) | F | Owner decision | No | No |
| Recent note-edit durability on reload or navigation | Existing | Stage 1 reports | Separate exercise, **priority** | No | Yes |
| Recent Canvas-edit durability | Existing | Stage 1 reports | Separate exercise | No | Yes |
| Logged-in Spotify playback | Existing | never verified | Manual check with a real account | No | Yes |
| Browser zoom and OS display scaling | Existing | never verified | Manual check | No | Yes |
| Deployed-preview sharing | Existing | only stubbed transport | Authorised preview deploy and test | No | Yes |
| Obsolete Music-discovery browser tests (11) | Existing | I | Replace the tests | No | Yes (test debt) |
| Editor focus-window size (`editor-mode-zoom:178`) | Existing | I | Owner decision | No | Owner call |
| Narrow-toolbar accessibility (`toolbar-menu-columns:59`) | Existing | I | Toolbar overflow work | No | Owner call |
| Intermittent Notes picture insertion (`notes-editor:295`) | Existing (recurs) | I | Focused test-synchronisation investigation | No | Yes (until explained) |
| Intermittent Images collection loading | Existing | Stage 1 reports | Same | No | Yes (until explained) |
| Intermittent camera reload (`boards:116`) | Existing | Passed in the Stage 2D full run; failed once at `5580a9f` | Same | No | Yes (until explained) |
| Hidden-panel deletion behaviour | Existing (undecided) | Stage 2B J | Product decision | No | Owner call |
| `window.__spike` editor handle present in production | **New finding, pre-existing code** (`4cdb925`, on `main`) | H | Gate behind `import.meta.env.DEV` in the Editor-mode work | No | Owner call (exposes the editor object to the console) |
| Screen-reader behaviour of the picker | Existing (unverified) | E | The manual procedure in E | No | Owner call |
| Music card empty space in wide screenshot-mode slots | New observation | F | Owner decision (design, not a defect) | No | No |

## M. Follow-up after the owner's review (uncommitted when this section was written)

Three changes came from the owner's use of the picker. They are **not covered by the full regression run in I, which predates them**; the focused runs are below. Sections C, F and H are historical for the squares.

1. **The ratio is remembered.** The picker reopens on the ratio last shown (1:1 stays 1:1), kept in memory while the page is open, across Editor mode and board switches. It is not stored, so a reload starts at 16:9. This replaces "ratio resets to 16:9 each time the picker opens" (Stage 2C). Test: scenario G (kept across opens, a second layout, Editor mode and back, and a switch back to 16:9).
2. **The four 1:1 layouts are now 75% of their earlier size** (the geometry in F is the new geometry).
   - **Reason:** on screen, text size is the text's own size times the view's zoom, and the view zooms out to fit the layout. A 1,200-tall square needed a zoom of 0.69, so extra large (24 px) Writing text looked about 16.6 px. A 900-tall square needs about 0.92, so it looks about 22 px, close to its 23 px on the default board.
   - **Measured** at 1440 × 900, framed as the picker frames:

     | Layout | Before: zoom, text | After: zoom, text |
     |---|---|---|
     | Classic 1:1 | 0.69, 16.6 px | 0.92, 22.1 px |
     | Writing-led 1:1 | 0.69, 16.6 px | 0.92, 22.1 px |
     | Images + Writing 1:1 | 0.75, 18.1 px | 0.96, 23.1 px |
     | Images + Music 1:1 | 0.83, 20 px | 0.96, 23.1 px |

   - **The cost:** the panels take the same screen area, so each holds fewer lines and fewer characters per line: about 44% less text (0.75 × 0.75; arithmetic, not measured).
   - **Geometry rules:** gaps are 15 units (75% of 20), the references are exactly square, and the smallest slot is Music at 750 × 270, above the 260 minimum.
   - **Tests:** `layoutCatalogue.test.ts` now also asserts that every square layout is at most 900 tall and frames at a zoom of at least 0.9 in a 1440 × 900 window; the Stage 2C and 2D browser tests use the new numbers. A missing-slot framing test now zooms in first, so that framing has to zoom out to the placed panels.
   - Evidence: `docs/diagnostics/stage-2D-scale/` (`compare.jpg`, `final-all.jpg`).
   - All eight layouts are still drafts.
3. **Panel headings are one size.** Headings used to follow each panel's own size (`--type-xl: clamp(21px, min(4.2cqi, 3.5cqb), 180px)`): 29.3 px in a 700 × 1200 Writing panel, 21 px in 480-wide panels. This predates layouts, but layouts put panels of different sizes side by side. A shared token now sets the heading on every panel header.
   - **Token:** `--panel-heading-size: var(--type-xl)`, declared on `:root` in `design-tokens.css`. A custom property resolves where it is declared, and the fluid rungs are redefined on `.panel`, so the heading takes the ladder's **fixed** rung: **21 px** in the standard scale, 18 px compact, 25 px spacious. The theme's type-scale choice is kept; only the panel-size dependence is removed. The rest of the ladder (`--type-xl` itself, `--type-lg` and so on) is **not changed**.
   - **Consumers identified** (every use of `--type-xl` and the heading tokens):

     | Element | Uses | Policy |
     |---|---|---|
     | Panel heading (Images, Music, Video) | `--card-title-size` | **Now the shared token** |
     | Writing panel heading | `--font-size-notes-panel-title` | **Now the shared token** (set in two places) |
     | Writing full-screen heading | `--type-md` (`is-writing-mode`) | Unchanged |
     | Headings inside a written note | `--font-size-notes-heading-1/2/3` (ladder), and `--note-text-size` × multiples in the editor | Unchanged. The editor's headings follow the user's text size (the test pins the h1 at 28.5 px = 1.5 × 19). |
     | Note title in the notes list | `--font-size-note-title` (`--type-xl`) | Unchanged |
     | Music track titles | `--font-size-track-title` (`--type-lg`) | Unchanged, still fluid |
     | Toolbar labels, body text | their own tokens | Unchanged |
     | Screenshot-mode content | the existing presentation rules (the heading is hidden there) | Unchanged |
     | Editor mode | reads the computed heading size (`--spike-header-title-size`) | Follows the new size; the Editor-mode specs pass |

   - **Consequence, to be aware of:** a track title in a very large Music panel can now be bigger than its panel heading, because the track title is still fluid. The original ladder was designed so a title and the text under it never invert. This is accepted by the owner's decision; it is the case against fixing the heading.
   - **Tests** (`panel-headings.spec.ts`, 2 tests, repeated 24 times without a failure): the headings are 21 px in all three panels at their ordinary sizes, and still 21 px after resizing Writing to 1400 × 1000, Images to 320 × 260 and Music to 900 × 700 (the Writing heading used to reach about 40 px); a Music track title still grows with its panel; a note's own heading is unchanged at 28.5 px; the compact and spacious scales give 18 px and 25 px, equal across panels. **Mutation:** pointing `--card-title-size` back at `--type-xl` fails the first test.
   - **Related specs run:** editor-mode-zoom, full-screen, moment-view, text-animations, theme, toolbar-layout and notes-toolbar, together with the new specs, gave 59 passed and 1 failed, the known baseline `editor-mode-zoom:178`.

**Checks after these changes:** `tsc -b` clean; Vitest 87 files, 878 passed (the earlier 877 plus the square-size test); `layout-picker` and `layout-acceptance` (42 browser tests), `layout-arrangement` and `layout-authoring` (23), and `panel-headings` (2) pass. **The full Chromium run, the production builds and the script tests were not repeated.** Sections C, F (the square layouts' captures) and H are therefore historical evidence for the earlier square geometry.

## L. Final determinations

1. **Stage 2D technical completion:** **complete as of commit `3e9ab7d`**, with the corrections in A and B. The three follow-up changes in M (ratio memory, 75% square layouts, shared panel heading) have only **focused** verification: the full Chromium run (I) and the production builds (H) predate them and are historical evidence for them. A final full run should be taken on the committed follow-up.
2. **Canvas layout feature acceptance (technical):** **accepted at `3e9ab7d`**, and the follow-ups in M are verified by focused runs only: matching, picker, framing, history, protection, persistence, sharing, screenshot mode, and production availability filtering and framing are verified. Screen-reader behaviour, real playback and deployed sharing are unverified (K).
3. **Catalogue visual approval:** **not given.** All eight layouts are drafts, with the owner's status "Awaiting decision" (F).
4. **Production availability:** **none.** Verified at `3e9ab7d`: with no approved entry the Layouts control is absent. With approved entries it offers exactly those (build B). Not re-verified on the revised catalogue (H).
5. **Readiness to merge:** technically mergeable as a dormant feature (production shows nothing until an approval). Merging is the owner's decision; it was not done.
6. **Readiness to deploy:** **not ready.** It awaits layout approval for activation and the application-wide release items in K. No deployment was made.
