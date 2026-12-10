# Stage 2C: layout matching and the preset picker

The Canvas toolbar now has a **Layouts** control. It opens a picker of catalogue layouts and works out which panels on the board fill each slot. When that is unambiguous it applies the layout at once, through the Stage 2A production operation. When several panels could fill a slot, it asks which one.

Every catalogue entry is still a draft. A production build therefore shows **no Layouts control** until the owner approves at least one entry. Development builds show the drafts, each labelled "Draft".

Stage 2C commit: "feat(canvas): add layout picker and deterministic panel matching" (see M). Stage 2D has not been started.

## A. Executive summary

- **Stage 2B reconciled first** (Part A of the brief). The authoritative section L of the Stage 2B report records:
  - the commits 5580a9f and c0cd789;
  - the final catalogue;
  - which verification run covers which source.

  The approved Stage 2B revisions were committed on their own as c0cd789, before any Stage 2C work.
- **Matching** (`src/layoutMatching.ts`) is pure and deterministic. For each slot, in this order:
  1. the person's explicit choice;
  2. otherwise, the one usable panel of that type in the canvas selection;
  3. otherwise, the only usable panel of that type;
  4. otherwise, ask the person;
  5. otherwise, the slot stays empty.

  Rules that apply throughout:
  - Shown and hidden panels are equal candidates.
  - "Usable" is the Stage 2A planner's own participant check (`participantProblem`, extracted from `arrangement.ts`), so matching and planning cannot disagree.
  - A choice that is no longer usable is reported, never replaced.
  - A choice made on another board is invalid.
- **Availability** (`getAvailableLayoutPresets`): approved entries always; drafts only in development (`import.meta.env.DEV`).
  - Production with no approved entry has no control at all.
  - Nothing is marked approved, and no entry count is assumed.
- **Picker** (`src/LayoutPicker.tsx`, `src/styles/layout-picker.css`):
  - a 16:9 / 1:1 toggle;
  - family groups in the specified order;
  - schematic thumbnails drawn from each layout's own slots;
  - plain-language notes on the cards ("Music slot will be empty", "Choose which Writing panel", or why a layout cannot be used);
  - the footer "Other panels are hidden, not deleted. Undo restores the previous arrangement."
- **Applying:** one undo step, with no confirmation. The picker closes on success. "Unchanged" is a quiet success. **Superseded in part by N:** if the arranged panels are not all on screen, the view now moves to show them.
- **Chooser:** shown only for the slots that need a choice. Each option shows the panel's own words and whether it is shown or hidden. **Cancel** changes nothing. **Apply layout** reads the board again and re-checks the choices first.
- **Nothing is persisted:** not the picker, the choices or the ratio. There is no "active layout".
- **Verification** (details in I): tsc clean; Vitest 87 files, 866 passed; script tests 13 passed; complete Chromium 443: 429 passed, 13 failed (exactly the known baseline), 1 skipped; build succeeded; production checks passed; 13 of 14 mutations caught (the survivor is explained in H).
- **One finding changed the design** (J.1). A slot whose only panel cannot take part, such as a rotated Writing panel, is *not* treated as empty. Treating it as empty would hide the very panel the person expects to see placed. The card now says why the layout cannot be used, in the planner's own words.

## B. Part A: Stage 2B reconciliation

| Step | Result |
|---|---|
| Branch and ancestry | `feature/canvas-layout-presets`. Ancestry: b7dbf1c (2A) → 5580a9f (2B) → c0cd789 (2B follow-up). |
| Stage 2B commits | 5580a9f, "feat(canvas): add layout catalogue and development geometry authoring"; c0cd789, "feat(canvas): revise layout drafts and make screenshot cards fill their panels". |
| Results matched to source | Section L.4 of the 2B report. The Revision 5 run's source checksum matched the follow-up's source, so that run's results (Chromium 431: 417 passed, 13 failed (the known baseline), 1 skipped) cover c0cd789. The 5580a9f run (416/14/1) included the camera-reload intermittent. |
| Follow-up committed separately | c0cd789, before any 2C file was staged. |
| Camera-reload failure | Recorded as an unresolved intermittent (`boards.spec.ts:116`): it failed once under load and passes alone. It is not fixed here; I records whether it recurred. |

