# R1: Application release readiness and targeted corrections

## A. Executive summary

**Verified**
- **Persistence rejection.** The inferred risk was real and is now fixed. A Canvas save permanently rejected because the board was saved by a newer version could later read **Saved** after an unrelated rename succeeded.
- **Production debug exposure.** `window.__spike` exposed the live editor on production pages and is now development-only. `window.myStates`, the documented agent surface, is unchanged.
- **WebKit keyboard focus.** Reproduced and fixed. It is long-standing, present on `origin/main` (`7f32491`), `6d2e2d6` and `4f5eeb9`. In WebKit a panel resize could move keyboard focus into the Writing note, so Ctrl+Z undid writing and Delete deleted text. One reproduction erased the note.
- **The 13 known Chromium failures** are all explained and resolved:
  - **11 Music tests** tested the in-app Spotify sign-in that `451e984` removed deliberately. Each has an individual disposition, and current coverage replaces them.
  - **Editor focus window:** the test predates two deliberate later commits. It now follows them and checks that the Canvas geometry is untouched.
  - **Narrow toolbar:** a genuine defect, fixed. Below about 760 px toolbar groups overlapped and controls became unreachable.
- **Intermittent tests:** none reproduced in Chromium (8 of 8 each). The camera test fails about half the time in WebKit, equally with and without R1. The seven Firefox/WebKit failures in the final run all also fail without R1 (section N).
- **Upgrade, rollback and gating:** upgrade from main and rollback to main were exercised on a shared profile, with no content lost either way. Layout gating was verified with the real catalogue and with a temporary mixed-approval build.
- **Infrastructure:** Cloudflare was inspected read-only. Vercel was not accessible.

**Corrected:** six commits (section B).

**Remaining owner decisions**
- Which layouts to approve.
- Confirmation of the Editor focus-window size.
- The supported viewport policy.
- Whether Safari is in scope.
- Whether to authorize Vercel read access.

**Preview prerequisites**
- The Preview upload Worker and the test bucket's CORS allow only an old experiment-branch URL. A Preview of this branch cannot share until its origin is configured.
- Vercel's Preview environment variables could not be verified.

**Readiness**
- **Preview:** ready once those configuration prerequisites are met.
- **Production:** depends on R2.

## B. Repository and baseline

| Item | Value |
|---|---|
| Branch / worktree | `feature/canvas-layout-presets`, `C:\local-dev\my-states-canvas-layout-presets` |
| Starting commit | `4f5eeb9dd162cf47aeb0ab40ecac286f820386d0` (P3B) |
| All 20 listed checkpoints | In the ancestry (verified) |
| `origin/main` | `7f32491` ("adjust name board in dropdown"). The branch is 20 commits ahead and 0 behind: main has no changes since the branch was cut |
| Deployed production commit | **Not verified.** Vercel read access is unavailable (section L). Repository main is not assumed to be what is live |
| Original worktree `C:\local-dev\music-images-canvas` | Unchanged: `m .worktrees/feature-user-auth`, `M src/styles/images.css` |
| Dependencies (installed, unchanged) | tldraw 3.15.6, Milkdown 7.22.1, React 18.3.1, Vite 5.4.21, Vitest 4.1.10, TypeScript 5.9.3, idb 8.0.3, Playwright 1.63.0 |
| Formats (unchanged) | IndexedDB v3; board schema 2; archive format 3 (reads 2); Canvas presentation recovery v1; Writing recovery v2 (reads v1); composition-preserving sharing enabled |

**R1 commits**

| Commit | Content |
|---|---|
| `73abe31` | fix(persistence): keep a refused board write visible until it is superseded |
| `c6b608b` | fix(release): keep the editor debug handle out of production builds |
| `32ba39f` | fix(canvas): keep the keyboard on the canvas after a drag in WebKit |
| `539fc91` | test(music): replace obsolete sign-in tests with the current Embed flow |
| `886c09c` | test(editor): follow Music's current focus-view size and resizable windows |
| `f7b629d` | fix(toolbar): wrap the toolbar onto a second row in narrow windows |
| `55a20a4` | fix(toolbar): let a long board name give way before the toolbar wraps |
| final | docs: this report, and the P3B report qualifications (section O) |

**Production files changed:**
- `src/boardState.ts`
- `src/AppState.tsx`
- `src/spike/SpikeEditorLayer.tsx`
- `src/spike/spikeFlag.ts` (comment)
- `src/App.tsx`
- `src/styles/app-chrome.css`

## C. Persistence rejection

**The trace on `4f5eeb9`:**
1. `saveBoardDocument` throws `BoardWriteRejected` (board missing, or newer schema).
2. The queue job catches it, sets the error, calls `boardWrites.markFailed()` and `onRejected`, and returns normally. The job is therefore removed from the queue, not kept pending.
3. In `App.tsx`, `onRejected` settles the capture sequence, so the Canvas source reports `saved`.
4. The failure lived only in the queue's own status source. `SaveQueue.start()` calls `markBusy(true)` whenever work is queued, which overwrites `failed` with `saving`, then `saved` when it drains.

