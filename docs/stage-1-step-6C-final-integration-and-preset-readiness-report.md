# Stage 1, Step 6C: final integration, regression verification and layout-preset readiness

Status: **complete; committed as the Step 6C checkpoint** on `feature/canvas-layout-presets`. Not pushed, merged or deployed.

**Evidence labels:**

| Label | Meaning |
|---|---|
| **Source** | code inspection |
| **Unit** | permanent Vitest |
| **Browser** | permanent Playwright, Chromium |
| **Diag** | temporary diagnostic in `docs/diagnostics/step6c/`, not committed |
| **IDB** | the stored IndexedDB record, read back |
| **Real embed** | Spotify's real embedded player, no login |
| **Inference** | reasoning, not observed |
| **Unverified** | not established by this step |

---

## A. Executive summary

**Verified:**

- **Metadata history.** The page-state meta object identity that Step 6B relies on (`releasedUnderRef`) behaves as required in five complex history sequences (A–E). A permanent tldraw identity-compatibility test now covers every identity behaviour the classifications depend on.
- **Two-tab saves.** Saves from two tabs of one profile always store a coherent document-and-recovery pair. Rename and theme survive, and a deleted board is not brought back.
- **Arrangement readiness.** An isolated arrangement diagnostic, built on the production resolver and publication helper, shows a layout preset can be one coherent, undoable, persistent and shareable operation. It needs no new state, history or persistence mechanism.

**Corrected (production):**

1. **A defect: A → B → A recurrence.** A new, deliberate selection of the same music restored an obsolete composition protection beneath focus view or full screen. Remembered protection now belongs to the **choice** of music (a per-record token), not to the track's identity. Undo still restores it; a new choice does not. It was reproduced in 5 permanent tests before the correction, and the reload variant showed the inconsistency (C.4).
2. **Nested-panel Hide.** The restriction was broader than needed. A panel inside a group can now be hidden and shown: visibility, lock and stacking only. Its group coordinates are untouched. Geometry-changing commands, a grouped full-screen panel, and a locked group remain refused (H).

**Remaining limitations, not Stage 2 blockers:**

- **Tab closure.** An edit made less than about 300 ms (plus one IndexedDB round trip) before a reload, tab close or navigation away is lost. The last committed pair always survives coherent (G).
- **Real playback is unverified.** The embed loads and its controls work, but this environment exposes no observable playback. A manual procedure is given (D).
- **Deployed-preview sharing is unverified.** It needs an authorised preview deployment and a Preview-only origin change (J).
- **Baseline failures.** The 13 baseline failures and 2 intermittent tests are all pre-existing; dispositions are in I.

**Readiness:**

| Determination | Result |
|---|---|
| Step 6C technical completion | complete |
| Stage 2 | **ready to begin** |
| Merge to main and deployment | **conditional** on the external gates in N |
| Material blocker | none |

## B. Repository and scope

**Baseline:**

| Item | Value |
|---|---|
| Branch | `feature/canvas-layout-presets` |
| Worktree | `C:\local-dev\my-states-canvas-layout-presets` |
| Starting commit | Step 6B `619e4ba19d2b3b2344e184d4868233660094c39b`, directly on Step 5B `99073870e967f531dd9b7bd4eecfc3f4f593b246`. Steps 1 `99e3586`, 2 `d0dd7b9`, 3 `477d3ed` and 4B `93394963…` are in its ancestry (verified with `git merge-base --is-ancestor`). |
| Versions | tldraw **3.15.6** (`node_modules/tldraw/package.json`); IndexedDB `DB_VERSION = 3`; archive `FORMAT_VERSION = 3`; local recovery version 1 |
| Sharing | `SHARE_AS_COMPOSED_APPROVED = true`, unchanged |
| Dependencies and lockfile | unchanged |
| Original worktree | `C:\local-dev\music-images-canvas`: only its two known entries (` m .worktrees/feature-user-auth`, ` M src/styles/images.css`), read-only status before and after; not touched |

**Changes in this step:**

| Kind | Files |
|---|---|
| Production | `src/App.tsx` (music-choice tokens); `src/presentationCommands.ts` and `src/presentationPublication.ts` (nested Hide/Show) |
| Tests extended | `browser-tests/composition-protection.spec.ts` (+14); `browser-tests/presentation-integration.spec.ts` (one assertion replaced, one test added); `src/presentationCommands.test.ts` |
| New test file | `browser-tests/multi-tab-persistence.spec.ts` (3) |
| Temporary diagnostics (untracked, not committed) | `docs/diagnostics/step6c/` |

The temporary diagnostics are:

- **Scripts:**
  - `preset-readiness.diag.ts`
  - `preset-protection.diag.ts`, with `patch-arrangement.py`
  - `lifecycle.diag.ts`
  - `geometry.diag.ts`
  - `playback.diag.ts`
  - `rotate-probe.diag.ts`
- **Output:** `logs/`, `screens/`.

**Preserved untracked material (not committed):**

- `docs/diagnostics/` (steps 6A, 6B, 6C);
- the assessment reports for publication safety, presentation history (two), 4A, 5A and 6A.