## C. Repository and scope

**New files:**

- `src/layoutMatching.ts`
- `src/layoutMatching.test.ts`
- `src/LayoutPicker.tsx`
- `src/layoutPanelLabel.ts`
- `src/styles/layout-picker.css`
- `browser-tests/layout-picker.spec.ts`
- this report

**Changed files:**

- `src/arrangement.ts`: `participantRecordProblem` and `participantProblem` extracted, with no behaviour change.
- `src/layoutCatalogue.ts`: `getAvailableLayoutPresets`.
- `src/AppChrome.tsx`: a `layouts` prop, rendering the picker in Canvas mode only.
- `src/App.tsx`: the wiring.
- `src/styles.css`: imports the new stylesheet.
- `src/styles/app-chrome.css`: the picker joins the open-menu rule that hides word-graph windows.

**Not done** (per the brief): persistence of any picker state, an active-preset state, Editor-mode layouts, screenshot output sizing, a tldraw upgrade, approval of any draft, and Stage 2D.

## D. Matching (`src/layoutMatching.ts`)

```ts
matchLayout(inputs: LayoutMatchingInputs, definition: ArrangementDefinition, choices?: LayoutChoices): LayoutMatchingResult
```

**Inputs:**

- `inputs` is `readCommandInputs(editor)` plus the board id and the selected panel ids. These are read fresh each time: when a card is drawn, when a card is chosen, and again at **Apply layout**.
- `choices` is `{ boardId, panels: { slideshow?, notes?, spotify? } }`.

**Result:**

- one `SlotMatch` per slot, in the definition's order: `matched` (with a source of `choice`, `selection` or `sole-candidate`), `ambiguous` (candidates in board order), `empty` (with any `unusable` panels of that type) or `invalid-choice` (with a reason);
- the `assignment` built from the matched slots;
- `requiresChoice` (any slot ambiguous or with an invalid choice);
- `hasParticipants` (any slot not empty).

**Eligibility** is the planner's own check (`participantProblem`). It refuses panels that are:

- grouped;
- rotated;
- locked while shown, or inside a locked group;
- hidden without hiding's lock;
- missing their remembered size.

A temporary presentation the planner can resolve does not disqualify a panel: full screen, focus with its memory, or a put-away search.

**Restoration facts:** read as they are, with stale entries ignored. Malformed facts are treated as empty for matching only. The planner then refuses with `invalid-restoration-state` at apply time, and the card says so.

**Not decided by matching:** visibility, stacking, the newest panel, position or size. None of these breaks a tie; a tie goes to the person.

## E. Availability policy

`getAvailableLayoutPresets({ includeDrafts })`:

- **Development** (`includeDrafts: true`): approved entries and drafts.
- **Production** (`false`): approved entries only.

The picker returns nothing when the list is empty, so a production build with no approved entry has no Layouts control, never an empty picker. The ratio toggle lists only the ratios that have entries, and is omitted when only one ratio is available. Groups with no entry for the chosen ratio are omitted. No count of eight, or of four per ratio, is assumed anywhere (unit test "a mixed catalogue").

## F. The Layouts control and picker

**The control:**

- Placement: in the Canvas toolbar, after the canvas actions.
- Label and icon: "Layouts", with lucide `LayoutTemplate` and a chevron, like Add panel.
- Not rendered in Editor mode. Hidden in screenshot mode, where the whole toolbar is hidden.
- Disabled while the canvas is read-only or not ready.

**Safety:** applying goes through `applyArrangement` → `runPresentationCommand`, the existing authority:

- a canvas that is not safe is refused there, with its existing message;
- busy and read-only are refused by publication;
- the Layouts control adds nothing of its own to these checks.

**Popover** (`role="dialog"`, named "Layouts"):