**Controlled sequences** (permanent tests, real IndexedDB; "newer" means the stored record's `schemaVersion` raised from the test):

| Sequence | Result on `4f5eeb9` | Result now |
|---|---|---|
| **A.** Newer-version rejection, then a rename in the same tab. `renameBoard` does not check the schema, so it succeeds | **Defect:** the label became **Saved**, and the rejected move was never stored | Not saved persists. Stored geometry unchanged. The rename is stored |
| **B.** Rejection, then an empty queue, then Retry save (explicit flush) | Not saved, message kept | Same |
| **C.** Transient document failure plus a rename queued behind it | Never Saved until both commit (the failing job blocks the drain) | Same |
| **D.** Writing recovery Try again while Canvas work is rejected | Not reloaded (status ≠ saved) | Same |
| **E.** Export, Duplicate and Share after a newer-version rejection | Refused by the archive layer, which rejects a newer board itself | Refused, now also explicitly by `assertNoRefusedChanges` |
| **E.** Board deleted in another tab, the stale tab moves a panel | Not saved, and it **stayed** Not saved after switching to a healthy board (wrong in the safe direction) | Not saved on the deleted board; the healthy board then reads Saved |

**Correction (`73abe31`).**
- `boardState.ts` keeps `rejections: Map<boardId, message>` in a **status source of its own**.
- It is cleared only when a later document write for that board commits, or when a board is loaded in its place, being then read afresh.
- Queue activity cannot clear it: not a rename, a theme change or an empty flush.
- `assertNoRefusedChanges()` is called by Duplicate, Export and Share preparation after their flush.

Retry, last-writer-wins, the queue, the coherent capture and containment are unchanged.

**Permanent tests:**
- `canvas-durability.spec.ts`: R1 A, B, C and the two E tests;
- `writing-durability.spec.ts`: R1 D.

Run against the `4f5eeb9` `boardState.ts`, A and the deleted-board E test fail; with the fix, all pass.

**Compatibility hold (§11).** The hold notice says: "the canvas is not changed or saved here". The canvas cannot be changed while held. Saved therefore describes the stored board accurately, and no wording change was needed.

## D. Production hygiene

| Interface | Intended audience | Production requirement | Exposure on `4f5eeb9` | Action |
|---|---|---|---|---|
| `window.__spike` (live tldraw editor; Editor-mode `set`/`get`) | Developer console, browser tests | None | **Every build**, including main | **Development-only now** (`c6b608b`), removed on unmount |
| `window.__presentation` (publish, restoration, commands, fault paths) | Browser tests | None | Development only (`import.meta.env.DEV`) | Unchanged |
| `__myStatesShareAsComposed` | Browser tests | None | Read only in DEV; composed sharing is approved anyway | Unchanged |
| Layout authoring dialog | Developer | None | Lazy import only in DEV; not in the bundle | Unchanged |
| Draft layouts | Developer | None | `includeDrafts: import.meta.env.DEV` | Unchanged |
| Settings → Developer (panel report) | Developer | Opt-in | DEV or `VITE_ENABLE_PANEL_REPORT` | Unchanged; owner should keep the variable unset in Production |
| `window.myStates` (`describe`, `dispatch`) | **Agents and scripts: the documented agent surface** (README, `canvasApi.ts`); also on main | Intended product interface | All builds | **Retained.** For owner review: it can do exactly what the UI can, nothing more |
| `__tldraw__hardReset`, `__POSTHOG*`, `__PosthogExtensions__` | Libraries | Library behaviour | All builds | Not app-owned; listed by name in the hygiene test |
| Test hooks (`__boardFault`, `__noteFault`, `__boardHold`, …) | Browser tests | None | Set only by test init scripts; no product code reads them | None |

**Verification.** `browser-tests/production-hygiene.spec.ts` checks the runtime, not strings. It detects the build: a dev server serves `/@vite/client`.
- **Dev server:** `__spike` and `__presentation` are present, so tests keep their access.
- **Production (`vite preview`):** both are absent, and no other app-owned double-underscore global exists. There is no Layouts control, no Developer section and no layout authoring. Canvas and Editor modes start and switch without the handle.
- Result: 2 passed and 1 skipped (production-only) on dev; 3 passed on the production build.
- The bundle contains no `__spike` string.

## E. Keyboard and focus

**Reproduction.** Genuine input, focus and selection event logs (`docs/diagnostics/r1/focus-probe.spec.ts.txt`):
- Writing → Images title click, Writing → Music title click, then a drag and Ctrl+Z: focus goes to the canvas in all three browsers, and Undo is the canvas's.
- **Music title click, then a resize by the left handle:** in WebKit, focus moved into the Writing note **during** the drag, with no script on the stack. It happened in 3 of 4 runs on `4f5eeb9`. It never happened in Chromium or Firefox.

| Build (production, WebKit, 4 runs each) | Focus in the note after the resize |
|---|---|
| `origin/main` `7f32491` | 4 of 4 |
| `6d2e2d6` | 4 of 4 |
| `4f5eeb9` | 3 of 4 |
| After the fix | 0 of 6 |

The comparisons used a disposable detached worktree and production builds.

**Cause.** The `pointerdown` that begins a tldraw drag is not default-prevented. WebKit therefore starts a native text selection (`selectstart`, with targets `tl-background`, `spotify-empty`, the note). When that selection reaches the contenteditable, WebKit focuses it. It is WebKit's own behaviour, unrelated to persistence.

**Consequence:** Ctrl+Z undid writing (one test run erased the note to `""`), and Delete or Backspace edited text instead of removing the selected panel.

**Correction (`32ba39f`).** While tldraw is in a pointer or gesture state, and the gesture did not start in a text field, `selectstart` is cancelled. The states are pointing a shape, the canvas, a selection, a handle or a resize or rotate handle, and translating, resizing, rotating or brushing. Nothing is focused, moved or delayed. Selecting text in a note, field or search box is unaffected (permanent test).

**Permanent tests** (`writing-keyboard-focus.spec.ts`, genuine input, asserting effects):
- resize then Undo, Redo and Delete;
- Writing then a title drag then Undo;
- Writing then the empty canvas, then Backspace and Undo;
- canvas then the note, then Undo;
- Writing then the Music search, then typing and Backspace;
- drag-selecting writing.

Existing P2F safeguards still pass: Ctrl+A with Delete or Backspace, double-click on a title, Editor mode, save completion while another control owns focus. Without the fix, the resize test fails in WebKit 2 of 3 runs; with it, 9 of 9 pass. The P3B explicit-focus workaround in `canvas-durability.spec.ts` (E) is removed.

**Test race fixed.** A P2F test ("a note with writing … Delete") read the note's id before typing created the note (1 failure in 4 runs in WebKit). It now reads the id after typing.

## F. Music functionality and tests

**Current contract** (source: `SpotifyPanel.tsx`, `musicPanelView.ts`, `SpotifyEmbedStrip.tsx`, `spotifyEmbed.ts`):
- **Access:** guests only. There is no sign-in inside the app; `451e984` on main removed the PKCE flow and the Web Playback SDK.
- **Search:** playlists or songs, chosen in the panel menu, through the app's anonymous `/api/spotify/search` with an app token. There is a curated session-suggestion pool with a shuffle option.
- **Choosing a result** saves `{ playlist }` or `{ track }` in the panel config. That config is persisted with the board and shared with it.
- **Playback:** the chosen item is handed to **Spotify's own Embed** through its iframe API, one controller per panel, using `loadEntity` for later choices.
- **Login:** happens on `accounts.spotify.com` in a new tab, through a "Log in to Spotify…" link (body or footer). A previews card ("30-second previews") is shown once, with "Don't show this again". After the visitor returns from that tab, the panel says "Welcome back. Press play…".
- **Player load failure:** "Spotify's player could not load here. Try again, or listen on Spotify.", with **Try again** and **Open in Spotify**.
- **Panel controls:** Reset panel (undoable), Hide search / Find music, focus view, a fitted size and composition protection (Stage 1).
- **Validation:** the config validator accepts string or null fields only.
- **What depends on Spotify:** the embed, whole-song playback (the visitor's Spotify login in their browser) and preview limits.

**The eleven failures:**

| Existing test (`4f5eeb9`) | Original purpose | Current requirement | Class | Action |
|---|---|---|---|---|
| `:88` opens on search and an offer to connect | First view | Search plus suggestions, no in-app sign-in | 2 (obsolete UI) | **Updated**: asserts search, 6 suggestions, only `/api/spotify/` requests, no Connect button |
| `:153` chooses a playlist without leaving | Choice ≠ login; Connect glow | Choice saved, page stays, Embed given that music | 2 (+1 for the glow) | **Updated**: config, same URL, stand-in player shows, loaded entity `spotify:playlist:r1`, login link `accounts.spotify.com` in `_blank` |
| `:207` search field has the whole row | Layout | Same; the buttons beneath appear once music is chosen | 2 / 3 | **Updated**: chooses music first |
| `:229` focus ring clear of the buttons | Layout | Same | 2 / 3 | **Updated**: chooses music first |
| `:260` saved playlist shown; glow on new choice only | Saved music | Saved music plays; a new choice replaces it in one player | 2 (+1 for the glow) | **Updated**: footer meta, loaded entities, a single iframe |
| `:290` reduced-motion steady ring | Connect button halo | Removed with Connect (`451e984`) | 1 | **Removed** |
| `:307` small panel and focus view | Layout | Focus view: "No music chosen yet."; with music, player, footer "Playlist: …", login link | 2 | **Updated** |
| `:396` return brings search back | Sign-in return context | Removed (no sign-in, no return context) | 1 | **Removed**; replaced by "Welcome back" |
| `:414` return not into another board | Same | Removed | 1 | **Removed** |
| `:494` failed sign-in gives the search back | `/callback` error recovery | Removed (no `/callback` flow) | 1 | **Removed** |
| `:511` code cannot be exchanged | Same | Removed | 1 | **Removed** |

The block also contained a passing test, `:524` ("leaves the context alone"). It passed only vacuously, since the context no longer exists, and is removed with its block.

None of the eleven was a defect in current functionality, or caused by external services.

**Replacement coverage** (new tests, a recording stand-in for Spotify's iframe API):
1. the login link and the once-only previews card, persisted across a reload;
2. "Welcome back" after leaving through the login link. The tab is hidden and shown by script, because Playwright keeps its pages visible;
3. a player that cannot load: the message, Try again, and Open in Spotify linking to the resource URL;
4. Reset panel then Undo; Hide search then Find music;
5. music kept across a reload and across a board switch and back;
6. a malformed resource refused, with the config unchanged.

Already covered elsewhere and not duplicated: automatic Music geometry, composition protection, layout application, sharing as composed (`automatic-geometry`, `composition-protection`, `layout-*`).

**Stand-in versus real.** Every test above uses a stand-in, so it establishes what the app hands the player, not what Spotify plays.

**Limited real check** (`docs/diagnostics/r1/real-embed.spec.ts.txt`; a public editorial playlist, no account):
- Spotify's iframe loaded with `src=https://open.spotify.com/embed/playlist/37i9dQZF1DXcBWIGoYBM5M`, at about 415 × 152 px.
- The **same iframe element** survived a focus-view toggle and a resize, so it was not replaced.
- Its play control could **not** be detected inside the cross-origin frame in headless Chromium.

**Actual playback is not verified.** See section M.

## G. Editor-mode behaviour

**The failing assertion.** `editor-mode-zoom:178` expected a Music focus window of 366 × 251 (380 × 260 × zoom) and no resize edges. It got 501 × 203 (520 × 210 × zoom) and 8 edges.

**History** (explains it fully):
- The test was written in `eb1ec82` (2026-11-18), when Music's single `focusViewSize` was 380 × 260.
- `2fe724d` (2026-11-20) made it **520 × 210** "to fit Spotify's player". Canvas and Editor both read that one definition.
- `57390e3` (2026-11-21, on main) gave focus-view windows resize edges again, and keeps a size set there apart from the saved size.

**Semantics now:**
- The Editor focus window uses the same focus size as the Canvas, scaled by the page zoom.
- It is resizable, and a resize there is kept as a separate focus-only size.
- Leaving focus view restores the window's saved size.

**Correction** (`886c09c`, test only). The test now expects those values, and asserts that the Music panel's Canvas position and size are unchanged after Editor focus view is entered and left.

**Owner confirmation (not blocking).** The earlier reports asked whether Editor should keep a compact Editor-only focus size. The code follows the later deliberate change, and nothing was changed toward the alternative. The options:

| Option | User experience | Implementation |
|---|---|---|
| (a) Keep one focus size (current; recommended) | Consistent; fits Spotify's compact player | None |
| (b) A compact Editor-only size | Smaller window in Editor mode | A per-mode focus size |
| (c) No focus command in Editor | One fewer command | Remove the menu item |

Editor presentation remains separate from Canvas geometry.

## H. Toolbar and viewport support

**Defect.** The toolbar was one row at every width, with groups allowed to shrink below their content (`min-width: 0`).

| Width (dev build, which also shows the draft Layouts control) | Result |
|---|---|
| 760 px | "Board and panel options" and Pan covered by the next group |
| 700 px | Share, the board theme and Settings also off the right edge |
| 360 px | Nearly every control unreachable |

`toolbar-menu-columns:59` could not even click the board menu at 700 px.

**Correction (`f7b629d`).** Below 900 px the groups keep their content width and the toolbar wraps:

| Width | Toolbar height |
|---|---|
| 760 px (production build) | one row |
| 760 px (development, with the draft Layouts control) | 68 px (two rows); one row from 860 px |
| 700 px | 68 px |
| 360 px | 132 px |

Above 900 px nothing changes. **Follow-up (`55a20a4`).** The complete Chromium run found that `f7b629d` wrapped the toolbar at 800 px when a board has a long name (`toolbar-layout:4`: 100 px > 46 px). The board picker below 900 px now starts at 48 px and grows up to its content, so a long name is shortened before the toolbar wraps. The long-name check moved from 800 to 880 px: at 800 px the development build's draft Layouts control now legitimately needs a second row, while a production build stays on one row down to 760 px. The toolbar height was already measured into `--app-chrome-height` and the canvas framing, so the canvas starts below it.

**Tested** (permanent tests): 1440 × 900, 1280 × 720, 1024 × 768, 900 × 700, 760 × 600, 700 × 550 and 360 × 520. At every size, every control is inside the window, is the element under its own centre, and the panels start below the toolbar. The narrow board-menu test (`:59`) now passes, along with keyboard navigation in the menu. Browser zoom of 200% at 1440 px equals a 720 px CSS width, which this range covers.

**Framing.** The layout picker and acceptance suites (54 tests with the toolbar suite) pass. The camera policy is unchanged.

**Proposed support policy (owner decision).**
- Supported: desktop windows of 760 px CSS width and above, including browser zoom up to 200% at 1440 px.
- Reachable but not optimised: 360–759 px. The toolbar takes 2 to 4 rows and panels are small.
- Not committed: a mobile editing experience.

## I. Intermittent failures

| Test | History | Now: 8 repetitions on `f7b629d` (Chromium, 2 workers, ~2 GB free) | Classification |
|---|---|---|---|
| `notes-editor:295` picture from Images | 1 in 5 at Stage 1 ("Insert menu did not open"); baseline 4 of 4 failures at P2 time | 8 of 8 passed | No longer reproduced; cause unestablished |
| `images-collection-browser:58` | One 45 s timeout in a loaded run | 8 of 8 | No longer reproduced; cause unestablished |
| `boards:116` camera after reload | Once under load (`5580a9f`) | 8 of 8 | No longer reproduced in Chromium; in WebKit it fails 6 of 12 on both R1 and pre-R1 source (section N); cause unestablished |
| `moment-view:307` | Baseline intermittent at P2 | 8 of 8 | No longer reproduced; cause unestablished |
| `toolbar-menu-columns:119` | Baseline 4 of 4 failures at P2 | 8 of 8 | No longer reproduced; cause unestablished |

The final full run adds one more sample (section N). None of these involves Writing loss, persistence corruption or destructive editing:
- picture insertion is availability of an editor menu;
- the camera is a view preference;
- the collection failure was a slow load.

None is a release blocker. Confidence is moderate: absence over 8 runs does not prove they are fixed.

## J. Layout catalogue

**Definitions** (`src/layoutCatalogue.ts`, unchanged; all `status: 'draft'`; reference units):

| # | id | Reference | Slots (x, y, w, h) |
|---|---|---|---|
| 1 | `images-writing-music-classic-16-9` | 1600 × 900 | Images 0,0,760,900 · Writing 780,0,820,540 · Music 780,560,820,340 |
| 2 | `images-writing-music-classic-1-1` | 900 × 900 | Images 0,0,900,473 · Writing 0,488,510,412 · Music 525,488,375,412 |
| 3 | `images-writing-music-writing-led-16-9` | 1760 × 990 | Writing 0,0,1020,990 · Images 1040,0,720,590 · Music 1040,610,720,380 |
| 4 | `images-writing-music-writing-led-1-1` | 900 × 900 | Writing 0,0,525,900 · Music 540,0,360,375 · Images 540,390,360,510 |
| 5 | `images-writing-balanced-16-9` | 1600 × 900 | Images 0,0,820,900 · Writing 840,0,760,900 |
| 6 | `images-writing-balanced-1-1` | 825 × 825 | Images 0,0,825,465 · Writing 0,480,825,345 |
| 7 | `images-music-balanced-16-9` | 1600 × 900 | Images 0,0,760,900 · Music 780,270,820,360 |
| 8 | `images-music-balanced-1-1` | 750 × 750 | Images 0,0,750,465 · Music 0,480,750,270 |

**Captures** (`docs/diagnostics/r1-layout-review/`; 40 images plus 2 contact sheets):
- For each layout: 1440 × 900 with landscape pictures and long writing, its screenshot mode, and portrait pictures with short writing; 1280 × 720 and 1024 × 768 with landscape and long.
- **Real Spotify Embed** with a public editorial playlist. In screenshot mode the Music card shows a plain cover, because the test playlist has no image.
- Landscape pictures are synthetic and generated; portrait pictures are the bundled `rbnks` collection.
- Start with `00-contact-sheet-1440x900.jpg` and `00-contact-sheet-screenshot-mode.jpg`.

**Findings and recommendations** (visual judgement; the owner decides):

| # | Layout | Findings | Recommendation |
|---|---|---|---|
| 1 | Classic 16:9 | Balanced. Writing lines are moderate. Music is compact under Writing and the player fits. Landscape pictures letterbox in the tall Images slot | **Approve** |
| 2 | Classic 1:1 | Square block framed centrally. Writing and Music side by side; the Music card is narrow but the player fits | **Approve** |
| 3 | Writing-led 16:9 | Writing is about 1020 units wide: long lines, and a large empty area below the text. The earlier concern still applies | **Revise** (narrower Writing, or a taller Images/Music column) |
| 4 | Writing-led 1:1 | Comfortable Writing column; Music and Images stacked on the right | **Approve** |
| 5 | Images + Writing 16:9 | Even split; reads well | **Approve** |
| 6 | Images + Writing 1:1 | Writing is shallow (345), so long writing scrolls sooner; lines are fairly long | **Approve**, with a note that it favours short writing |
| 7 | Images + Music 16:9 | Music (820 × 360) sits at mid-height beside a full-height Images panel, with large empty space above and below. The earlier concern still applies | **Revise** (align to the top, or make Music taller) |
| 8 | Images + Music 1:1 | Wide, shallow Music under Images. With current geometry the player fits well and the result reads as balanced. The earlier concern no longer looks material | **Approve** |

**No approval or removal has been made.** The catalogue is byte-identical.

**Gating:**
- **Production build, real catalogue:** no Layouts control, no drafts and no authoring (permanent hygiene test).
- **Temporary mixed-approval build** (#1 and #6 approved, built to a temporary directory, catalogue restored with `git diff` empty, not committed; `docs/diagnostics/r1/mixed-approval-gating.spec.ts.txt`):
  - only the two approved entries appear, each under its own ratio tab, none marked draft;
  - applying #1 works, with all panels on screen below the toolbar;
  - Undo and Redo restore exactly;
  - Saved, and the arrangement survives a reload.
- Composition protection under approval was not separately inspected in the production build: it needs the dev-only handle. It is covered by the dev-server suites.

## K. Upgrade and rollback

**Storage compared with main:** the same IndexedDB v3, the same board schema 2 and archive format 3.

| The candidate adds (optional fields) | Where |
|---|---|
| `local.presentationRecovery` | Board records |
| `revision` | Note records |
| Writing recovery copies | `localStorage` |

**Exercised** (`docs/diagnostics/r1/upgrade-rollback.mjs` and `.log`): one disposable persistent Chromium profile, with the same origin served by production builds in turn.

1. **main `7f32491`:** creates two boards (writing, a theme, a resized panel, a hidden panel, 3 imported local pictures, a playlist).
2. **Candidate:** all boards, notes, assets and the theme are intact, with no duplicates. Editing, a focus view and a reload work. The candidate writes `presentationRecovery` and a note `revision`.
3. **main again (rollback):** everything opens and editing works. Main's next board save **drops `presentationRecovery`**. Main updates the note's content and **keeps the stale `revision`**.
4. **Candidate again:** reads main's edits correctly.

**Implications:**
- **Upgrade is safe:** no migration is needed or present.
- **Rollback is safe for content.** It loses full-screen, focus and search-collapse restoration facts on boards that main then saves. Those boards fall back to ordinary geometry.
- **Mixed-version tabs are not supported**, beyond last-writer-wins. An old tab saving a board drops the new tab's presentation recovery. The P2F-documented recovery-record concern applies: a stale `revision` after a rollback could make a leftover Writing recovery copy look newer or older than it is. Recommend that users reload open tabs after a deployment.
- **Archives:** format 3 is unchanged, and main reads the candidate's archives. Shared-as-composed archives carry extra presentation data that main ignores.
- **Release warning:** do not roll back after users have relied on full-screen or focus restoration, without accepting that loss.

## L. Sharing and deployment readiness

**Architecture** (current source; it matches `docs/board-sharing-production-configuration.md`):
1. The browser sends `POST /api/boardShares?action=create` (Vercel), checked against an origin allow-list, with a per-IP HMAC pseudonym and a per-share upload token.
2. The browser `PUT`s the archive to the upload Worker (`workers.dev`), which checks the token and size (32 MiB), and the R2 binding stores it.
3. `complete` verifies the archive server-side.
4. Recipients `resolve`, and the browser `GET`s from R2 with exact-origin CORS.
5. An hourly Vercel schedule (`/api/boardShareCleanup`) cleans up; it requires `CRON_SECRET` equal to `BOARD_SHARE_SESSION_SIGNING_KEY`. Staging objects are also removed after 2 days by the R2 lifecycle.
6. Analytics redact share ids.

There is no Supabase in this branch's application code.

**Read-only Cloudflare inspection** (authenticated; settings read, nothing changed):

| Setting | Environment | Present? | Verified scope | Remaining action |
|---|---|---|---|---|
| Worker `my-states-board-upload` | Production | Yes (modified 2026-11-27) | Binding `BOARD_SHARES` → `my-states-board-sharing-production`; origin `https://www.my-states.xyz`; workers.dev enabled | None for Preview |
| Worker `my-states-board-upload-preview` | Preview | Yes (2026-11-26) | Binding → `my-states-board-sharing-test`; **origin `https://music-images-canvas-git-experiment-74365d-robert-tomas-projects.vercel.app`** | **Set to this branch's Preview origin before R2** |
| Bucket `my-states-board-sharing-production` | Production | Yes | Public `r2.dev` URL disabled; CORS GET from `https://www.my-states.xyz` only; lifecycle: staging 2 days, multipart abort 7 days | None |
| Bucket `my-states-board-sharing-test` | Preview | Yes | Public URL disabled; **CORS GET only from the old experiment origin**; same lifecycle | **Add this branch's Preview origin to CORS before R2** |
| `image-library` bucket | (images) | Yes | Not inspected further | None |

**Vercel: not accessible.** The connector returned 403 for the `robert-tomas-projects` scope and asks for a team-access authorization, which only you can approve. It was not requested. These items are **unverified**:
- the project's environment-variable names and scopes (Preview and Production);
- the cron schedule;
- the deployed commits;
- Preview protection.

**Required Vercel Preview settings (names only):**
- `BOARD_SHARE_R2_ENDPOINT`
- `BOARD_SHARE_R2_BUCKET` = `my-states-board-sharing-test`
- `BOARD_SHARE_R2_ACCESS_KEY_ID` and `BOARD_SHARE_R2_SECRET_ACCESS_KEY` (scoped to the test bucket)
- `BOARD_SHARE_SESSION_SIGNING_KEY` = `CRON_SECRET` (Preview's own value)
- `BOARD_SHARE_ALLOWED_ORIGIN` = this branch's exact Preview origin
- `BOARD_SHARE_UPLOAD_ORIGIN` = the Preview Worker's `workers.dev` origin
- `SPOTIFY_CLIENT_ID` and `SPOTIFY_CLIENT_SECRET` (for search)
- `VITE_POSTHOG_*`: a Preview project, or unset, to avoid analytics pollution
- `VITE_ENABLE_PANEL_REPORT`: unset

**Preview isolation.** If Vercel's Preview scope points at the test bucket and its credentials, as the inventory intends, a Preview cannot write production sharing storage:
- the production Worker accepts only `www.my-states.xyz`;
- the production bucket's CORS likewise;
- the R2 credentials are bucket-scoped (to verify).

This holds **only if** the Vercel Preview variables are not Production's, and that is exactly what could not be verified.

The cleanup schedule runs per environment against its own bucket. Analytics separation depends on the Preview's PostHog variables.

**Origin authorization.** A new Preview URL is unknown until deployed. Options:
- deploy and then update three settings (Worker var, test-bucket CORS, Vercel `BOARD_SHARE_ALLOWED_ORIGIN` Preview); or
- give the branch a stable Preview alias first and configure that.

**Outstanding concerns** (from the inventory, rechecked against source):

| Concern | Status |
|---|---|
| Upload-size limit | Fixed in source; real-platform behaviour is a required Preview verification |
| Server-side verification | Present |
| Anonymous upload authorization | Per-share token |
| Rate limiting | IP pseudonym; a separate future enhancement |
| Expiry and cleanup | Declared; schedule activation is a required Preview verification |
| Share ids in analytics | Redacted in source; deployed check is a Preview verification |
| Independent recipient copies | Yes |
| Disable link | Operator bearer |
| Production Worker config | Now tracked (`worker/wrangler.production.jsonc`) and matches the deployed Worker |

No new security or data-integrity defect was found in source.

## M. Manual acceptance

| Check | Where | Needs |
|---|---|---|
| **Real playback:** choose a playlist and a song, press play, hear audio; previews without a login; after Spotify's login, whole songs; enter and leave Music focus and full screen; apply an approved layout; switch boards (the player is unmounted, so playback stops by design) | Local or Preview | Owner's Spotify account and interaction; owner approval |
| **Browser zoom and display scaling:** 125/150/200% Windows scaling and browser zoom 90–200%; reach every toolbar control; picker placement; framing; Music player controls; Writing legibility | Local | Owner hardware |
| **Safari** (if in scope): Writing edit and recovery, panel moves after reload, keyboard ownership after a resize (R1 fix), Undo and Redo, real playback, share and recipient import | Preview | Apple hardware; scope decision |
| **Lifecycle:** reload with pending Writing; close the tab straight after a drag; navigate away; back-forward cache; hidden tab; reopen | Local or Preview | None |
| **Accessibility:** Tab through the toolbar (wrapped layout too), layout picker arrows and Escape, dialog focus return, the recovery dialog's retrieve and discard, save-status wording, a screen-reader spot check (NVDA or VoiceOver) | Local | Optional assistive technology |
| **Sharing end to end** (synthetic board): share, open on another device, import, compare composition | Preview | Configured Preview (section L) |

Power loss is not covered by any guarantee.

## N. Final regression results

The complete Chromium run was on `f7b629d`. One production change followed: `55a20a4`, toolbar CSS only, which corrected the failure that run found. On `55a20a4`, the toolbar and layout suites (55/55), the suites around it (notes-text-style, word-graph, canvas-durability: 55/55), the Firefox and WebKit set, and the production-runtime checks were run again. TypeScript, Vitest and the script tests do not cover CSS and were not repeated.

| Check | Result |
|---|---|
| TypeScript (`tsc -b`) | Clean |
| Vitest | 943/943 (90 files) |
| Script tests | 13/13 |
| Complete Chromium (`f7b629d`) | 570 tests: 565 passed, 3 failed, 2 skipped. Failures: `toolbar-layout:4` (a real regression from `f7b629d`, fixed in `55a20a4`, 55/55 after the fix); R1 B and R1 C (timeouts under memory pressure, both passed on rerun). |
| Firefox and WebKit (R1 set: Writing durability, keyboard-focus and hidden-page, Canvas durability, Music, hygiene, Editor, toolbar, boards) | 286 tests on `55a20a4`: 266 passed, 7 failed, 13 skipped (development-only or Chromium-only checks). Every failure was rerun on its own and on pre-R1 source (`src/` at `4f5eeb9`): **none was introduced by R1** (details below). |
| Production build | Succeeds; `__spike` absent from the bundle |
| Production runtime | `vite preview` of `55a20a4` (Chromium): hygiene 3/3, the toolbar suite and the Music Embed tests passed (26). 10 failures are environment-bound: 9 Music tests need the Spotify API, which runs only on the dev server or on Vercel; the menu test sees a 404 for `/_vercel/insights/script.js`, which only Vercel serves. |

**Test inventory (Chromium):**

| Category | Baseline | Added | Removed | Replaced (updated) | Final |
|---|---:|---:|---:|---:|---:|
| Music (`music-discovery`) | 21 | 6 | 6 | 6 | 21 |
| Persistence rejection (`canvas-durability`, `writing-durability`) | — | 6 | 0 | 0 | 6 |
| Production hygiene | — | 3 | 0 | 0 | 3 |
| Keyboard ownership (`writing-keyboard-focus`) | 12 | 6 | 0 | 1 (race fix) | 18 |
| Toolbar reachability (`toolbar-menu-columns`) | 5 | 7 | 0 | 0 | 12 |
| Editor (`editor-mode-zoom:178`) | 10 | 0 | 0 | 1 | 10 |
| All other specs | rest | 0 | 0 | 0 | unchanged |
| **Total** | **548** | **28** | **6** | **8** | **570** |

**Remaining failures and skips:**
- Chromium skips: one known `fixme` (debounce) and the production-only hygiene test (skipped on the dev server by design).
- Firefox and WebKit failures (all also seen without R1):

| Test | Browser | Rerun alone | Pre-R1 source | Classification |
|---|---|---|---|---|
| `toolbar-menu-columns:7` | Firefox, WebKit | Fails | Fails the same way | External: tldraw loads its icons from `cdn.tldraw.com`. Firefox blocks it as cross-origin and WebKit gets a 403, which the test's no-console-errors check catches. Not an app defect. |
| `writing-keyboard-focus:160` | Firefox | Passes | — | Timing: the save completed before the test's "not yet saved" check. |
| `boards:116` camera after reload | WebKit | 6 of 12 failed | 6 of 12 failed | Existing WebKit intermittent, same zoom-step mismatch (0.96 vs 1.06) on both versions. A view preference, not content. |
| `canvas-durability:202` (P3B C) | WebKit | Fails (2 saves during the drag, test expects at least 3) | Fails the same way | Existing: WebKit delivers fewer pointer moves to the throttled save than the test assumes. Already noted as a WebKit qualification in the P3B report. |
| `editor-mode-zoom:85` | WebKit | Fails | Fails the same way | Existing: Backspace with focus on a toolbar button navigates back in Playwright's WebKit, which ends the page. Believed to be a test-harness behaviour of WebKit: current Safari is understood not to navigate on Backspace, but that is not verified here. |
| `writing-durability:411` (P2 J) | WebKit | Fails | Fails the same way | Existing: the Not saved label is not shown within 3 s after the retries in WebKit. Writing is kept (later assertions); label timing only. Worth a follow-up. |

## O. Decisions made without explicit guidance

| Decision | Why | Alternatives | Outcome | Consequences | Owner approval? |
|---|---|---|---|---|---|
| Rejection kept in its own status source, cleared on a later commit or a board load | Smallest change that separates "rejected" from "no longer pending" | Make the queue source sticky (affects all writers); a new acknowledgement layer | Per-board source | A failure on a deleted board does not leak to the next board | No |
| `selectstart` cancelled during canvas gestures | Removes the cause, with no focus moves or delays | Refocus the canvas after a gesture (focus stealing); `preventDefault` on `pointerdown` (breaks focus) | As chosen | None visible; text selection inside fields is unchanged | No |
| Toolbar wraps below 900 px | Smallest change that keeps controls reachable | Overflow menu; horizontal scrolling (clips dropdowns) | Wrap | A taller toolbar in narrow windows | Viewport policy: yes (section H) |
| Editor test follows Music's single focus size | Two deliberate later commits | Change the code to the compact size | Test follows the code | None | Confirmation recommended (section G) |
| Music sign-in tests removed rather than skipped | The functionality was removed deliberately | Skip them | Removed, with replacements | Inventory unchanged at 21 | No |
| `window.myStates` kept in production | Documented intended agent surface | Gate it in DEV | Kept | Same as main | Review recommended |
| P3B report qualified in place | Required by §6 | A separate note | Edited, with a dated preface | — | No |
| Vercel team access not requested | It is an account permission grant | Request the link | Not requested | Vercel items unverified | Yes, to verify in R2 |

**P3B report qualifications** (`docs/persistence-p3b-canvas-durability-implementation-report.md`), all four narrowed as R1 §6 requires:
- **Cancellation:** an intermediate state can remain if the page ends before the reverted capture commits.
- **WebKit window:** it includes pointer-release processing, task scheduling, and queue and transaction time; it is not about 30 ms.
- **M9 and M11:** they survived without violating the safety invariants, but are not equivalent. M9 can change which valid live state is captured and when; M11b adds a redundant write.
- **Scheduling targets:** these are targets, not guarantees of durable completion.

## P. Release-readiness decision matrix

| Workstream | Evidence | Status | Material risk | Owner decision? | Before Preview? | Before production? |
|---|---|---|---|---|---|---|
| Persistence safety | R1 A–E tests, baseline comparison | **Fixed** (`73abe31`) | None known | No | Done | Done |
| Production diagnostic exposure | Hygiene test on dev and production | **Fixed** (`c6b608b`) | None known | `myStates` review | Done | Done |
| Keyboard focus | Probes on 3 builds, 3 engines; tests | **Fixed** (`32ba39f`) | Safari unverified | Safari scope | No | Safari manual check if in scope |
| Current Music functionality | 21 tests, real-embed check | Covered; **playback unverified** | Provider behaviour | No | No | Manual playback check |
| Editor focus | Test plus history | Resolved to current behaviour | None | Confirm (a), (b) or (c) | No | Yes (confirmation) |
| Toolbar accessibility | 7 viewports, tests | **Fixed** (`f7b629d`) | Zoom and scaling unverified | Viewport policy | No | Policy plus manual zoom check |
| Intermittent failures | 8 of 8 each, full run | Not reproduced | Low (non-destructive) | No | No | Monitor |
| Existing-user upgrade | Shared-profile exercise | Safe | None found | No | Done | Done |
| Rollback | Shared-profile exercise | Content-safe; presentation facts lost | Low | Accept the documented limit | No | Yes (accept) |
| Catalogue approval | 42 captures, gating tests | Draft (none approved) | None while gated | **Yes** | No | If layouts ship |
| Preview environment | Cloudflare read; Vercel unavailable | **Origins must be set; Vercel unverified** | Preview sharing fails; isolation unproven | Authorize Vercel access | **Yes** | Yes |
| Sharing infrastructure | Source plus Cloudflare | Separated per environment | Platform behaviour unverified | No | Configure origins | Preview verification |
| Real playback | — | Unverified | Provider | Owner account | No | Yes |
| Browser support | 3 engines automated | Chromium, Firefox, Playwright WebKit | Safari unverified | Scope | No | If in scope |
| Final automated verification | Section N | Chromium 565/570 (3 explained, 2 by design); Firefox/WebKit 7 failures, all also seen without R1 | — | No | Done | Re-run on the deployed artifact |

**Release blockers:** none in the code.

**Before Preview:** configure the Preview origins (Worker, test-bucket CORS, Vercel), and verify the Vercel Preview variables point at the test resources.

## Q. R2 handoff

- **Candidate:** the final R1 commit on `feature/canvas-layout-presets` (hash in the final response).
- **Prerequisites:**
  1. You authorize Vercel read access, or check the items yourself: the Preview environment-variable names and scopes (section L list), and that Preview does not use Production's R2 credentials or bucket.
  2. Choose the Preview origin. A stable branch alias is recommended.
  3. Set the Preview Worker's `BOARD_SHARE_ALLOWED_ORIGIN`, the test bucket's CORS, and Vercel Preview `BOARD_SHARE_ALLOWED_ORIGIN` and `BOARD_SHARE_UPLOAD_ORIGIN`.
  4. Set Preview `CRON_SECRET` equal to `BOARD_SHARE_SESSION_SIGNING_KEY`.
  5. Leave `VITE_ENABLE_PANEL_REPORT` unset, and point PostHog at a Preview project or leave it unset.
- **Method:** push the branch, so Vercel builds a Preview automatically, only once you authorize R2. Record the deployment id and source commit.
- **Against Preview:**
  - the production-hygiene spec;
  - the Canvas and Writing durability specs (`BROWSER_TEST_PORT`-style base URL override);
  - a synthetic share → recipient import;
  - an oversized upload rejected;
  - the cleanup schedule observed;
  - analytics requests inspected for share ids;
  - anonymous access to `/share/<id>` after a refresh.
- **Manual owner checks:** section M.
- **Evidence:** deployment id and commit; Worker version; screenshots and network logs of a share; schedule history.
- **Before R3:**
  - R2 checks pass;
  - layouts approved or kept draft by decision;
  - the Editor and viewport decisions confirmed;
  - the rollback limitation accepted;
  - real playback checked;
  - the Production variables verified;
  - this commit, or its descendant, deployed exactly.

## R. Final determinations

1. **R1 implementation status:** the correction work is complete and committed. Owner decisions and configuration prerequisites remain.
2. **Existing persistence preservation:** preserved. The one change is the rejection status. Writing and Canvas suites pass.
3. **Production hygiene:** the `__spike` exposure is removed, with a permanent runtime check.
4. **Keyboard and focus:** the WebKit misrouting is fixed and covered in three engines. Safari is not verified.
5. **Music regression coverage:** all eleven failures are dispositioned. Current coverage is 21 tests. Playback is unverified.
6. **Editor and toolbar:** the Editor test is resolved, with confirmation recommended. The toolbar is fixed, and the viewport policy needs owner agreement.
7. **Existing-user upgrade:** safe. Rollback is content-safe, and the loss of presentation facts is documented.
8. **Automated verification:** Chromium 570 tests, with every failure explained and the one real regression fixed; Firefox and WebKit failures all also fail without R1; the production runtime checks pass outside environment-bound tests.
9. **Layout catalogue approval:** none. The review package is ready.
10. **Preview infrastructure:** **not ready.** Preview origins must be configured, and Vercel is unverified.
11. **Preview deployment:** ready once item 10's prerequisites are met. No code blocker.
12. **Production release:** not justified yet; it depends on R2 and the owner decisions.

## Answers to the required questions

1. **Can a permanently rejected document write appear committed?** It could on `4f5eeb9`, after an unrelated success (sequence A). It cannot now.
2. **Can unrelated queue success clear an applicable rejection?** Not any more: the rejection has its own source.
3. **Can an empty queue conceal unsuccessful persistence?** No. Retry save with an empty queue still reports Not saved (sequence B).
4. **Does recovery Try again protect rejected or unsaved current work?** Yes. It does not reload unless the status is Saved (sequence D).
5. **Was a production persistence correction required?** Yes, `73abe31`, which is bounded.
6. **Is `window.__spike` absent from the production runtime?** Yes, verified at runtime and in the bundle.
7. **Which diagnostic interfaces remain in development?** `__spike`, `__presentation`, `__myStatesShareAsComposed`, layout authoring, draft layouts, and the Developer report.
8. **Which intentional interfaces remain in production?** `window.myStates` (`describe`/`dispatch`).
9. **Was the WebKit focus issue reproduced on the baseline?** Yes: on `7f32491` and `6d2e2d6` (4 of 4) and on `4f5eeb9` (3 of 4).
10. **Its cause?** WebKit starts a native text selection during a canvas drag and focuses the note when the selection reaches it.
11. **Does activating Canvas reliably establish keyboard ownership?** Yes, for a title click, a drag, a resize and the empty canvas, in three engines.
12. **Are Writing and Canvas Undo isolated?** Yes (permanent tests in both directions).
13. **Are destructive shortcuts routed correctly?** Yes. Delete removes the selected panel after a resize, Backspace on the empty canvas does not touch writing, and the P2F safeguards still pass.
14. **What Music functionality is supported?** Guest search and suggestions; Embed playback; login on Spotify's site; Reset and Hide search; focus view; persistence and sharing (section F).
15. **Which earlier expectations were obsolete?** The in-app sign-in, its glow, the return context and failed-sign-in recovery, plus old layout preconditions.
16. **What replaced them?** Six updated tests and six new ones (section F).
17. **Was actual Spotify playback verified?** No. The real embed loads and survives transitions; audio is unverified.
18. **What depends on manual verification?** Audio, whole-song login, playback continuity, and controls inside the cross-origin frame.
19. **What is the Editor focus-window requirement?** Currently: the same focus size as the Canvas (520 × 210 × zoom), resizable, with a separate focus size; confirmation recommended.
20. **Is Editor presentation independent of Canvas geometry?** Yes (asserted in the test).
21. **Was the Editor test resolved?** Yes.
22. **What caused the narrow-toolbar failure?** One-row flex with shrinkable groups overlapping one another.
23. **Which viewports are supported?** Proposed: 760 px and wider fully supported; 360–759 px reachable.
24. **Are essential controls reachable throughout that range?** Yes, tested at 7 sizes down to 360 px.
25. **Do toolbar changes affect layout framing?** Only through the already-measured toolbar height. The framing tests pass.
26. **Which intermittent failures remain unexplained?** All five, which did not reproduce.
27. **Are any release blockers?** No.
28. **The eight definitions?** See section J.
29. **Recommended for approval?** 1, 2, 4, 5, 6 and 8. Revise 3 and 7.
30. **Has any approval occurred?** No.
31. **Is the production gate correct?** Yes, with the real catalogue and with mixed approval.
32. **Can existing production boards be opened safely?** Yes (main → candidate exercise).
33. **Notes?** Yes.
34. **Archives?** Yes, format 3 is unchanged.
35. **Rollback implications?** Content is kept. Presentation-recovery facts are dropped when main saves; a stale note revision is possible.
36. **Is mixed-version tab use supported?** No, beyond last-writer-wins. Advise a reload after deployment.
37. **Which configuration was actually verified?** The Cloudflare Workers, R2 buckets, CORS and lifecycle (read-only). Vercel was not.
38. **Is Preview isolated from production data?** Cloudflare: yes. Vercel: unverified.
39. **Infrastructure changes required before Preview?** The Preview Worker origin, the test-bucket CORS, and the Vercel Preview origin variables (section L).
40. **What remains to verify on a deployed origin?** Sharing end to end, upload limits, cleanup schedule, analytics, anonymous `/share` access, and deployment provenance.
41. **Exact final results?** Section N.
42. **Unexplained failures?** None unexplained as to origin: every failure also fails without R1, or was fixed. Root causes are established for the CDN icon, Backspace navigation and the drag-save count. For WebKit P2 J (label timing) and the WebKit camera intermittent, only the symptom is known.
43. **Unverified browser conditions?** Real Safari, back-forward cache, tab discarding, browser kill, display scaling and zoom, OS shutdown and power loss.
44. **Owner decisions?** Layout approvals; Editor focus size; viewport policy; Safari scope; Vercel access; accepting the rollback limitation; `myStates` review.
45. **Is R1 ready to close?** Yes: the correction work is complete.
46. **Ready for an authorized Preview?** After the section L configuration prerequisites.
47. **Is production justified now?** No.
48. **Smallest next step?** Authorize Vercel read access (or check it yourself), set the three Preview origins, then authorize R2.