The two layout-preset assessments are read from `C:\local-dev\music-images-canvas\project_docs\temp\` (read-only).

## C. Protection and history

### C.1 Metadata-object identity dependency

**Behaviours relied on** (tldraw 3.15.6; not documented public contracts; established experimentally and now pinned by a permanent test):

| # | Behaviour | Relied on by | Evidence |
|---|---|---|---|
| 1 | A write of equal values keeps the stored record object (the validator returns the known-good value) | `releasedUnderRef` (why it exists) | Browser compat test; Source (`validateUsingKnownGoodVersion`) |
| 2 | A changed record is a new object; undo puts back the very original object; redo the changed one | `handSizedRef`, `composedRef`, remembered-rectangle marks, the music-choice tokens | Browser compat test |
| 3 | A meta change creates a new meta object; undo re-creates the page-state record but puts back **the same meta object**; redo likewise | `releasedUnderRef` | Browser compat test; Diag `step6b/undo-pagestate.diag.ts` |
| 4 | Selection and hover keep the meta object | `releasedUnderRef` (lists follow meta, not page-state records) | Browser compat test |
| 5 | The restore-rectangle objects inside the meta come back with it | remembered-rectangle marks | Browser (6B R.3/R.4 tests, C.2 here) |

**The permanent guard** is "tldraw object identity the classifications rely on (run before any tldraw upgrade)" in `composition-protection.spec.ts`. With the C.2 sequences and the 6B R.3–R.5 tests, it would detect an incompatible upgrade.

**Metadata established at hydration:** the meta object read on opening is new to the session and carries no release list. Releases are never needed across a reload, because capture saves only the effective protection (`composedMarks`), and re-association builds marks from that.

**Copies made by restoration parsing:**

- `parseRestorationState` builds new state objects only for a **new** publication.
- A command's new meta inherits its predecessor's list (unseen meta object). History puts back seen objects with their own lists.

### C.2 Complex history sequences (Browser, received board; Music put away and tall enough for a facts-only Show search)

| Sequence | Steps | Result |
|---|---|---|
| **A** | Show search; another panel into and out of full screen; undo ×3; redo ×3 | Each state exact. The release is held through two later meta replacements, and protection comes back exactly at the undo of Show search. Stored `composition.current` follows: present at the protected point, absent after redo. Hand provenance (`current.h 760`) is kept throughout. |
| **B** | Release; move Music; undo/redo of the move; undo/redo of the release | The moved record is a new object, unprotected: the release is not lost through replacement, and is not re-applied wrongly. Protection returns only on undo of the release. |
| **C** | Release; undo; a different step | Redo is discarded (`getCanRedo() === false`). Music is protected; the abandoned branch's list cannot reach the new branch's meta, which inherits from the protected meta. The stored record matches. |
| **D** | Show search → Hide search → focus → full screen → leave both; undo ×6; redo ×6; Restore default; Reset; undo ×2 | Protection follows the operations through six successive meta replacements. |
| **E** | Release; save; switch boards; back; reload | Released throughout. The durable record has no `composition.current`. History is empty after opening, and no runtime meta identity is needed. |

### C.3 Failure and capture-first

All of the following are **Source**:

- **Rejected publication:** nothing is written, so no meta, no list, no carry (`carryHandSizes` runs only when `published`).
- **Contained failure:** publication puts the original objects back. A list keyed by a replaced meta object becomes unreachable. Canvas history is cleared, and the next meta inherits from the restored, seen object.
- **Unverifiable rollback:** the canvas is stopped and persistence suspended (the existing contract).
- **Capture:** `captureBoardSave` classifies through `composedMarks` (marked **and** not released beneath the current meta), so capture-first saves the last coherent effective protection, not the raw WeakSet.

No new fault test was needed.

### C.4 Resource recurrence A → B → A: defect and correction

**Reproduced before the correction** (Browser, 5 tests failed): beneath focus, full screen and nested; with a remembered rectangle set by hand; and after Clear Music then the same track chosen again. In each case leaving the presentation gave the rectangle back **protected**.

The inconsistency also showed: A → B → **reload** → A gave it back **unprotected** (capture drops a rectangle whose music no longer matches). So the uninterrupted case and the reloaded case differed.

**Cause:** Step 6B compared the remembered rectangle's music *identity* (track and playlist URI) with the panel's. A new choice of A has the same identity as the original A.

**Correction** (`App.tsx`, `musicIntentRef`, `intentOf`):

- **Tokens:** each Music record carries a music-choice token.
- **The record tracker**, which sees every new record including the app's own writes, gives a new record:
  - its predecessor's token when the music is unchanged (moves, fits, artwork);
  - a fresh token when the music changes.
- **History** puts back records with their original tokens.
- **Remembered rectangles** are associated with the token they were composed under. The given-back test, capture, re-association and the full-screen protection check compare tokens.
- **Loaded records** get a token lazily. Re-association uses the same token, which is sound because capture saved only matching rectangles.

**Kept:**

- restoration rectangles and hand provenance, which are never changed or removed;
- no mark is removed from any object;
- no new request authority, no extra undo step, no new persisted state;
- artwork and metadata fill-in keep the token.

**After the correction:**

| Scenario | Result |
|---|---|
| A → B → A, beneath focus, full screen and nested | given back unprotected; nothing saved; zoom refits it |
| A → B → undo | protected |
| Set by hand: A → B → A | the person's rectangle, provenance kept, not protected |
| Clear → A chosen again | not protected |
| A → B → reload → A | not protected, the same as without the reload |
| Same music again, or a failed request | retained (existing 6B tests) |

**Totals:** all 36 tests in `composition-protection.spec.ts` pass.

## D. Music integration

### D.1 Real embed probe

Diag `playback.diag.ts`, Real embed, no login, 1440×900.

| Question | Finding |
|---|---|
| Embed loaded | yes (`open.spotify.com/embed/track/…`) |
| Controls available | Play, Save on Spotify, More, Copy link |
| Play pressed | yes, inside the player frame |
| Playback actually occurring | **not established**: the embed's frame exposes no `audio`/`video` element in this environment, so no advancing media clock could be observed. A visible control is not treated as playback. |
| Logged-in session | none (not available, and not requested) |

### D.2 Continuity

| Transition | Iframe element | Players at once |
|---|---|---|
| Focus enter and exit | **same element** (tagged before; tag still present; 415×152 → 484×80 → 415×152) | 1 |
| Search put away and shown | same | 1 |
| Zoom to non-sharp (188×80) and back to sharp | same | 1 |
| Full screen enter and exit | same | 1 |
| Hide | removed (0 players) | 0 |
| Show | **new element** (no tag), recreated | 1 |

Because the element is the same, the controller and resource are kept through every presentation transition (**Inference** from the element identity). The rendering switch between sharp and non-sharp does not recreate the player. Hide recreates it, which is existing approved behaviour (layout supplementary assessment, G); it is not a regression.

Board switching, Editor handoff and Clear Music use the existing handoff and teardown paths (Steps 4–6B tests with the stand-in player). No stale-callback defect was found. Selection freshness is the existing sequence (Source).

**Protected and unprotected boards:** protection never blocks the player; the player is fitted to the panel. No clipping was observed in any case (6B Q.9 and E here).

### D.3 Manual playback procedure (remaining)

On a desktop Chrome with a Spotify Free or Premium login:

1. Open a local dev build (`npm run dev`) or the eventual preview. Add a track to Music and press Play inside the player; confirm audio plays and the progress bar moves.
2. While it plays, do each of these and note whether audio continues or stops, and whether position is kept:
   - focus view on and off;
   - put the search away and show it;
   - zoom out until the player turns compact, then back in;
   - full screen on and off.

   Expected, by the element identity above: playback continues through all of them.
3. Hide Music, then show it. Expected: playback stops; Play is needed again (recreated).
4. Switch to Editor mode and back; switch boards and back. Note whether more than one player ever plays.
5. Choose another track while playing (expect replacement), then Clear Music (expect the player to go).
6. Repeat 2 on a received, protected board, and confirm the panel's rectangle never changes.
7. If Spotify sends you to its site to log in, confirm the app tells you to come back (product must-have).

## E. Browser geometry

Diag `geometry.diag.ts`: a board composed at 1440×900 DPR 1 (Images moved and resized; Music with a track, search put away), shared, and received in each case.

| Window | DPR | First zoom | Music (canvas) | Player | Cut | Composition, relative |
|---|---|---|---|---|---|---|
| 1440×900 | 1 | 0.964 | 280,−300,460,320, protected | 419×152 | 0 | gap 540.03; 459.98×320 |
| 1440×900 | 2 | 0.964 | same | 419×152 | 0 | identical to DPR 1 |
| 1280×720 | 1.5 | 0.755 | same | 328×80 | 0 | 539.88; 460.01×320.01 |
| 900×900 | 1 | 0.595 | same | 258×80 | 0 | 539.93 |
| 680×630 | 2 | 0.444 | same | 193×36 | 0 | 539.84 |
| 1920×1080 | 1 | 1.174 | same | 509×152 | 0 | 540.05 |

**Observations:**

- Canvas zoom at 0.6× and 1.8× of each first view: Music's canvas rectangle is unchanged in every case. The 0.6× player stays whole and usable (116–306 px wide). Undo depth is unchanged (no history from environment).
- In this diagnostic, 1.8× was applied about the page origin. It moves Music beyond the window edge, so tldraw stops drawing it and the iframe reads 0×0. That is viewport culling, not a defect.
- On the sender's own (unprotected) board, 0.6× refits the fitted Music height (320 → 300): legitimate fitting.

**Full screen (Images):**

- **Fills the window:** it fills the window below the flush toolbar, exactly. For example, 0,35,1440,865 at 1440×900 and 0,35,680,595 at 680×630. Chrome-aware insets were 35 px in every case.
- **Window change:** after a 15% narrower, 10% shorter window it refits (0,35,1224,775). The restore rectangle is unchanged, and the window change added no undo step.
- **Leaving:** gives back −720,−300,460,400 exactly, with Music still protected.

**DPR:** every CSS and canvas value at DPR 2 or 1.5 equals DPR 1 at the same window. No code path depends on DPR (Source: all geometry is in CSS or canvas units).

**Not available here:**

- **Browser zoom:** real browser zoom (Ctrl +/−) cannot be set by Playwright. `deviceScaleFactor` is DPR emulation, not browser zoom.
- **Operating-system display scaling:** not tested.

**Manual check for browser zoom and OS scaling:** in desktop Chrome, open a received composed board at 90%, 100% and 125% (and at Windows display scaling 150%). In each, confirm the following:

- the panel arrangement looks the same;
- Music's player is whole;
- full screen fills the window below the toolbar;
- leaving full screen restores the panel.

**Expected** (**Inference**): browser zoom changes the CSS viewport size and DPR, both of which are covered above.

**Small screens:** at 680×630 the composition and player are intact (compact player, 193×36 at first view). The toolbar is a separate matter (I).

## F. Native Canvas interactions

**Existing coverage** (not duplicated):

- a drag cancelled by Escape, with deferred fitting during a drag (`automatic-geometry`);
- handle resize, completed or Escape-cancelled, on protected Music (`composition-protection`);
- native resize provenance and reload (`lifecycle-safety`);
- a publish during a drag refused as `busy` (`presentation-publication`).

**New permanent Browser test:** "native gestures on received Music (6C)":

| Gesture | Result |
|---|---|
| Drag of protected Music cancelled by Escape | unchanged, still protected |
| Hide pressed during an active drag | refused (`busy`); the drag completes: moved, same size, protected, visible |
| Undo and redo of the drag | exact, protected |
| Two panels selected and dragged | both moved by the same amount; Music protected; **one** undo restores both |
| Rotation by tldraw's handle, Escape-cancelled | rotation 0, protected |
| Rotation completed | rotated, same size, **still protected**; stored `composition.current` carries the rotation |
| Undo of the rotation | rotation 0, protected |

**Two observations** (existing tldraw behaviour):

1. A cancelled gesture leaves tldraw's own empty stopping point. It holds no change, and undoing past it changes nothing.
2. Releasing the pointer beside a corner after a cancelled rotation lands on the empty canvas and clears the selection.

Neither is a defect of this app.

**Unchanged:** no marks or metadata are written inside a native gesture (Step 4A finding preserved), and maintenance stays deferred during a drag (existing test). No correction was needed.

## G. Persistence lifecycle

### G.1 Tab closure, reload, navigation (Diag `lifecycle.diag.ts`)

**Method:** each run made three changes:

- a geometry change (Writing moved);
- a presentation change with its fact (Images full screen);
- a note edit.

The page was then ended after 0, 50, 150 or 400 ms. A fresh page in the same profile then read IndexedDB and opened the board.

| Ending | 0–150 ms | 400 ms | Note text |
|---|---|---|---|
| Reload | canvas changes **lost** | canvas changes **kept** | lost at every delay |
| `page.close()` with `runBeforeUnload` | canvas changes lost | canvas changes kept | **kept** at every delay |
| Navigate away | canvas changes lost | canvas changes kept | lost at every delay |

**Coherence:**

- In all 12 runs the stored pair was coherent: the full-screen fact and the full-screen rectangle were saved together or not at all.
- No run opened with the degraded-presentation notice, and the facts were always valid.

**Why** (**Source**):

- **Canvas:** `pagehide` and `visibilitychange` start `boards.flush()`. The canvas save is a read-modify-write transaction (`saveBoardDocument` reads the record, then puts it), and its first read completes only after the page has gone.
- **Notes:** a note save is a single `put`, which Chromium committed on tab close but not on reload or navigation.
- **No guarantee:** browsers do not wait for asynchronous IndexedDB work at unload.

The read is required: it keeps name, theme and other tabs' metadata (G.2), so the write cannot be made blind without a different persistence design. **Not corrected; a documented limitation.**

**Acceptance principle met:**

- The latest committed pair survives, and a newer pair survives once committed.
- No mixed pair, no rejected operation and no unconfirmed save becomes durable.
- The latest unsaved edit is **not** guaranteed.

**The skipped test:** the `boards.spec.ts:373` fixme ("an edit survives a real reload inside the save debounce") states exactly this requirement. It is still unmet, confirmed by the 0–150 ms reload rows, so it stays skipped. Its two neighbours cover the flush mechanism.

### G.2 Multiple tabs (Browser, new `multi-tab-persistence.spec.ts`; two pages of one context share one IndexedDB)

| Scenario | Result |
|---|---|
| A puts Writing full screen and saves; B (stale) puts Images full screen and saves | The record is B's **whole** capture: Images full screen in both document and facts, Writing ordinary in both. A third tab opens it with no degraded notice. A's next save is again A's whole capture. |
| A renames and sets a theme; B saves a move | The record has A's name and theme and B's document (metadata read in the same transaction). |
| A deletes the board; B, still showing it, edits it | B's save fails ("no longer exists"). **The board is not recreated.** |

**Last writer wins (by policy):**

- **Lost updates.** A tab's unsaved view overwrites the other tab's earlier presentation, as in row 1. This is accepted behaviour, not an internal consistency defect, and concurrent editing is **not** conflict-safe.
- **Active-board preference:** last writer, the same rule.
- **Notes edited in B after deletion:** `saveNote` is a plain put, so such a note could be stored as an orphan record for a deleted board. It is invisible and does not recreate the board (**Source**). A limitation, not addressed.
- **Share import** keeps its existing Web Lock coordination (6B, unchanged).

## H. Nested-panel Hide

**Original restriction:** Step 3 refused every presentation command for a panel inside a group (`'nested'`). Publication also rejected any write to a grouped panel except Reset.

**Actual constraints** (**Source**):

- A grouped panel's `x`/`y`/rotation are in its group's coordinates. Any command that computes or restores a rectangle in page units would misplace it.
- Hide and Show write only `visible`, `isLocked`, selection and (Show) the stacking index **within the group**. None of these is geometry.
- Publication bypasses tldraw's lock rules, so a locked ancestor must be checked explicitly.

**Correction:**

- **`planHide`:** a grouped panel may be hidden. A grouped panel that is **full screen** is refused, because leaving full screen writes a rectangle. A focus view underneath stays, as for any panel.
- **`planShow`:** a grouped panel may be shown, in front of its group's other shapes.
- **`validatePresentation`:** a grouped panel's write is rejected as `nested` if it changes `x`, `y`, rotation, `w`, `h` or `focusView`. It is rejected as `locked` if the group or an ancestor is locked.

**Evidence (Browser)**, on a group of Writing and Images moved and rotated:

1. Hide changes only visible, lock and selection. The local coordinates, page position and group are identical, and the other panel is unchanged.
2. Show returns the same coordinates and page position.
3. One undo step each, with undo and redo exact.
4. After a reload: still hidden, still grouped, same coordinates.
5. A locked group refuses Hide (`locked`), with no change.
6. Full screen and focus stay refused (`nested`).

The Step 3 test's Hide assertion was replaced by this test (an intended behaviour change). Unit tests cover the planners.

**Eligibility for Stage 2:**

| Input | Eligibility |
|---|---|
| Grouped (or rotated) participant | **not** eligible for arrangement geometry (arrangement mode also rejects rotation) |
| Grouped **non**-participant | may be hidden by an arrangement through the same visibility-only rule, unless it is full screen or in a locked group |
| Hidden grouped participant | not eligible to be repositioned |

## I. Existing failures

| Test or group | Root cause | Existing or new | Stage 2 blocker? | Deployment blocker? | Recommended action |
|---|---|---|---|---|---|
| 11 × `music-discovery.spec.ts` (connect invitation, focus connect, sign-in return, login failure, search actions) | The tests assert the Spotify **sign-in** UI (Connect Spotify, `is-inviting`, `spotify-focus-connect`, return context, "Spotify login failed"). That UI was removed in `451e984` (2026-11-20, "Remove the Spotify account sign-in and Web Playback SDK player"), before Stage 1, when the product moved to the public Embed. The selectors no longer exist in `src`. | existing (predates Stage 1) | no | not a product defect, but a **coverage gap**: Music discovery has no valid browser coverage for the Embed flow | Rewrite the suite for the Embed product. That is a product-behaviour test rewrite, so not done here. |
| `editor-mode-zoom.spec.ts:178` (Editor focus window size) | Expected 366×251 (380×260 compact × zoom); actual 501×203, which follows the Canvas Music focus geometry (520 wide, fitted height). Present at the Stage 1 baseline (publication-safety assessment). | existing | no (Editor presets are out of scope) | no | **Decision required:** should an Editor focus window follow Canvas focus geometry or keep its compact 380×260 size? Then fix the code or the test. Relevant to future Editor presets. |
| `toolbar-menu-columns.spec.ts:59` (narrow menu) | At 360×520 the single-row toolbar (explicit design: "One row, always", `app-chrome.css`) is wider than the window. The board picker, Share and options are off screen and cannot be reached; the 700 px half of the test passes. Introduced by `7f32491` before Stage 1. | existing | no | only if phones or under ~700 px windows are supported (phones currently get the desktop-only notice) | **Product decision:** wrap or overflow the toolbar below ~700 px, or drop the 360 px requirement. A CSS change contradicts the stated one-row design, so not made. |
| `notes-editor.spec.ts:295` (picture from Images), intermittent | 1 failure in 5 repetitions: the Insert menu did not open after the images loaded ("element(s) not found"). Most likely a focus or timing issue in the test after `loadSampleImages`; not proven. | existing | no | no | Unresolved intermittent. Investigate the editor focus after the canvas click before changing the test. |
| `images-collection-browser.spec.ts:58`, intermittent | 5/5 passed now; the earlier failure was a 45 s timeout in a slow, loaded run | existing | no | no | Unresolved; not claimed fixed |
| `boards.spec.ts:373` (fixme) | Real reload inside the save debounce loses the edit; still true (G.1) | existing limitation | no | no (documented) | Keep skipped; it states the unmet requirement |

**Totals:** no new failures (L). None of these undermines the layout-preset contract.

## J. Deployed-preview compatibility

**Available evidence:**

- **Repository:** the server validator accepts the optional `presentation` field (6B); the archive format stays 3.
- **Older importer:** the extracted older importer ignores the extension (6B).
- **Production sharing** was released on 2026-11-27 from `main` (`docs/board-sharing-production-readiness.md`).

**Not tested:**

- the deployed service with Step 6B or 6C code;
- any deployment. None was created or authorised, and nothing was pushed.

**Prerequisites** (from `board-sharing-production-configuration.md` and `…-readiness.md`):

1. **Authorisation** to push this branch and let Vercel build a Preview, or to run `vercel deploy` (preview target) from it.
2. **Preview sharing variables** set for that Preview: the seven `BOARD_SHARE_*` Preview values, with the bucket `my-states-board-sharing-test`.
3. **Origin.** `BOARD_SHARE_ALLOWED_ORIGIN`, in both Vercel Preview and the Preview Worker `my-states-board-upload-preview`, must equal the **new** Preview's exact origin.
   - The Worker currently allows only the `experiment/board-sharing` alias.
   - So either change the Worker variable and redeploy that Worker, a Preview-only change; or use a stable alias assigned to the new deployment.
4. **Upload origin.** `BOARD_SHARE_UPLOAD_ORIGIN` must be the Preview Worker origin.
5. **Bucket CORS** for the test bucket must allow the new Preview origin.
6. **Fixtures:** curated images are unavailable on Preview, so use local images.

**Procedure:**

1. **Sender, desktop Chrome profile 1, 1440×900, on the Preview:**
   1. Compose Images (local pictures), Writing (text) and Music (a track).
   2. Put Music's search away; focus view on Images; arrange deliberately.
   3. Share and confirm the link appears.
   4. In the Vercel logs, confirm `create` 201 and `complete` 200.
2. **Recipient, profile 2, a fresh profile, 1280×720:** open the link without signing in, then continue. Verify:
   1. The composition and its relative geometry.
   2. Framing at the smaller window.
   3. Music at its composed rectangle, unchanged after zoom and window resize.
   4. Focus and full-screen restoration as composed.
   5. Undo and redo of a recipient change.
   6. Reload keeps everything.
3. **Recipient copy is independent.** Modify the recipient copy, open the link again, and confirm the modifications are kept (the local mapping). Confirm the sender's board is unchanged.
4. **New recipient:** a third profile opens the link and gets a fresh copy.
5. **Expiry and revocation:**
   1. After expiry (or an operator `disable` with the Preview signing key, per the cleanup doc), a new recipient gets the expired message.
   2. Existing recipients keep their copies.
   3. Cleanup removes the objects on the next hourly run (`trial/cleanup-state-v1.json`).

**Implication:** deployed compatibility is **unverified**, and it is a deployment gate, not a Stage 2 gate.

## K. Layout-preset readiness

### K.1 Diagnostic arrangement

Diag `preset-readiness.diag.ts`, production code, no patch.

**Starting board:**

| Panel | Starting presentation |
|---|---|
| Images | focus view, then hidden (a hidden participant with a presentation) |
| Writing | full screen |
| Music | track chosen, sized 480×700 by hand, search put away, then focus view (a nested chain) |
| Second Writing panel (with text) | ordinary; a nonparticipant |

**Plan** (in the page, pure):

- **Starting facts:** `withoutStaleEntries`.
- **Per participant:** `resolveOrdinaryGeometry`, applied in turn.
  - Writing: resolved to its remembered −220,−300,460,720.
  - Music: resolved through focus and collapse to 280,−300,480,700, the hand-set height by the `max` rule.
  - Images: `not-active`. Its focus view does not resize, so its current rectangle is its ordinary one.
- **Anchor:** the visible matched panels (Writing and Music); their ordinary bounds' centre aligned to the same panels' target centre (Δ = −860, −200). Images is included in the target via its slot.
- **Changes:** for participants, full rectangles, rotation 0, focus off, shown; for the nonparticipant, `visible: false` only.
- **Meta:** the remaining facts, `{}`.

`preparePresentation` left every record and the page state identical (`untouched: true`); mode `arrangement`.

**Results:**

| Check | Result |
|---|---|
| A rejected attempt (Music rotated) | `rejected/rotated`; state and undo depth unchanged |
| One publication | `published` |
| Participants | exact targets, shown, unlocked, focus off |
| Nonparticipant | hidden and locked, geometry and note untouched |
| Facts | cleared |
| Content and identity | content and resources identical; no panel created |
| Camera | unchanged |
| **One undo** | panels, facts, selection and camera **identical** to before, including the hidden-and-focused Images, nested Music and full-screen Writing |
| Redo | identical to arranged |
| Zoom | arranged Music unchanged |
| Reload | arranged state; stored facts `{}` |
| Provenance | arranged Music has no hand provenance (no false manual sizing); see K.2 |

### K.2 Classification

**No false manual sizing** (**Source**, confirmed by the diagnostic): publication writes run inside `runAsPresentationWrite`. The record tracker skips classification for them, so an arrangement never creates hand provenance.

**Unrelated classifications are preserved:**

- marks follow records and restore rectangles through `carryMarks`;
- the nonparticipant's record is new but unmarked unless it was marked.

**Composition protection for arranged Music.** Diag `preset-protection.diag.ts`, with `patch-arrangement.py` applied for the run only (the source was restored and confirmed byte-identical).

The plan gained one field, `establishesComposition: string[]`. After publication, the named panels' new records were added to `composedRef`.

| Step | Result |
|---|---|
| Arranged (280,−200,460,300) | protected; stored `composition.current` equal; no provenance |
| Zoom 0.6× and back; return from the player | unchanged, search still shown (collapse suppressed) |
| Undo | previous rectangle, **unprotected** (as before) |
| Redo | arranged, **protected** |
| Change of music | released; undo → protected |
| Resize | released; undo → protected, and saved so |
| Reload | arranged, protected |

### K.3 Failure containment

- **Reused:** the existing `presentation-publication.spec.ts` tests already exercise grouped "arrange" publications through the same helper:
  - a failure after the change was recorded;
  - follow-up failure;
  - history that cannot be cleared;
  - board change mid-publication.
- **Rejection before marking:** the diagnostic's rejected rotation shows a refusal happens before any history mark, with nothing changed.
- No preset-specific recovery is needed.

### K.4 Portability

Diag `preset-protection.diag.ts`. The arranged board was shared through the real Share dialog:

- **Archive:** `manifest.json` plus a note, with keys `formatVersion`, `board`, `panels`, `canvas`, `notes`, `images`, `presentation`. `presentation` holds `version`, `facts` and `framing`.
- **No preset keys:** the archive text contains no "preset".
- **Music** carried 280,−200,460,300.
- **Recipient:** import protects every received Music panel (6B policy), so the arrangement arrives protected.

### K.5 Readiness questions

| # | Question | Answer |
|---|---|---|
| 1 | Pure resolver supplies ordinary geometry? | **Verified** (K.1: full screen, nested focus plus collapse, non-resizing focus) |
| 2 | Temporary treatments resolved coherently? | **Verified** (facts cleared in the same publication; one undo restores all) |
| 3 | Visibility and locks in the same publication? | **Verified** |
| 4 | Hidden participants revealed safely? | **Verified** (Images) |
| 5 | Nonparticipants hidden without loss? | **Verified** (geometry and note intact) |
| 6 | Existing history mechanism? | **Verified** |
| 7 | One undoable operation? | **Verified** (one undo restores everything) |
| 8 | Undo restores exact presentation and facts? | **Verified** |
| 9 | Hand provenance preserved? | **Verified** that none is falsely created. Preservation through undo is **Verified** by the record-identity test and 6B tests. |
| 10 | Arranged Music protectable? | **Verified** with a one-field interface extension (diagnostic patch). The production interface is **proposed**, not implemented. |
| 11 | Later deliberate changes release? | **Verified** (music change, resize) |
| 12 | Camera unchanged? | **Verified** |
| 13 | Anchoring from ordinary geometry? | **Verified** (numerical, K.1); pure arithmetic |
| 14 | Saved atomically? | **Verified** (reload; existing atomic save) |
| 15 | Shared without preset metadata? | **Verified** |
| 16 | Nested or rotated inputs rejected before mutation? | **Verified** (rotation `rejected` with nothing changed; `nested` by validation, H) |
| 17 | New authoritative state? | **No** |
| 18 | New persistence or history mechanism? | **No** |

## L. Final verification

All results are for the final Step 6C implementation, with composition-preserving sharing on.

| Check | Result |
|---|---|
| TypeScript, `tsc -b --force` (app, API, browser tests) | clean |
| Vitest | **83 files, 808 tests passed**. The count is unchanged; new assertions were added inside existing planner tests. |
| Script tests | 13 passed |
| `composition-protection.spec.ts` (Policy B, 6B corrections, 6C) | **36/36** |
| `multi-tab-persistence.spec.ts` (new) | 3/3 |
| Nested Hide (new) and the Step 3 nested test | 2/2 |
| **Complete Chromium suite** (24.3 min; `src`, `api` and `browser-tests` checksummed identical before and after, `ae3e6998…`) | **408 tests: 394 passed, 13 failed, 1 skipped.** The 13 are exactly the known baseline: 11 `music-discovery`, `editor-mode-zoom:178`, `toolbar-menu-columns:59`. The skip is `boards.spec.ts:373`. No new failures. Both intermittent tests passed in this run, which is not a resolution. |
| Production build | succeeded. The development share flag, `__presentation`, `startProjectionHere`, `arrangeForDiagnostic` and `establishesComposition` are absent from the bundle. `isCompositionProtected` and `releasesComposition` are present, as production code. |
| Versions | tldraw 3.15.6; IndexedDB 3; archive format 3; recovery version 1. No dependency, lockfile, transport or storage change. Export and duplication defaults unchanged. |
| Generated screenshots | `docs/screenshots` restored after every run |

**Test inventory:** 390 → **408** browser tests (+18).

| Spec | Added |
|---|---|
| `composition-protection` | +14: compatibility 1, sequences 5, recurrence 7, native 1 |
| `multi-tab-persistence` | +3 |
| `presentation-integration` | +1 |

- **Changed expectation:** one. The Step 3 nested test no longer asserts that Hide is refused (H).
- **Removed or weakened:** none.

**Before/after evidence:**

| Correction | Before | After |
|---|---|---|
| A → B → A | 5 recurrence tests failed (C.4) | pass |
| Nested Hide | the old test asserted the refusal | the new test asserts hide and show |
| Arrangement protection | shown only with the temporary patch, restored afterwards (K.2) | — |

## M. Decisions made without explicit guidance

1. **Music-choice tokens (C.4).**
   - **Why:** the A → B → A defect needed history-safe intent.
   - **Selected:** a runtime token per record, carried by the existing tracker.
   - **Alternatives:**
     - a persisted intent counter, which is new persisted state;
     - stamping the restore rectangles, which would mutate historical objects.
   - **Consequence:** none for users beyond the fix; no persistence change.
   - **Approval:** not required (implements the approved semantics in §13).
2. **Nested Hide scope (H).**
   - **Selected:** Hide and Show allowed for grouped panels unless full screen or the group is locked. Focus view under a grouped Hide stays.
   - **Alternative:** allow only panels with no presentation at all.
   - **Consequence:** grouped panels can be hidden from their menu.
   - **Approval:** recommended confirmation.
3. **Not correcting the toolbar.** It contradicts the explicit one-row design. A product decision is needed (I).
4. **Not rewriting Music-discovery tests.** They test removed product behaviour; a rewrite is a test-design task for the Embed flow (I).
5. **Not correcting tab-closure loss.** It would require a different persistence write (blind put or local cache) that breaks metadata preservation (G).
6. **Arrangement protection interface:**
   - **Proposed:** a `establishesComposition` field on the ready plan.
   - **Shown** by a temporary patch only; not in production, so no partial preset feature lands.
   - **Approval:** required in the Stage 2 specification.

## N. Readiness decision

1. **Step 6C technical completion: complete.** All workstreams were executed. Two bounded corrections were made with permanent tests, and the rest is documented with evidence.
2. **Readiness to begin Stage 2: ready.** No material blocker remains. The protection recurrence defect is corrected. History, publication, classification, persistence and portability support a grouped arrangement.
3. **Readiness to merge into main and deploy: conditional.** Outstanding gates:
   - deployed-preview sharing (J);
   - real logged-in playback (D.3);
   - real browser zoom and OS scaling (E);
   - the Music-discovery coverage gap;
   - the toolbar and Editor decisions (I), if those surfaces are in the release.

### Readiness matrix

| Requirement | Status | Evidence | Remaining work | Blocks Stage 2? | Blocks deployment? |
|---|---|---|---|---|---|
| Step 6B baseline | verified | git, versions | — | no | no |
| Metadata identity and history | verified | Browser (compat, A–E) | re-run before any tldraw upgrade | no | no |
| A → B → A recurrence | **corrected** | Browser (7 tests) | — | no | no |
| Policy B intact | verified | Browser (36), full suite | — | no | no |
| Native gestures | verified | Browser | — | no | no |
| Browser geometry and DPR | verified | Diag | real browser zoom and OS scaling (manual) | no | recommended |
| Real playback | **unverified** | Real embed (load, controls, continuity by element identity) | manual procedure D.3 | no | **yes** |
| Tab closure and navigation | assessed; limitation | Diag, IDB | — | no | no (documented) |
| Multiple tabs | coherent; last-writer-wins | Browser | — | no | no |
| Nested Hide | **corrected** | Browser, Unit | confirm scope (M.2) | no | no |
| Baseline failures | dispositioned | I | Music-discovery rewrite; toolbar and Editor decisions | no | partly |
| Deployed preview | **unverified** | J | authorised preview test | no | **yes** |
| Arrangement readiness | verified | Diag | Stage 2 implementation | no | n/a |

## Stage 2 handoff

**Reuse:**

| Area | What to use |
|---|---|
| Authoritative state | tldraw records |
| Facts | restoration facts in the page meta |
| Publication | `preparePresentation`/`publishPresentation`, mode `arrangement` (rejects rotated or grouped geometry and keeps minimums) |
| Classification | `carryMarks`, `composedRef`, `handSizedRef`, music-choice tokens |
| Persistence | atomic save, unchanged |
| Sharing | unchanged |

**Interfaces and pure functions:**

- `readRestorablePanels`, `readPresentationRestoration`, `withoutStaleEntries`, `resolveOrdinaryGeometry`, `restorationMetaValue`;
- `CommandPlan` and `runPresentationCommand`, which a preset should run through so marks are carried;
- `getCanonicalPanelLayout`, for reference.

**History and publication:**

- one prepared publication;
- prepare again immediately before publishing;
- nothing inside an active gesture (`busy`);
- no sequential toggles.

**Composition protection:**

- add `establishesComposition` (or equivalent) to the ready plan and mark the named Music records after `published`;
- **never** hand-mark arranged geometry;
- Show search, Restore default and Reset already release.

**Persistence:** nothing new; the arrangement is a document-plus-facts change.

**Matching and visibility:**

- matching follows the supplementary assessment §D: explicit, then a single candidate, then a choice; hidden instances count;
- pass explicit panel ids to the plan;
- participants shown and unlocked; nonparticipants hidden by visibility only (grouped ones too, per H).

**Camera and anchoring:**

- camera unchanged;
- anchor on the visible matched subset's **ordinary** rectangles, else all matched;
- corresponding target subset;
- Fit as a separate command.

**Unsupported inputs** (reject before mutation):

- rotated or grouped participants;
- a participant in a locked group;
- malformed facts (offer Reset);
- a resizing focus view without memory (`missing`).

**Product decisions remaining:**

1. **Missing memory.** What to do when a participant's focus memory is missing: use its current rectangle as ordinary, or refuse.
2. **Non-resizing focus.** Whether to clear a non-resizing focus flag (the diagnostic cleared it).
3. **Rotated and grouped participants:** confirm rejection.
4. **Matching UI and ambiguity copy.**
5. **The eight catalogue rectangles** (authoring).

**Recommended first phase:** a pure planner, `planArrangement(inputs, assignment, definition)`, returning a `CommandPlan`, with unit tests on the K.1 board. Then the `establishesComposition` carry and one browser test equal to K.1 and K.2. The catalogue, picker and UI come after.