- **Header:** the 16:9 / 1:1 toggle (`role="radiogroup"`), defaulting to 16:9 and reset to 16:9 on each open.
- **Families,** in this order, each a labelled section with a heading:
  1. Images, Writing and Music (Classic, Writing-led);
  2. Images and Writing (Balanced);
  3. Images and Music (Balanced).
- **Cards:** one per layout.
  - A schematic drawn from the definition's slots, using the reference rectangle as the `viewBox`. That gives one scale on both axes, and the same scale for every layout of a ratio, because cards share one height.
  - Slots are filled with `currentColor` at low opacity, so they follow the light and dark themes, with the Images, Writing and Music icons.
  - An empty slot is dashed and dimmed.
  - The variant name and, in development, a "Draft" badge.
  - One line of feedback when there is something to say.
- **Accessible names:** for example "Classic layout, Images, Writing and Music, 16:9, draft. Music slot will be empty".
- **Unavailable cards:** `aria-disabled` and dimmed, but still focusable so their reason can be read. They do nothing when chosen.
- **Footer:** "Other panels are hidden, not deleted. Undo restores the previous arrangement."

**Card states**, from `cardState(inputs, definition)`:

| State | When | Card text |
|---|---|---|
| ready | every slot matched or empty | "{Type} slot will be empty" if any slot is empty |
| choose | a slot has several usable panels | "Choose which {Type} panel" |
| unavailable | no panel for any slot | "No panels for this layout" |
| unavailable | a slot's only panels cannot take part (J.1) | the planner's reason, for example "A rotated panel cannot be arranged. Straighten it first." |
| unavailable | the planner refuses the matched assignment | the planner's reason, as person-facing text |

## G. Applying, the chooser and freshness

**When a card is chosen:**

1. The board is read again.
2. `cardState` is worked out afresh.
3. Then, by state:
   - unavailable: its message is shown in the picker;
   - choose: the chooser opens;
   - ready: `applyArrangement(definition, assignment)` runs.
4. On success the picker closes. "Unchanged" (choosing the layout already in place) is also success: the picker closes, and nothing changes or is added to undo.
5. On failure the message is shown in the picker, which stays open.

**The chooser:**

- **What it asks:** only the slots that need a choice, each as a radio group named "Choose {Type}".
- **Each option shows:**
  - the panel's own words: for Writing, the note's title or else its opening words, or else "Untitled writing"; for Images, the collection or folder; for Music, the track or else the playlist;
  - "Shown" or "Hidden".
- **What it does not offer:** a "Leave empty" option, or any default choice.
- **Apply layout** is enabled once every slot is chosen. It reads the board again and matches with the choices, for the board they were made on:
  - if a chosen panel is gone or can no longer take part, the chooser says "A panel you chose is no longer available. Choose again.", clears that choice, refreshes the list and changes nothing;
  - otherwise it applies, as one publication.
- **Cancel** returns to the layouts and changes nothing.
- **Escape** in the chooser does what Cancel does. In the picker it closes and returns focus to the trigger.

**Board switch:** when the open board changes, the picker and chooser close and every choice is discarded. Nothing is applied to the new board.

**Messages** (`layoutOutcomeMessage`): each Stage 2A reason maps to a short sentence, and no code is ever shown (unit test). Unknown reasons get "This layout could not be applied. Your board was left as it is."

A failure rejected by publication also raises the existing toast (`presentationRefusalMessage`) for the reasons that already have one. See J.4.

**Privacy:** labels are read from the page's own state (`layoutPanelLabel.ts`) and rendered only in the chooser. They are not logged, stored or sent anywhere.

## H. Tests

**Unit** (`src/layoutMatching.test.ts`, 17 tests):

- examples A–F from the brief;
- shown and hidden panels are equal;
- a choice beats the selection; stale, other-board and wrong-type choices are reported;
- each ineligibility;
- resolvable temporary presentations;
- agreement with the planner;
- determinism and immutability;
- availability in development, in production, with a mixed fixture and with one ratio only;
- card states, including J.1;
- message wording.

**Browser** (`browser-tests/layout-picker.spec.ts`, 12 tests, through the real toolbar control):

| Scenario | Covers |
|---|---|
| A | Normal application: geometry equals the slots, one step, camera unchanged, quiet "unchanged", undo exact. |
| B | Multiple Writing panels: the selected one is used; with none selected the chooser appears, asks about one slot, and shows labels; Cancel changes nothing (whole snapshot equal); the chosen panel is applied and the other hidden, not deleted. |
| C | Hidden participants: a hidden sole candidate is shown and placed; Shown and Hidden labels; a hidden panel can be chosen. |
| D | Missing slots: card text and a dashed slot; the slot stays empty. Zero participants: the card is disabled and choosing it changes nothing. |
| E | Unavailable arrangements: a rotated Writing panel gives the reason, no code, and no change; read-only disables the control; no control in Editor mode. |
| F | Freshness: a chosen panel is removed while the chooser is open, so Apply reports it and changes nothing; choosing again works. Switching board with the keyboard (so no outside click) closes the chooser and applies nothing. |
| G | Ratio filtering, family order, square geometry; the ratio is not remembered. |
| H | Ordinary editing after a layout; a second layout; undo walks back each step. |
| I | Reload keeps the arrangement; IndexedDB, localStorage and the export contain no layout id, ratio or choice. Sharing an arranged board is Stage 2A scenario I (same operation, same records). |
| J | Keyboard: open with Enter, focus on the ratio, Escape closes without changing the canvas selection, focus returns; chooser arrows, Escape back to the layouts, Apply by keyboard; every card's accessible name. |
| (extra) | The picker stays inside a 900 px window; no control in screenshot mode. |

**Test effectiveness:** each mutation below was applied alone, the relevant tests were run, and the file was restored.

| # | Mutation (one at a time, then restored) | Run | Result |
|---|---|---|---|
| M1 | The selection is ignored | unit | caught |
| M2 | A shown panel is preferred over a hidden one | unit | caught |
| M3 | A missing chosen panel falls back to ordinary matching (substitution) | unit + F | caught |
| M4 | Drafts are offered in production | unit | caught |
| M5 | A slot whose only panel cannot take part is treated as empty (J.1 reverted) | unit + E | caught |
| M6 | No re-check at Apply layout | F | caught |
| M7 | The board-switch close removed | F | **survived** (see below) |
| M7b | The board-switch close and the not-ready/read-only close both removed | F | caught |
| M8 | Escape not contained (no `stopPropagation`/`preventDefault`) | J | caught |
| M9 | Ratio remembered between opens | G | caught |
| M10 | Picker stays open after a successful apply | A | caught |
| M11 | Control shown in Editor mode | E | caught |
| M12 | Read-only does not disable the control | E | caught |
| M13 | No keeping inside a narrow window | narrow-window test | caught |

**M7 survived** because a board switch also makes the canvas briefly not ready, which closes the picker through the `disabled` path. Removing both paths (M7b) is caught. The board-id close is kept: it does not depend on how a switch happens to load. However, the tests do not show that it is needed on its own; that is unverified.

## I. Verification

All results below are for one source. The checksum of the changed and new files under `src` and `browser-tests` is `138dabac…`. It was the same before the Chromium run and after it, and no source was edited between the production build and the run.

| Check | Result |
|---|---|
| `tsc -b` | clean |
| Vitest | 87 files, **866 passed**: the 849 from before, plus 17 in `layoutMatching.test.ts` |
| Script tests (`node --test scripts/*.test.mjs`) | 13 passed |
| Complete Chromium (`--project=chromium`) | **443 tests: 429 passed, 13 failed, 1 skipped** (29 min). The 13 are exactly the known baseline: 11 `music-discovery`, `editor-mode-zoom:178` and `toolbar-menu-columns:59`. The skip is `boards.spec.ts:373`. Compared with Stage 2B's 431 tests: 12 new, all passing. |
| Camera-reload intermittent (`boards.spec.ts:116`) | Passed in this run. It is still recorded as unresolved: a pass is not a fix. |
| `npm run build` | succeeded (the existing chunk-size warning only) |
| `docs/screenshots` | Changed by the run, then restored with `git checkout -- docs/screenshots` |

**Production behaviour, from built bundles served by `vite preview` and driven in Chromium:**

| Build | Layouts control | Cards | Other |
|---|---|---|---|
| Today's catalogue (all drafts) | **absent** | none | `window.__presentation` is undefined. No authoring dialog in the bundle. The draft definitions are in the bundle as data (the catalogue module is shared), but nothing offers them. |
| Temporary: `images-writing-balanced-16-9` set to `approved` (built to a separate folder) | present | exactly one: "Balanced layout, Images and Writing, 16:9" | No ratio toggle (one ratio), no Draft badge. Applying it gave Images 820×900 and Writing 760×900, Music hidden, and the picker closed. |
| Restored | `src/layoutCatalogue.ts` checksum `0828354f…`, identical to before the change; 0 approved entries. The temporary folder was deleted. | | |

**Not verified:** a deployed site, real Spotify playback, touch input, screen readers, browser zoom or OS scaling, Firefox or WebKit.

## J. Decisions made without explicit guidance

1. **An unusable sole panel makes the layout unavailable, not empty.** Found by scenario E. With the slot treated as empty, a rotated Writing panel would have been hidden by "Classic", which is not what anyone choosing a three-panel layout expects. The card now names the planner's reason. Layouts that do not use that type are unaffected.
2. **Ratio resets to 16:9 on each open.** The brief says the ratio is transient and not board state. Resetting on open is the simplest reading of "default 16:9"; remembering it within a session was the alternative.
3. **Read-only disables the control** rather than hiding it, so the toolbar does not shift. Busy and unsafe states are left to the existing authority at apply time, so the picker has no second, possibly diverging, copy of those checks.
4. **Messages can show twice** for publication rejections that already have a toast (for example a locked panel): once in the picker and once as the toast. Planner refusals, the common case, show only in the picker. This was left as it is to avoid changing `runPresentationCommand` for every command.
5. **Unavailable cards stay focusable** (`aria-disabled`, not `disabled`), so a keyboard or screen-reader user can hear why.
6. **Stacking:** Stage 2A decision M.3 (revealed panels are not brought to front) stands. Catalogue slots never overlap, so stacking has no visible effect on an arranged layout.
7. **Kept inside the window.** On a narrow window the popover is shifted left so its right edge stays 12 px inside. It is measured once per open and per chooser change. This was found from the small-viewport screenshot.

## K. Screenshots

Captured in Chromium at 1440×900 unless stated, with a development build, sample images, a stand-in Music player and a note. They are stored in `docs/diagnostics/stage-2C-screens/`, which is not committed.

| File | Shows |
|---|---|
| `01-toolbar.png` | The toolbar with the Layouts control after the canvas actions |
| `02-picker-16x9.png` | The picker at 16:9, three family groups, Draft badges, footer (dark default theme) |
| `03-picker-1x1.png` | The 1:1 schematics |
| `04-missing-music.png` | No Music panel: dashed Music slots and "Music slot will be empty" |
| `05-chooser.png` | Two Writing panels: the chooser with the note titles and Shown or Hidden |
| `06-arranged.png` | The Classic 16:9 result |
| `07-paper-theme.png` | The picker in the light paper theme |
| `08-small-viewport.png` | 900×640: the picker kept inside the window (the fix in J.7) |

**Visual findings while capturing:**

- At 900 px the picker first ran off the right edge. It is now shifted inside the window. That is fixed, and covered by the narrow-window test and M13.
- The first "missing Music" capture was wrong because of my script: it hid Music before removing it, and the picker correctly treated hidden Music as a candidate.

## L. Remaining limitations and owner decisions

- **Draft approval:** none of the eight layouts is approved, so production users see no Layouts control. Approval means changing `status` to `'approved'` per entry in `src/layoutCatalogue.ts`, by owner instruction only.
- **Open owner decision:** keep or drop the square Images + Music layout (Stage 2B).
- **Labels for curated or bundled image collections** use the collection's slug or id when the panel has no folder name. These are readable, but not the collection's display title.
- **Unverified:** screen-reader announcements (only accessible names and roles were checked), touch input, and browser zoom.
- **Release conditions** from Stage 2B K are unchanged: recent-edit durability, logged-in playback, browser zoom and OS scaling, the deployed-preview share test, the Music-discovery tests, the Editor decisions, and the intermittent tests. Nothing here was checked against a deployed site or with real playback.

## M. Commit

**Commit:** "feat(canvas): add layout picker and deterministic panel matching", on `feature/canvas-layout-presets`, with parent c0cd789. It is not pushed or merged.

**Staged explicitly,** file by file:

- the six changed files in C;
- the six new source and test files;
- this report.

**Not committed:**

- the Stage 1 assessments;
- `docs/diagnostics/` (including the screenshots in K);
- the mutation script, the screenshot spec and the production-check script. These were temporary, and are deleted or kept in the session scratchpad.

**The original worktree** (`C:\local-dev\music-images-canvas`) was checked read-only and left untouched. Its unrelated entries are still ` m .worktrees/feature-user-auth` and ` M src/styles/images.css`.

## Final determinations

1. **Stage 2B reconciliation:** complete (B).
2. **Matching and picker implementation:** complete and verified by tests in development builds (H, I).
3. **Production behaviour:** verified from production builds of 7340fb5. With today's catalogue there is no Layouts control, so no draft can be chosen. The draft geometry *is* in the bundle as catalogue data (I); the requirement is that drafts are unavailable, not absent from the compiled code. With a temporary approved entry, since restored, the control appears with only that entry (I). *(Corrected in O.)*
4. **Visual approval of the layouts:** **not given.** All eight remain drafts.
5. **Readiness to offer layouts to production users:** blocked only on the owner approving at least one draft, and on the Stage 2B release conditions.

---

## N. Follow-up: bringing the result into view (owner decision)

This section supersedes "no camera move, no fit" above for the picker.

**Report.** On a newly opened default board, at 100% browser zoom, every square layout ended up partly off screen.

**Cause, measured in Chromium:**

- On opening, the board's view is fitted to the default panels, which are 1,460 × 720 units. In a 1024×768 pane that gives zoom 0.68 and about 1,130 units of visible height, part of it under the toolbar.
- The square Classic layout is 1,200 units tall and is centred where the panels were. The camera was deliberately left alone, as the brief required. The result ran from y −540 to 660, while the visible area below the toolbar ended at about 587.
- The geometry is as designed. The view simply did not follow it.

**Owner decision:** "Frame only if needed."

**Change:**

- `App.tsx` adds `applyLayout`, which the picker now calls. It runs `applyArrangement`. Then, only if the shown panels are not all inside the usable viewport (below the toolbar, inside the 16 px margins), it moves the view to show them.
- The view is panned and zoomed out only as far as needed, never in (`fitEditorToBounds(..., { noZoomIn: true })`). The view change is not part of the undo step, as after Reset panel layout: undo puts the panels back and leaves the view.
- `applyArrangement` itself (the Stage 2A operation, and the development hook) still never touches the camera. Stage 2A's camera assertions are unchanged.
- `canvasView.ts` adds `isWithinUsableViewport` (pure, unit-tested) and the `noZoomIn` option.

**The case against, as given before the decision:**

- it reverses the brief;
- undo does not restore the view;
- it can override a deliberate zoom;
- whether the view moves depends on what fits.

**Tests:**

- **Unit** (`canvasView.test.ts`, 3 new tests): the measured case; every edge, including under the toolbar; the following fit brings the panels wholly on screen.
- **Browser** (`layout-picker.spec.ts`, 17 new tests):
  - Every one of the eight layouts, applied through the picker from a newly opened default board at 1440×900 and at 1024×768. Each panel's on-screen rectangle (`getBoundingClientRect`, not the new helper) must be inside the window and below the toolbar. The zoom must not increase. Undo must restore the panels and keep the view. These are 16 tests.
  - Zoomed far out with the panels pushed past the right edge: the layout is panned into view at the same zoom.
  - Scenario A now starts zoomed out, so its result fits, and asserts that the view does not move.
- **Mutation checks:**

  | # | Mutation | Result |
  |---|---|---|
  | M14 | No framing | caught |
  | M15 | Always frame | caught by A |
  | M16 | Framing may zoom in | first **survived**: every default-board case zooms out anyway. It was caught once the pan-only test was added. |

**Visual check:**

- `docs/diagnostics/stage-2C-screens/09-default-before.png` and `10-square-classic-framed.png` show the default board, then the square Classic layout wholly in view, at 1440×900 in headless Chromium.
- In the desktop app's browser pane, the same case measured all three panels inside 1440×900 and below the 38 px toolbar. That pane's own screenshot showed a cropped view, so the measurement, not that screenshot, is the evidence.

**Verification:**

All results are for one source. The checksum of the changed and new files under `src` and `browser-tests` is `7956b9e4…`, the same before and after the run.

| Check | Result |
|---|---|
| `tsc -b` | clean |
| Vitest | 87 files, **869 passed** (866 plus 3) |
| Script tests | 13 passed |
| Complete Chromium | **460 tests: 445 passed, 14 failed, 1 skipped** (26 min) |
| Production build | not re-run. Only the picker's apply path and `canvasView.ts` changed, and production gating is untouched. Section I's production checks cover 7340fb5. |

**The 14 failures:**

- 13 are exactly the known baseline.
- The 14th, `notes-editor.spec.ts:295` ("places the picture the Images panel is showing"), is **new and intermittent**: run alone 5 times, it passed 4 and failed 1.
  - It times out waiting for the `/pic` insert menu (element not found). It does not use the picker. The new code runs only when a layout is applied from the picker, and `fitEditorToBounds` behaves as before when the new option is not passed.
  - It passed in section I's full run, on 7340fb5. **It was not re-run on 7340fb5, so "not caused by this change" is reasoning, not proof.**
  - It is recorded as an unresolved intermittent, alongside camera-reload (`boards.spec.ts:116`), which passed in this run.

---

## O. Final authoritative checkpoint (written at the start of Stage 2D)

This section supersedes the status lines above where they differ.

| Checkpoint | Commit | Source covered by | Results |
|---|---|---|---|
| Initial Stage 2C | `7340fb5` | Section I. Checksum `138dabac…` (changed and new files under `src` and `browser-tests`), the same before and after the run. | tsc clean; Vitest 87 files, 866 passed; script tests 13; Chromium 443: 429 passed, 13 failed (baseline), 1 skipped; production build succeeded; production availability verified (no control; temporary approved entry offered alone). |
| Conditional framing | `d408e82` | Section N. Checksum `7956b9e4…`, taken on the uncommitted change, which was then committed unchanged as `d408e82` (the commit adds this report's section N, and no source). | tsc clean; Vitest 87 files, 869 passed; script tests 13; Chromium 460: 445 passed, 14 failed (13 baseline plus the intermittent `notes-editor.spec.ts:295`), 1 skipped. **The production build was not re-run on this source.** Production checks for the framing path are carried out in Stage 2D. |

**Correction.** Final determination 3 previously said there was "no draft in the bundle". That contradicted section I, which correctly found the draft definitions in the production bundle as catalogue data, unreachable from the interface. The determination has been corrected. The approved requirement is that drafts are unavailable in production, which section I verified. Removing their coordinates from compiled JavaScript is not required.

**Supersession.** For the picker, section N replaces the earlier "no camera move, no fit" behaviour. The core `applyArrangement` operation remains camera-independent.
