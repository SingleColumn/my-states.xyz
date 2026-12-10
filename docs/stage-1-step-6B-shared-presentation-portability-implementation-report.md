# Stage 1, Step 6B: composition-preserving board sharing, implementation report

Status: **implemented, verified and committed as the Step 6B checkpoint** (section R). Not pushed, merged or deployed.

> **Section R (final Policy B corrections and pre-commit verification), at the very end, supersedes earlier passages where they differ,** including parts of section Q: the protection of remembered rectangles set by hand, Show search, Restore default size and Reset layout, changes of music beneath a presentation, full screen's own rectangle, the verification results and the readiness statement. Passages R supersedes are marked **[Superseded — see R]**.

> **Section Q (Policy B), at the end, is authoritative.** It supersedes the unresolved P5/P10 decision (section I), the gated activation, and the earlier verification results (section M). Policy B is implemented, its acceptance gate is met with Spotify's real player, and composition-preserving sharing is **switched on** in this worktree: `SHARE_AS_COMPOSED_APPROVED = true`. Passages that Q supersedes are marked **[Superseded — see Q]**.

**[Superseded — see Q]** Final sharing activation awaits the P5/P10 decision (section I).

- The composition-preserving path is complete and tested.
- **[Superseded — see Q]** It is off in production builds: `SHARE_AS_COMPOSED_APPROVED = false` in `src/shareActivation.ts`.
- **[Superseded — see Q]** With it off, Share still sends boards as saved, as before Step 6B.

**Evidence labels:**

- **Source:** code inspection.
- **Unit:** permanent Vitest.
- **Browser:** permanent Playwright, Chromium.
- **Round trip:** an archive created by the real Share dialog (upload captured from the stubbed PUT) and received through the real `/share/<id>` route (download stubbed).
- **IDB:** the stored IndexedDB record read back.
- **Real player:** Spotify's real embedded player, loaded from `open.spotify.com` (no login; previews only; nothing played).
- **Diagnostic:** temporary, in `docs/diagnostics/step6b/`.
- **Inference / Unverified:** as named.

---

## A. Executive summary

**Implemented:**

- **Phase 0, the provenance fix.** A hand-set rectangle beneath focus view kept its "set by hand" mark when full screen was entered on top, because a command re-creates every restore entry. The mark now follows its rectangle.
  - The two regression tests failed on the committed code and pass now.
- **Phase 1, the portable presentation.** An optional manifest field, `presentation` (version 1), with:
  - a strict parser that degrades per panel;
  - a pure remap through the importer's real `panelIdMap`.
- **Phase 2, the sender side.** A `'composition'` archive mode that reads only the stored record:
  - the document and its recovery, an atomic pair since Step 5;
  - the framing, worked out from that record's own camera and the live usable viewport.
  - The sender is told when presentation cannot all travel.
- **Phase 3, the recipient side.** The presentation is remapped, validated against the new document, and written as the new board's recovery **in the existing import transaction**. The board opens through the unchanged Step 5 hydration.
- **Phase 4, the first view.** The sender's region is fitted uniformly into the recipient's usable viewport, and the resulting camera is **saved with the board in the import transaction**. It is therefore applied exactly once, with no marker:
  - a failed first open retries with it;
  - reopening the same link opens the recipient's own copy.
- **Phase 5, real Spotify player measurements** (section I).
- **Phase 6, the switch-over:** implemented behind the gate.

**Decisions realised:**

| Decision | Realised |
|---|---|
| P1 | composition plus portable presentation |
| P2 | all focus views preserved |
| P3 | the put-away search preserved |
| P4 | sizing transferred, after Phase 0 |
| P6 | full-screen intent preserved, with S recomputed for the recipient |
| P7 | the sender's region framed |
| P8 | an optional field, format version 3 kept |
| P9 | per-panel degradation, with notices on both sides |
| P11 | export and duplication unchanged |
| P12 | a storage-independent representation; the identity map works |

**P5 and P10 are not resolved:**

- With the real player, a **player-fitted Music height changes** when the recipient's first view is at a different zoom. It changed by +14% to +32% for focus view and −7% to −16% for a put-away search, changing Music's proportions and its bottom alignment with its neighbours by up to 52 Canvas units.
- No clipping occurred.
- At the same viewport, nothing changes. A hand-set Music size never changes.

Under the gate in the specification, activation stops here for approval.

**Ready to commit:** yes, as an implementation with activation gated. Not ready to deploy as composition-preserving sharing until P5/P10 are decided.

---

## B. Repository and scope

| Item | Value |
|---|---|
| Branch / worktree | `feature/canvas-layout-presets`, `C:\local-dev\my-states-canvas-layout-presets` |
| Starting and current HEAD | `99073870e967f531dd9b7bd4eecfc3f4f593b246` (Step 5B; Steps 1–4B are ancestors; section Q verified) |
| Production source after 6A | unchanged (verified before starting) |
| tldraw | 3.15.6 |
| Dependencies and lockfile | unchanged |
| IndexedDB version | 3 |
| Archive `formatVersion` | 3, plus the optional `presentation` manifest field (an intentional extension) |
| Original worktree | not touched |

**Production files changed:**

- `src/App.tsx`: Phase 0 carry; framing registration.
- `src/AppState.tsx`: share and import wiring; notices.
- `src/boardArchive.ts`: composition mode; manifest field; import parse.
- `src/storage.ts`: remap, validate and recovery inside the import transaction; initial camera.
- `src/boardState.ts`: `registerCanvasFraming`.
- `src/boardSharing.ts`: the receive result carries the notice.
- `src/BoardShareDialog.tsx` and `src/BoardShareReceiver.tsx`: notices.
- `src/presentationRecovery.ts`: types, parser, remap, capture.
- `src/shareActivation.ts` (new): the gate.

**Tests:**

- `src/presentationRecovery.test.ts`: +10.
- `src/sharedPresentation.test.ts` (new): 10.
- `browser-tests/lifecycle-safety.spec.ts`: +4 (Phase 0).
- `browser-tests/shared-presentation.spec.ts` (new): 14.

**Diagnostics** (untracked, new): `docs/diagnostics/step6b/`:

- `playwright.config.ts`, `vitest.config.ts`;
- `player-probe.diag.ts`, `player.diag.ts` (real player);
- `make-archive.diag.test.ts`;
- `olderImporter.diag.test.ts.txt`: the test run in an extract of `9907387`;
- `logs/player.log`.

Earlier reports and diagnostics are preserved, untracked.

---

## C. Provenance correction (Phase 0)

**Reproduced** (Browser, on the committed code; test "put away, set by hand (api / native), focus, full screen…"):

| Point in the sequence | Captured provenance |
|---|---|
| After "set by hand" | `current` |
| After focus | `focusRestore: true` |
| After full screen | **`null`** (both the API and native-resize variants failed at this assertion) |

What was lost was the *classification*, not the rectangle: the focus restore rectangle itself was intact.

**Cause** (Source):

- `readCommandInputs` reads the facts through `parseRestorationState`, which builds new objects. A command that publishes facts therefore publishes *every* restore entry as a new object, including ones it did not change.
- `carryHandSizes` only copied marks onto entries created for a *hand-set record* or *given back* to one. The re-created focus entry, now a different object, lost its mark.

**Correction** (`App.tsx` `carryHandSizes`, about 20 lines):

- Before the existing per-shape logic, every restore slot in the published meta is compared with the same slot in the meta before the command. A slot is a kind of entry for one panel: `full-screen:<panelId>` or `focus:<panelId>`.
- A new object in a slot whose predecessor was marked, **and that holds exactly the same rectangle** (x, y, w, h, rotation), is marked too.
- This follows the logical rectangle. It infers nothing from heights, marks nothing never marked, and leaves fitted geometry alone.

**After the fix** (Browser, `lifecycle-safety.spec.ts`, "sizes set by hand beneath more than one presentation", 4 tests):

- **The full sequence** (API resize and native handle):
  1. focus, then full screen; `focusRestore` captured;
  2. switch boards and back; reload;
  3. exit full screen → F; exit focus → M, exactly, with the search still put away;
  4. undo, redo; `current` captured; reload → M;
  5. zoom 0.7 → M kept;
  6. Show search → max(M, 720).
- **Directly beneath full screen**, with another panel's command in between: `fullScreenRestore` kept.
- **Fitted geometry** beneath the same treatments: never marked.

---

## D. Portable presentation representation (Phase 1)

```ts
// src/presentationRecovery.ts
export const PORTABLE_PRESENTATION_VERSION = 1
export interface PortableFraming { region: { x: number; y: number; w: number; h: number } }
export interface PortablePresentation {
  version: typeof PORTABLE_PRESENTATION_VERSION
  facts: PresentationRestorationState                 // existing type, archive panel ids
  sizing?: Record<string, PanelProvenance>            // existing type: the classification only
  framing?: PortableFraming                           // sender's usable viewport, Canvas units
}
export type PortablePresentationRead =
  | { status: 'absent' }
  | { status: 'valid'; presentation: PortablePresentation; problems: PortableProblem[] }
  | { status: 'malformed' }
  | { status: 'unsupported-version'; version: unknown }
export type PortableProblem =
  | { kind: 'panel'; panelId: string } | { kind: 'sizing'; panelId: string }
  | { kind: 'framing' } | { kind: 'unmapped'; panelId: string }
export function parsePortablePresentation(value: unknown): PortablePresentationRead
export function remapPortablePresentation(p: PortablePresentation, panelIdMap: ReadonlyMap<string, string>): RemappedPresentation
export function captureSharedPresentation(document, stored: StoredRecoveryRead, framing?): SharedPresentationCapture
```

**Excluded:** history, live records, the WeakSet runtime, pending requests and selection sequences, player and toolbar measurements, browser zoom and DPR, playback, the sender's board identity, safety state, and unsupported local recovery bytes.

**The local recovery is not copied:** `captureSharedPresentation` builds the value from validated facts, provenance and framing.

**Parsing** (Unit):

- **Strict structure:** only `version`, `facts`, `sizing` and `framing` at the top; only `fullScreen`, `focus` and `searchCollapse` in `facts`.
- **Version:** exactly 1. A higher number is unsupported; anything else is malformed.
- **Panel keys:** they must match the archive's safe-id pattern **and** must not be inherited object names (`__proto__`, `constructor`, `prototype`, …).
- **Rectangles:** finite, with positive width and height.
- **Per-panel failure:** a panel with one unreadable layer loses **all** its entries. A bad sizing entry, or a bad framing, drops only itself. A final strict `parseRestorationState` check follows.
- **Framing bounds:** the region is the usable viewport divided by the zoom. The app's smallest zoom is 0.1 (tldraw's first zoom step), so even a 10,000-pixel window gives 100,000 units. The bounds are therefore `w, h ≤ 1,000,000` and `|x|, |y| ≤ 10,000,000`.
- **Purity:** the input is never mutated (tested).

**Remapping** (Unit):

- Every `fullScreen`, `focus`, `searchCollapse` and sizing reference goes through the given map. An entry with no destination is **dropped and reported**, never moved to another panel.
- Two panels of the same type are kept apart.
- The identity map reproduces the input, as a future server copy would need.
- The output is a copy.

---

## E. Sender capture and projection (Phase 2)

**Archive modes:**

| Mode | Used by | Behaviour |
|---|---|---|
| `'as-saved'` | default; sharing while gated | unchanged |
| `'ordinary'` | export, duplication | unchanged |
| `'composition'` | sharing, when enabled | see below |

**Composition mode:**

- `prepareShareArchive` runs inside `boardCore.operation.run` (input paused), after flushing notes and the board.
- `buildBoardContent` then reads **one stored record**. Since Step 5 its document and `local.presentationRecovery` were written in one put.
  - A board saved before Step 5 uses the browser's old memory, read-only.
- The framing is computed from **that record's camera**, by `registerCanvasFraming().regionFor(camera)` in `App.tsx`:
  - the live usable viewport (the same chrome-aware insets as `fitBoundsInUsableViewport`);
  - mapped through the inverse of tldraw's `screen = (page + camera) × zoom`, relative to the viewport.
- The document, facts and camera therefore come from the same capture. Only the viewport size is measured at share time.

**Capture race (Inference):** a window resize between the flush and the read is the only remaining gap. A full-screen refit caused by it would save a newer record, and the framing would still be derived from whichever record was read. That is consistent, but measured against the newer viewport. Acceptable and documented.

**Full-screen representation: Alternative A.**

- The manifest's panels and canvas carry the sender's current geometry, **including the full-screen rectangle S**.
- `presentation.facts.fullScreen` carries the intent plus R.
- A compatible recipient's existing full-screen maintenance recomputes S for its own window.
- An older recipient gets S as an oversized ordinary panel, as today.
- Chosen because it is the smallest extension of the proven prototype. One implementation serves local and shared boards.

**The source board is untouched** (Browser, the nested test): before and after sharing, the source panels, facts, active panel, `canUndo`/`canRedo`, camera, selection, and the stored document and recovery are all equal.

**Sender-side degradation:**

| Condition | Result |
|---|---|
| A panel in a presentation with nothing to undo it | the sender is told ("Some of the way this board is shown could not be included in the link…") |
| A held, unsupported-version board | no `presentation` field; the sender is told |
| Any unreadable recovery | the same as a held board |

- The compatibility hold is **not** released to share, and the stored record is untouched (Browser).
- An unsafe canvas cannot save, so a share sends the **last coherent stored record**, never live unverifiable state (Source).

---

## F. Recipient import and atomic recovery (Phase 3)

**In `importBoardContentAtomic`** (`storage.ts`), after `enforceSingletonPanels` builds `panelIdMap` and `makeBoard` builds the document:

1. `remapPortablePresentation(content.presentation, panelIdMap)` runs with **the real map**.
2. `validateRecoveryForPanels(remapped.recovery, restorablePanelsOfDocument(record.document))` runs: the existing per-panel validation, including fitted-height allowances.
3. `record.local.presentationRecovery` is set before the existing `boards` put, **in the same transaction** as the theme, share mapping, notes and assets.
4. The outcome is `'none'`, `'complete'` or `'partial'`.

**Singletons:** facts for a panel dropped by singleton enforcement are unmapped, so they are dropped and reported `'partial'` (Unit).

**Durable evidence** (Unit and IDB; Browser and IDB):

- The record's `local.presentationRecovery` equals the sender's, with every source panel id replaced by the new one.
- Receiving the same archive again under another share gives another board, with its own ids and its own remapped recovery.
- **Failure:** with every put refused, the import throws, leaving no new board, no share mapping and no recovery behind (Unit). This is the existing transaction contract.
- **Mutation checks** (Diagnostic, restored):

| Mutation | Unit tests failing |
|---|---|
| No remapping | 3 |
| Recovery not written with the board | 3 |
| Framed camera not written | 1 |

---

## G. Hydration and recipient editing

- **Hydration:** the received board opens through the unchanged `restoreCanvas`: load, validate, initialise facts, re-associate provenance (Step 5 `reassociateHandSizes`), camera, `clearHistory`.
- **History** (Browser): `canUndo` and `canRedo` are false at open.
- **The nested test** (`shared-presentation.spec.ts`), received at 1280×720:
  1. full screen fills the recipient's window;
  2. exit full screen → F exactly;
  3. exit focus → M exactly, with the search still put away;
  4. undo → focus again; redo → M;
  5. `current` provenance is saved;
  6. reload → M;
  7. zoom 0.7 → M kept;
  8. Show search → max(M, 720).
- **Board switching and reload:** survive (framing test; Step 5 mechanisms).

---

## H. Framing and full-screen adaptation (Phase 4)

**Camera calculation:** `registerCanvasFraming().cameraFor(framing)` runs `calculateFitCamera(region, viewport, getChromeAwareInsets(chromeBottom, viewport), minZoom, maxZoom)`:

- uniform scale, centred in the usable area, clamped to tldraw's zoom steps × base zoom;
- the same insets as the sender, so **the same window gives back the sender's own camera** (Browser: equal to 9 decimal places).

**When the region cannot fit:** if the zoom limits prevent it (a region larger than the usable area at minimum zoom), the region is centred but not wholly visible. That would need a region more than 10× the window: Inference, not reproduced.

**Lifecycle:**

- The camera is computed at import, while the canvas is mounted behind the receiving dialog. It is written as `record.camera` **in the import transaction**.
- There is no marker:
  - **reload, board switching and reopening the link** use the board's own saved camera, and therefore the recipient's latest;
  - a **failed first open** leaves the board, its recovery and that camera durable, and the next opening shows them (Browser, with a failure injected into the received board's load);
  - **without a measurable view**, the sender's camera stays.

**Results** (Browser, `shared-presentation.spec.ts`, whole-board and deliberately zoomed-in views, at 1440×900, 1280×720, 900×900, 680×630 and 1920×1080):

- The Canvas rectangles of every panel are identical to the sender's.
- One scale for all panels (equal to 6 decimals).
- The sender's region lies within the recipient's usable area below the toolbar.
- Not an undo step.

**Aspect ratios:** when they differ, extra Canvas around the region is visible. This is **not** a letterbox: panels in that extra space are shown, and hidden panels stay hidden.

**Full screen** (Browser, Writing, Images and Music, received at 1280×720):

- opens active, filling the recipient's window;
- `canUndo` is false;
- exit gives R exactly.

**Order:** the camera is part of the record, so `restoreCanvas` sets it before maintenance can run, and the full-screen refit uses the final camera. There is no intermediate geometry write.

**Not restored:** a camera from before full screen was never captured, so it is not invented. Exiting gives the underlying rectangles. The camera stays as framed.

**Idempotent receiving** (Browser):

1. received at 900×900;
2. the recipient moves the camera and a panel; then reload, switch away and back, and reopen the same link;
3. result: the same board, the recipient's camera and edits, one share mapping.

**Screenshots:** the equivalent framing screenshots are in `docs/diagnostics/step6a/screens/` (the same mechanism, from the 6A prototype).

---

## I. Music fitting and P5/P10 (Phase 5)

> **[Superseded — see Q]** P5/P10 were decided for Policy B, which is implemented and verified in section Q. The measurements below remain the Policy A baseline.

**Access:**

- Spotify's real embedded player loads in this environment: `open.spotify.com/embed/iframe-api/v1`, then `open.spotify.com/embed/track/…`. No login, previews only, no credentials changed.
- **Readiness** was taken as the player's own document having loaded (its frame is present), plus 6 seconds.
- **Not established:** actual playback, a logged-in player, and resource switching while playing.

**Measurements** (Real player, `player.diag.ts`). Each case was shared through the real dialog from 1440×900 and received at three viewports:

| Case | Sender | Sender's own reload | 1440×900 | 1280×720 (z 0.755) | 900×900 (z 0.595) |
|---|---|---|---|---|---|
| Music focus, fitted | 520 × **163** (player 80 px) | 163 | 163 | **186** (+14%) | **215** (+32%) |
| Search put away, fitted | 460 × **320** (player 152 px) | 320 | 320 | **268** (−16%), player 80 px | **297** (−7%), player 80 px |
| Put away, set by hand | 460 × 380 | 380 | 380 | 380 | 380 |
| Put away under Images, beside Writing (bottom 20 below Writing's) | 320 | 320 | 320 | 268: bottom **32 above** Writing's | 297: bottom 3 below |

The heights were the same immediately after import, after the player loaded, and after settling.

**Cause:**

- The recipient's first view is at another zoom (framing). Spotify's embed chooses its layout from its *screen* height: 152 px at the sender's zoom, an 80 px compact layout at the smaller zooms.
- Step 4B fitting then refits the Music panel to the player, in Canvas units at the new zoom.
- The sender reopening their own board at the same zoom sees no change. The sender zooming their own board to 0.755 would see the same refit: existing local behaviour, triggered here by framing.
- The 6A fallback-card drift (210 → 160 at the same viewport) **does not occur** with the real player.

**Usability:** no clipping in any case (`clippedBy` 0).

**Composition:**

- Music's height relative to its neighbours changes, by −16% to +32%.
- Bottom alignment changes by up to 52 Canvas units (put-away case, 1280×720).
- Positions and widths do not change.
- Hand-set sizes are protected.

**Recommendation and gate status:**

- These are material changes to deliberate composition, so the decision gate **is not satisfied** and activation is gated off.
- The smallest alternative to consider is **Policy B**: keep the imported fitted height until the recipient's first action on that panel or on its music. That needs a new, local, non-portable "imported, not yet refitted" state, which is distinct from hand-sizing and requires approval.
- Policy A (today's fitting) remains a defensible choice: the player stays usable and the change is Spotify's own layout switch.
- **Decision required: A or B.** If A is chosen, activation is a one-line change (`SHARE_AS_COMPOSED_APPROVED = true`).

**Manual verification, if desired:**

1. Use a logged-in Spotify session.
2. Share a board with put-away Music from a 1440×900 window.
3. Open it at 1280×720.
4. Compare the Music panel's bottom edge with its neighbours, and play a track to confirm the compact layout is usable.

---

## J. Archive and sharing compatibility

**Field:** `manifest.presentation`, optional, `version: 1`, at `formatVersion: 3`. No new file.

**Evidence:**

- **Server preflight:** the committed `validateTrialArchive` accepts the composition archive. Unit test: "carries its panels as they are…". The server is unchanged.
- **Older recipient:**
  - The importer of the committed Step 5B tree (`9907387`), extracted with `git archive` into a disposable directory, imports the composition archive.
  - It ignores `presentation` and creates empty recovery.
  - It keeps the sender's camera.
  - It gets the Writing panel at the sender's full-screen size (−737, −397, 1493, 897) as an **ordinary oversized panel**.
  - This is **parsing compatibility, not semantic compatibility.**
- **Existing archives and links** without the field import exactly as before: `'none'`, empty recovery, the sender's camera (Unit).
- **Deployed service:** **not verified**. Only repository code was tested; nothing was uploaded.
- **Required future preview test:** on a preview deployment, create a share from a build with activation on, receive it in a second browser, and confirm the server accepts it and the recipient restores the presentation.
- **Production configuration today:** with the gate off, links carry no `presentation` (Browser test "until it is approved…").

---

## K. Degraded presentation handling

| Condition | Result | Evidence |
|---|---|---|
| Missing focus memory on the sender | Shared as it looks; sender told; recipient sees focus with nothing invented | Browser |
| Unreadable or newer `presentation` | Board imported as it looks, empty recovery; recipient told ("Some of the way this board was shown could not be carried over…") | Unit |
| Unreadable framing | Every fact kept; sender's camera kept; recipient told | Unit, Browser |
| Facts that do not fit their panel | That panel's entries dropped; others kept; told | Unit |
| Facts for a dropped singleton | Dropped, never reassigned; told | Unit |
| Held, unsupported source | No presentation sent; sender told | Browser |
| Invalid board content | Still refused by the existing rules | Unit |

Remaining limitation: a board saved before Step 5 with focus view or a put-away search has no remembered rectangle, so it is shared as it looks.

---

## L. Export, duplication and future storage

- **Export and duplication: unchanged.** Ordinary by default; `projectOrdinaryDocument` is kept, and neither emits `presentation` (Unit).
- **Reuse later:** `exportBoardArchive({ presentation: 'composition' })` or `buildBoardContent` in that mode, followed by the existing import, would give composition-preserving export or duplication. There is no user selector.
- **Identity:** `remapPortablePresentation` takes any map. Copies and shares use the importer's map; a future server copy of the same board would use the identity map (Unit).
- **Representation:** storage-independent. Plain values only; no IndexedDB, WeakSet, React or editor objects.
- **Future remote revisions:** with Alternative A, S is in the composition, so a window resize while full screen would change a stored copy. A remote design should store R plus the full-screen intent instead. That is not needed by sharing and **not implemented**, and revision invariance is **not claimed**.
- **Layout presets:** a preset writes ordinary geometry and visibility, which travel unchanged. No preset state is needed.

---

## M. Verification

> **[Superseded — see Q.11]** The final results, for the activated Policy B implementation, are in Q.11.

### Final results (for the code in this working tree)

| Check | Result |
|---|---|
| TypeScript, `tsc -b --force` (app, API, browser tests) | clean |
| Vitest | **83 files, 804 tests passed** (784 + 10 portable + 10 shared) |
| Script tests | 13 passed |
| New browser tests | `shared-presentation.spec.ts` 14/14; Phase 0 4/4 |
| Full Chromium suite (20.3 min; production source checksummed before and after: unchanged) | **368 tests: 354 passed, 13 failed, 1 skipped.** The 13 are exactly the Step 5B baseline: 11 `music-discovery`, `editor-mode-zoom:178` and `toolbar-menu-columns:59`. No new failures. The intermittent images-collection and notes-picture tests passed this run (not counted as resolved). |
| Production build | succeeded. The development share flag, `__presentation`, `startProjectionHere` and the 6A prototype helpers are absent from the bundle. The `'composition'` share branch is present but unreachable (`shareAsComposed()` is false in production). DB 3, archive 3, dependencies unchanged. |

**Which paths the results cover:**

- **Active in production:** as-saved sharing; the Phase 0 fix; the new importer (it reads `presentation` when present); framing at import (only when a `presentation` with framing is received).
- **Implemented but gated:** sending `presentation` from Share.
- **Exercised with the gate on:** the composition tests in `shared-presentation.spec.ts`, which set the development flag.

### Test inventory

| Item | Count |
|---|---|
| Step 5B browser total | 350 |
| Phase 0 | +4 |
| `shared-presentation.spec.ts` | +14 |
| **Now** | **368** (`playwright test --list`) |
| Unit | +20 (see B) |
| Removed or weakened | none |
| Existing sharing tests modified | none (old-archive coverage untouched) |

### Mutation evidence

- **Phase 0:** two tests failed on the committed code and pass with the fix.
- **Import:** the three mutations in F.
- **Not mutation-tested:** framing in the browser (covered by the unit camera mutation), and idempotent reopening (asserted directly).

### Evidence by requirement

| Requirement | Evidence |
|---|---|
| Provenance fix | Browser (before and after) |
| Exact remapping | Unit (mutation-checked), Browser plus IDB |
| Atomic recovery | Unit plus IDB (mutation-checked); failure Unit |
| Hydration and history | Browser |
| Full screen | Browser (3 types × 1280×720) |
| Framing | Browser (5 viewports × 2 framings) |
| One-time framing and reopen | Browser |
| Failed first open | Browser |
| Degradation | Unit and Browser |
| Older importer | Diagnostic against `9907387` |
| Server preflight | Unit |
| Deployed server | Unverified |
| Real player | Diagnostic |
| Playback | Unverified |

---

## N. Deviations and remaining decisions

- **Full screen:** Alternative A, as preferred.
- **Framing lifecycle:** the camera is written in the import transaction, so no one-time marker exists.
- **Gate:** `src/shareActivation.ts`, plus a development-only flag for tests. This is new but tiny, and was required by the P5 gate.
- **Sender notice:** one generic message covers both missing memory and an unreadable recovery.
- **Recipient notice:** shown in the "Shared board" dialog.
- **Departures from Step 6A:** none in substance. 6A's "the document unchanged, S not sent" inconsistency is resolved as Alternative A: **S is in the archive.**
- **Unsatisfied criterion:** #38. The final Music fitting policy remains **conditional**, and activation is gated. **[Superseded — see Q.12]** Satisfied by Policy B.
- **Blockers:** none technical.

---

## O. Remaining general Step 6 inputs

- **Real Spotify:** playback and continuity (playback not exercised; logged-in player untested).
- **Not tested:** browser zoom (not emulable here), true DPR scaling, tab-close persistence, multi-tab behaviour.
- **Remaining native interactions.**
- **Nested-panel Hide restriction.**
- **Intermittent tests:** images collection, notes picture.
- **Deployed share compatibility:** the preview test in J.
- **P5/P10 decision**, then activation.
- **Layout-preset readiness:** no obstacle from sharing.

---

## P. Final recommendation

**[Superseded — see Q.12]** Step 6B implemented, but final sharing activation awaits the P5/P10 decision.

Everything else is complete and verified. Choosing Policy A means activating with the one-line gate change. Choosing Policy B means a small follow-up for the "imported, not yet refitted" state before activation. **(Policy B was chosen and implemented: section Q.)**

---

## Final ownership matrix

**Proposed** marks the new transfer representation. It is never an authority over an open board.

| Information | Sender live owner | Shared archive | Recipient initial state | Recipient durable local owner |
|---|---|---|---|---|
| Ordinary geometry | facts in the page meta | `presentation.facts` restore rectangles (**new**) | facts in the page meta | `local.presentationRecovery` |
| Current composition | shape records | `canvas.panels` (existing) | shape records | `document` |
| Focus property | `focusView` | `panels[].focusView` (existing) | shape | `document` |
| Full-screen intent | `meta.fullScreen` | `presentation.facts.fullScreen` (**new**) | the meta | recovery |
| Full-screen rectangle S | shape (maintained) | `canvas.panels` (Alternative A; an older app's fallback) | recomputed by maintenance | `document` |
| Full-screen restore rectangle | the meta | **new**, remapped | the meta | recovery |
| Focus restore rectangle | the meta | **new** | the meta | recovery |
| Search-collapse state | `meta.searchCollapse` | **new** | the meta | recovery |
| Search restore height | the meta | **new** | the meta | recovery |
| Current "set by hand" classification | WeakSet | `presentation.sizing.current` (**new**) | re-associated on open | `recovery.provenance` |
| Remembered-rectangle classification | WeakSet | `sizing.focusRestore` / `fullScreenRestore` (**new**) | re-associated | `recovery.provenance` |
| Fitted Music geometry | shape (maintained) | as current geometry | refitted at the recipient's zoom (P5 open) | `document` |
| Initial framing | camera plus usable viewport | `presentation.framing.region` (**new**) | camera from a uniform fit, saved at import | record `camera` |
| Camera | editor | `canvas.camera` (existing; fallback) | from the framing | record `camera` |
| Player measurements | runtime | — | runtime | — |
| Writing content | notes store | `notes/*.md` | notes store | notes store |
| Assets | assets store | `images/*` | assets store | assets store |
| History | tldraw | — | empty | — |
| Pending requests | `selectionRef` | — | — | — |

---

## Final architecture questions

1. **What is transferred?** When activated: the board as saved (S included) plus `presentation`: facts, sizing and framing. While gated: as saved only.
2. **Unchanged facts?** Every rectangle and height value.
3. **Remapped?** Every panel reference in the facts and sizing.
4. **Adapted?** S (maintenance), fitted Music heights (P5 open), and the camera (framing).
5. **Is S in the archive?** Yes (Alternative A).
6. **How is full-screen intent established?** The remapped `fullScreen` fact is hydrated by Step 5, and maintenance refits.
7. **The underlying chain?** The remapped facts, validated per panel.
8. **Provenance?** `sizing`, re-associated on open (after the Phase 0 fix).
9. **Coherent capture?** One stored record (document plus recovery), with framing from its own camera.
10. **The sender's region?** `framing.region` in Canvas units, the usable area below the toolbar.
11. **The recipient camera?** A uniform chrome-aware fit within zoom limits.
12. **Framing once?** The camera is written in the import transaction; later opens use the board's own camera.
13. **A failed first open?** The board, recovery and camera are durable; the next opening shows them.
14. **The same link again?** The recipient's copy, as they left it.
15. **Atomic recovery?** Written in the existing import transaction's board put.
16. **Can the recipient unwind?** Yes, exactly.
17. **Does history begin empty?** Yes.
18. **Incomplete data?** Per-panel drops, notices on both sides, nothing invented.
19. **An older app?** It imports and ignores the field, getting S as an ordinary oversized panel.
20. **Does the server need to change?** No, per the repository preflight. The deployed service is unverified.
21. **Real Spotify?** Real player measurements: no change at the same viewport; −16% to +32% at other zooms; no clipping.
22. **P5 and P10?** Not resolved; activation is gated.
23. **Export and duplication?** Unchanged.
24. **Remote storage?** The representation is reusable with the identity map. Storing R rather than S is advised.
25. **Before Stage 2:** decide P5/P10 and activate; run the preview share test; complete the general Step 6 items in O.

---

## Q. Policy B — Composition-preserving Music geometry

This section is authoritative. It supersedes the unresolved P5/P10 decision (section I), the gated activation (sections A, N, P), and the earlier verification results (section M).

### Q.1 Approved policy and design rationale

**The policy.** A received board's Music keeps the size it was composed at. The app does not refit it on its own: not for the recipient's first view, zoom, pan, window size, reload, switching boards, a remount, Editor mode, the player loading, or music playing. Only the person changing its **size** or its **music** ends that.

**Why.** With the real player, Policy A changed fitted Music heights by −16% to +32% at other zooms, and moved Music's bottom alignment with its neighbours by up to 52 Canvas units (section I). A height the app once fitted becomes part of a composition as soon as someone arranges other panels around it.

**Provenance and protection are kept apart:**

| | Manual-sizing provenance (Step 4B/5B, unchanged) | Composition protection (new) |
|---|---|---|
| Says | the person set this size by hand | this size is part of a composition the app must not change on its own |
| Set by | a resize by hand | a composition-preserving import |
| Stops | the app's fitting | the app's fitting, **and** playing music collapsing the search |
| Ended by | nothing (it is a fact about the size) | the person resizing the panel or changing its music; Restore default size; Reset layout |

**Protected:**

- each received Music panel's current rectangle;
- the remembered rectangles beneath its focus view and full screen (unless they are already marked as set by hand).

**Not protected:**

- other panel types, which the app never refits;
- the full-screen rectangle itself, which keeps following the window;
- rectangles the recipient creates by a new presentation command;
- anything on boards that were not received as composed. Local boards behave exactly as before.

**Not enforcement.** Moving, resizing, changing the music, presentation commands, undo and reset all stay free. Nothing is restored after a deliberate edit, nothing is aligned, and nothing persists beyond what the person keeps.

### Q.2 Player usability investigation (before implementing)

**Temporary diagnostic:** `docs/diagnostics/step6b/preserved.diag.ts`, using the real embed with no login. The sender's height was held on the recipient by setting it back, which renders exactly as a protected rectangle would.

| Case | Result |
|---|---|
| Put-away (320) | Held at 1280×720, 1024×700 and 900×900. The player switches to its compact 80 px layout and sits inside the panel, with 54–79 screen px to spare. Play, Save and More are visible. Nothing is clipped. |
| Composition under Images (320) | The bottom stays at 440 in every window, so alignment is exactly the sender's. Otherwise as put-away. |
| Hand-set (380) | Unchanged everywhere (control). |
| Focus (163) | **Could not be held by the resize API**, which enforces the 210 focus minimum; fitted heights may go below it. Holding 210 was usable. |

**The focus-view problem:** at lower zooms the app's own fit targets (186, 198, 215) are exactly the content heights needed. At 0.595, 163 Canvas units is about 97 screen px against a need of about 128, so the player would be cut by about 31 px. The cause is that the player is drawn **sharp**, at a fixed 80 or 152 *screen* px, so its height in Canvas units grows as zoom shrinks.

**Bounded rendering adjustment** (`SpotifyEmbedStrip.tsx` `budget`; `SpotifyPanel.tsx`):

- For a **protected** panel only, the panel measures the room its body has for the player's strip: the strip's height plus the body's spare room. That sum is the same whichever way the strip is drawn, so it never flip-flops.
- The strip is then drawn at screen size while that fits (preferring the compact 80 px strip over the 152 px one).
- Otherwise it uses the **existing non-sharp path** (`embed-sharp=0`): the compact layout at the panel's own scale.
- Trade-off: slightly softer when zoomed out, but whole, with every control inside.
- Unprotected panels are unchanged.

**Real player, final mechanism** (Q.9): no clipping and all controls visible in every case. Screenshots are in `docs/diagnostics/step6b/screens/final-*.png`.

**Remaining limitation:** at small zooms the compact player is small. That is a general small-screen limit, and zooming in brings the sharp player back (measured).

### Q.3 Selected state representation

**Alternative B, a record-associated classification,** modelled on `handSizedRef`:

```ts
// App.tsx (active owner)
const composedRef = useRef(new WeakSet<object>())   // protected Music records and remembered-rectangle objects
// presentationRecovery.ts (durable, local only)
export type CompositionProtection = PanelProvenance  // { current?: RestoreRect; focusRestore?: true; fullScreenRestore?: true }
export interface LocalPresentationRecovery { version: 1; facts; provenance?; composition?: Record<string, CompositionProtection>; unreadable? }
export function protectReceivedComposition(document, checked): Record<string, CompositionProtection>   // import derivation
```

**Why it is the smallest coherent solution:**

- **History:** tldraw's undo and redo put back the very record and restore objects that carried the mark, so protection comes back with its rectangle. There is no metadata step, and no extra history entry.
- **Propagation:** the same machinery as hand marks, now `carryMarks(prepared, marks, seen, throughMusicChange)`, shared by both sets.
- **Native gestures:** a cancelled resize puts back the original object, so its mark returns. Intermediate frames change size, so they are never carried. Nothing happens at pointer-down.
- **Alternative A** (a fact in history-aware metadata) was rejected. Native resizes do not publish metadata, so ending protection on a native resize would need a write inside tldraw's gesture, which Step 4A found unsafe.

**Lifetime:** the mark lasts for as long as the record or remembered object exists in the editor. Durably it is the `composition` map, captured with the document. Exact-rectangle validation on opening is the same rule as provenance: a check, never an inference.

### Q.4 Protection initialisation

> **[Superseded — see R]** Remembered rectangles set by hand are now protected as well, and a full-screen panel's own rectangle is not (R.2, R.7).

**Which imports:** only an archive with a valid `presentation` field (`importBoardContentAtomic`, after remap and validation).

| Archive | Result |
|---|---|
| Old archives | no protection (unchanged behaviour) |
| Malformed or unsupported presentation | no protection |
| A Music panel whose received facts were dropped | that panel gets no protection |

**Which rectangles** (`protectReceivedComposition`):

| Rectangle | Protected |
|---|---|
| Every Music panel's **current** rectangle, including one already marked as set by hand | yes. The hand mark does not stop the return-from-Spotify collapse (Q.5), so for the current rectangle the protection is **genuinely needed, not redundant**. |
| `focusRestore` and `fullScreenRestore` | yes, unless already marked as set by hand (for those, the hand mark does everything protection would) |

**Atomic:** `recovery.composition` is set before the existing `boards` put, in the same transaction as the document, facts, provenance, initial camera, notes, assets and share mapping.

**Hydration order** (`restoreCanvas`, unchanged lifecycle):

1. load;
2. validate (composition filtered like provenance);
3. initialise facts;
4. `reassociateHandSizes`, which re-attaches provenance **and** composition;
5. camera;
6. `clearHistory`.

All of this happens inside the loading run with `restoringCanvasRef` set, before maintenance can act, and `fitTargetsRef` is cleared at load. No intermediate refit is possible.

### Q.5 Protection transition matrix

> **[Superseded — see R]** The final matrix is R.8. Superseded rows: Show search (always releases, R.4), Restore default size and Reset layout (release even where the result equals a protected rectangle, R.3), Music changed or cleared beneath focus or full screen (releases what would be given back, R.5), Enter or exit full screen (S is never protected, R.7). Decisions 2 and 3 below are replaced by R.10.

| Event or operation | Current protection | Result | Manual provenance | Geometry | History | Persistence |
|---|---|---|---|---|---|---|
| Composition-preserving import | — | protected (current plus remembered) | as received | composed rectangle | none (baseline) | in the import transaction |
| Reload / board switch / reopen link | protected | kept (re-associated) | kept | unchanged | none | from the record |
| Canvas zoom, pan, window resize | protected | kept | — | **unchanged** (fit write skipped) | none | — |
| Player readiness and measurement | protected | kept | — | unchanged; player fitted to the panel (Q.2) | none | — |
| Playback (deterministic events) | protected | kept | — | unchanged | none | — |
| Return from Spotify | protected | kept | — | **collapse suppressed** | none | — |
| Selection | protected | kept | — | — | — | — |
| Move / rotate | protected | kept (same size) | — | moved | one step (tldraw) | yes |
| Hide / show / stacking | protected | kept (same size) | — | — | one step | yes |
| Artwork or metadata filled in | protected | kept (same music) | — | — | ignored | — |
| Other panel edited, with undo and redo | protected | kept | — | — | their steps | — |
| Rename / theme | protected | kept (no record change) | — | — | — | `local` kept |
| Resize by hand (API or native) | protected | **released** | hand mark | the new size | one step | yes |
| Native resize cancelled (Escape) | protected | kept (original object back) | — | unchanged | none | — |
| No-op resize | protected | kept (same size) | — | — | — | — |
| Music changed (successful) | protected | **released** | — | app fitting applies again | one step | yes |
| Same music chosen again | protected | kept | — | — | none | — |
| Failed or obsolete music request | protected | kept (no record change) | — | — | none | — |
| Clear music (command) | protected | released (music changed) | — | — | one step | yes |
| Enter focus | protected | remembered rectangle protected; the new focused rectangle not | — | planner target plus fit | one step | yes |
| Exit focus | remembered rectangle protected | the given-back rectangle protected | — | exact given-back rectangle | one step | yes |
| Put search away (new command) | protected | the new collapsed rectangle not protected (deliberate) | — | fitted | one step | yes |
| Show search | protected | kept if the size is unchanged (max rule keeps it); otherwise released (ordinary geometry is never fitted) | — | max(current, restore) | one step | yes |
| Enter or exit full screen | protected | the remembered rectangle carries it; S is not protected and keeps fitting the window | — | S recomputed; exact given back | one step | yes |
| Restore default size / Reset layout | protected | released | — | canonical | one step | yes |
| Undo / redo of any of the above | — | follows the record objects put back | follows | exact | — | saved as usual |
| Delete panel / undo delete | protected | gone / back with the record | — | — | — | saved as usual |

**Decisions made without explicit guidance:**

1. A received current rectangle is protected even when it was marked as set by hand (Q.4).
2. **Show search** that grows the panel releases protection, because ordinary, search-visible geometry is never fitted, so protection would protect nothing there.
3. In an edge case, **Restore default size** could produce a rectangle exactly equal to a protected remembered one, and the "given back" rule would then mark it. This has not been observed; it is documented.

### Q.6 Nested restoration and history

> **[Superseded — see R]** The hand-set nested chain now arrives with both remembered rectangles protected (R.2); releases that leave a record unchanged follow history through the page state's meta object (R.4).

- The mark follows each logical rectangle: the current record, the focus restore object and the full-screen restore object, separately. A command re-creates every restore entry (`parseRestorationState`); `carryMarks` follows the mark by slot and exact values. This is the same rule as the Step 6B Phase 0 fix, which is **not regressed**: all four Phase 0 tests pass.
- **Browser test** "the whole fitted chain…", received at 1280×720:
  1. stored composition `focusRestore` and `fullScreenRestore` true;
  2. exit full screen → F, protected;
  3. exit focus → C, protected, search still put away;
  4. zoom → C kept;
  5. undo → F, protected; redo → C;
  6. reload → C, protected;
  7. zoom 1.8× → C kept;
  8. Show search → max(C, restoreHeight).
- The **hand-set variant** is the existing nested test in `shared-presentation.spec.ts`, which still passes.
- **No-op and rejected operations** publish no new record, so protection is untouched.

### Q.7 Persistence and hydration

> **[Superseded — see R]** Capture now also leaves out a protected remembered rectangle composed with music the panel no longer has, and a release recorded against the current page state (R.5, R.6).

**Representation:** an optional `composition` field in recovery **version 1**, parsed strictly by the same rule as `provenance`: own keys only, `__proto__` refused, `current` an exact rectangle, flags only `true`.

**Compatibility:**

| Record or build | Behaviour |
|---|---|
| Existing version 1 records | load unchanged (absent means nothing is protected) |
| The Step 5B build | its parser refuses unknown keys, so it reads a record with `composition` as malformed: it opens the board without restoring presentation and says so. That build was **never deployed**; deployed `main` predates Step 5 and ignores `local` entirely. |
| An unsupported newer version | the existing hold, unchanged |

- **No version bump:** it would make the Step 5B build hold boards instead.
- **No IndexedDB change.**

**Capture:** `captureBoardSave` classifies the hand and composition sets in the same synchronous capture as the document and facts, as plain copies. SaveQueue is unchanged and still writes whole captures.

**Dirty tracking:** protection changes only when a record changes, so the existing tracking is complete. There is no protection-only change.

**Capture-first** (Browser): a protected rectangle is moved (unsaved), then a change fails unverifiably. The stored record has the moved document **and** `composition.current` at the moved rectangle. The rejected change is not stored.

**Durable evidence** (Browser + IDB):

- composition created with the board;
- kept through rename and theme;
- after a resize: removed, and provenance set;
- after undo of the resize: protection back, as observed live.

### Q.8 Environmental maintenance

> **[Superseded — see R]** The eligibility test is now "marked, and not released beneath the current page state" (R.4).

- **Eligibility:** `writePanelFit`, the single write point for zoom and measurement fits, skips `handSizedRef` **or** `composedRef` records. No history is recorded for a skipped write.
- **Measurement freshness:** the decision is made at write time, on the record current then (a microtask after the measurement). A queued fit therefore cannot overwrite a record that is protected by then. After a release, the next measurement fits the new record (Browser: music change, then zoom refits). `fitTargetsRef` is cleared on board load, so it does not carry across boards.
- **Unchanged:**
  - full-screen maintenance, a separate path (S still fills the window, tested);
  - measured-height amendments inside deliberate commands;
  - Editor-mode windows, which register no fit measurer;
  - unprotected boards: a sender's own board still refits at zoom (tested).

### Q.9 Final real-player comparison

`final.diag.ts`, real embed with no login; nothing played. Readiness was taken as the player document loaded plus 6 s.

| Measurement | Policy A (section I) | Policy B (final) |
|---|---:|---:|
| Focus at 1440×900 | 163 | **163** |
| Focus at 1280×720 | 186 | **163** |
| Focus at 1024×700 | (198) | **163** |
| Focus at 900×900 | 215 | **163** |
| Put-away at 1440×900 | 320 | **320** |
| Put-away at 1280×720 | 268 | **320** |
| Put-away at 1024×700 | (280) | **320** |
| Put-away at 900×900 | 297 | **320** |
| Hand-set | 380 | 380 |
| Music bottom versus neighbours (put-away under Images) | 388–417 (moved) | **440 everywhere** (the sender's) |

- **Protection:** reported `true` in every window.
- **Clipping:** none (`cut=0`) in every case, including focus at 0.595, where the player is drawn non-sharp at 48–60 screen px.
- **Controls:** Play, Save and More are visible and inside the panel in every case.
- **After zooming in:** the sharp 80 or 152 px player returns.
- **Evidence:** the real embed loaded, its document was present, and its controls were visually available. **No actual playback and no logged-in player were exercised.** Real playback remains the general Step 6 work.

### Q.10 Future compatibility

- **Re-sharing** (Browser): a received board shared on carries its composition, never its protection (no `composition` in the manifest). The next recipient protects it afresh.
- **Layout presets:** the concept is named for composition, not sharing (`composedRef`, `CompositionProtection`). A future grouped arrangement command could mark the Music rectangles it arranges, in its own step, through the same mechanism, with undo following the record objects. Not implemented.
- **Remote storage:** protection is local recovery. A future server load would derive it from portable composition as the import does (`protectReceivedComposition`); it need not be synchronised.
- **Export and duplication:** unchanged. Composition never leaks into an export or archive, and a duplicate gets empty recovery (Unit).

### Q.11 Final verification

> **[Superseded — see R]** The final results, for the corrected code, are in R.9.

All results below are for this worktree **with composition-preserving sharing switched on** (`SHARE_AS_COMPOSED_APPROVED = true`).

| Check | Result |
|---|---|
| TypeScript, `tsc -b --force` (app, API, browser tests) | clean |
| Vitest | **83 files, 808 tests passed** (804 + 3 protection + 1 no-leak) |
| Script tests | 13 passed |
| `composition-protection.spec.ts` (new) | 10/10 |
| `shared-presentation.spec.ts` | 14/14; the former "gated" test now asserts the **active production path** |
| Full Chromium suite (activated; 21.6 min; production source checksummed unchanged across the run) | **378 tests: 363 passed, 14 failed, 1 skipped.** 13 of the failures are exactly the baseline (11 `music-discovery`, `editor-mode-zoom:178`, `toolbar-menu-columns:59`). The 14th was `shared-presentation.spec.ts:221` (the nested chain): its exact-equality check on the received recovery predated the new `composition` field. The test was updated to compare facts and provenance exactly and to assert the protection (a test-only change); the shared-presentation and Policy B specs then passed **24/24**. The intermittent tests passed (not counted as resolved). |
| Production build | succeeded. `SHARE_AS_COMPOSED_APPROVED = true`. The development share flag, `__presentation` and `startProjectionHere` are absent from the bundle. `isCompositionProtected` is present, as intended: it is the production panel-commands method the Music panel uses. |

**Mutation checks** (`docs/diagnostics/step6b/mutate-policy-b.sh`, each change made alone and restored, source confirmed identical afterwards). Every one of these 8 made a test fail:

1. fitting ignores protection;
2. no protection at import;
3. not saved with the board;
4. not restored on opening;
5. lost when moved;
6. lost through presentation commands;
7. kept through a change of music;
8. player not fitted to the composed panel.

**Inventory:** 368 → **378** browser tests (+10 `composition-protection.spec.ts`).

- **Modified:** 2: the gate test, to the activated semantics; and the nested-chain test's recovery assertion, for the new field.
- **Unit expectations updated:** 3, for the new `composition` field.
- **Removed:** none.

**Versions:** IndexedDB 3 and archive format 3 (no new field in the archive for this). Dependencies, the lockfile and tldraw 3.15.6 are unchanged.

### Q.12 Activation and readiness

> **[Superseded — see R]** Readiness is restated in R.11.

- **P5/P10:** resolved, as Policy B.
- **The Policy B acceptance gate is met.** All eight conditions in the specification are satisfied: stable geometry, no maintenance overwrite, coherent explicit actions, correct restoration, history and persistence, a usable real player, no clipping, unprotected fitting intact, and no unapproved architecture.
- **Activation:** `SHARE_AS_COMPOSED_APPROVED = true`, so composition-preserving sharing **is on in the feature worktree**. Not deployed.
- **No remaining usability blocker** for supported desktop windows.
- **No remaining architectural decision** for Step 6B.
- **Ready for final review and commit.**
- **Remaining general Step 6 inputs** (section O):
  - real playback and a logged-in player;
  - browser zoom and DPR;
  - tab closure;
  - multi-tab behaviour;
  - native interactions;
  - the nested Hide restriction;
  - intermittent tests;
  - a deployed-preview share test.

### Q ownership matrix (extension)

> **[Superseded — see R]** Two runtime owners are added in R.8 (`composedIdentityRef`, `releasedUnderRef`).

| Information | Active owner | Durable local owner | Shared archive | History participation |
|---|---|---|---|---|
| Current composed geometry | shape records | `document` | `canvas.panels` | yes |
| Manual-sizing provenance | `handSizedRef` (record objects) | `recovery.provenance` | `presentation.sizing` | follows record objects |
| Current composition protection | `composedRef` (record objects) | `recovery.composition[id].current` | **never** (derived at import) | follows record objects |
| Remembered-rectangle protection | `composedRef` (restore objects) | `recovery.composition[id].focusRestore` / `fullScreenRestore` | never | follows restore objects |
| Player measurements | `fitTargetsRef` (runtime) | — | — | no |
| Automatic-fitting eligibility | **derived**: treatment, and neither hand nor protected | — | — | — |
| Full-screen realisation S | shape (full-screen maintenance) | `document` | `canvas.panels` (Alternative A) | no (category C) |
| Restoration facts | page meta | `recovery.facts` | `presentation.facts` | yes |
| Camera | editor | record `camera` | `canvas.camera` plus `presentation.framing` | no |

### Q final architecture questions

> **[Superseded — see R]** Answers 4, 9, 11 and 13 are revised in R.8 and R.10.

1. **What is composition protection?** A classification of Music rectangles the app must not resize on its own, because they are part of a composition.
2. **How does it differ from provenance?** Provenance says the person sized a rectangle. Protection says the size belongs to an arrangement. Protection also stops the return-from-Spotify collapse, and it ends on a resize or a change of music.
3. **Active representation?** `composedRef`, a WeakSet of record and restore objects in `App.tsx`.
4. **Which imported rectangles?** Every Music panel's current rectangle, and its remembered rectangles unless set by hand, for valid composition archives, except panels whose facts were dropped.
5. **Remembered geometry?** Yes: focus and full-screen restore objects, separately.
6. **Atomic at import?** It is written in the import transaction's board put.
7. **Before maintenance?** It is re-associated inside the loading run, before `restoringCanvasRef` clears.
8. **What retains it?** Environment, playback, selection, moving, hide and show, artwork, other panels, rename and theme, and undo and redo of unrelated steps.
9. **What releases it?** A resize (API or native, completed), a change of music, clearing the music, Restore default size, Reset layout, and new presentation targets.
10. **Focus?** On enter, the remembered rectangle keeps it and the new focused rectangle does not. On exit, the given-back rectangle has it.
11. **Collapse and Show search?** A new collapse is deliberate, so the new rectangle is not protected. Show search keeps protection if the size is unchanged; otherwise the rectangle becomes ordinary, unfitted geometry.
12. **Return from Spotify?** The automatic collapse is suppressed for a protected rectangle; unprotected panels are unchanged.
13. **Full screen?** S keeps fitting the window, and the remembered rectangle keeps protection.
14. **Native cancel?** tldraw puts back the original object, so the protection returns.
15. **Undo and redo?** History puts back the marked objects.
16. **Reload?** The `composition` map is saved with the document and re-associated on open.
17. **Board switching?** The same mechanism.
18. **Capture-first?** It captures composition with the document (tested).
19. **Malformed protection?** The record is malformed, under the existing policy (degraded message; nothing restored).
20. **Does the archive change?** No.
21. **Recovery version?** It stays 1, with an optional field (Q.7).
22. **Shared again?** Composition is carried, protection is not; the next recipient protects it afresh.
23. **Real player usable?** Yes, at every tested desktop size, with no clipping and controls visible; focus view uses the compact non-sharp player when zoomed out.
24. **Presets?** Yes, through the same mechanism and a grouped command, without a new state system.
25. **Activated?** Yes, in the worktree.
26. **What remains before commit?** Review only.
27. **What remains before Stage 2?** The general Step 6 items in Q.12, and the deployed-preview share test.

---

## R. Final Policy B corrections and pre-commit verification

This section is authoritative where it differs from earlier sections, including Q. It covers the four protection-transition concerns raised in the final review (R.2–R.5), the full-screen classification (R.7), the final transition matrix (R.8), verification (R.9), decisions made without explicit guidance (R.10) and readiness (R.11).

### R.1 Scope and baseline

- **Branch** `feature/canvas-layout-presets`, HEAD `9907387` (Step 5B), with Step 6B and Policy B uncommitted on top. `SHARE_AS_COMPOSED_APPROVED = true`, unchanged. tldraw 3.15.6, IndexedDB 3, archive format 3, recovery version 1: all unchanged.
- **Approach:** each concern was first written as a permanent browser test and run **before** any correction (R.9, "before/after"). The corrections are bounded to the existing mechanism: the record and restore-rectangle marks (`composedRef`), `carryMarks`, the import rule (`protectReceivedComposition`), capture and re-association. No new state system, no new persistence, no change to the archive, nothing in tldraw's private history.
- **Production files changed by these corrections:** `src/App.tsx`, `src/presentationCommands.ts`, `src/presentationRecovery.ts`.

### R.2 Remembered rectangles set by hand (C1)

**Defect (Source + Browser, before):** `protectReceivedComposition` left out a remembered rectangle already marked as set by hand, on the reasoning that the hand mark "does everything protection would". It does not: the hand mark only stops the app's fitting. When focus view or full screen gave that rectangle back, the given-back record was set by hand but **not protected**, so coming back from Spotify's player could put its search away and shrink it.

**Correction:** a received focus or full-screen remembered rectangle is protected whether or not it is also set by hand. The two classifications are kept side by side: provenance still records the person's size; protection records that it is part of the composition.

**Evidence (Browser, `composition-protection.spec.ts`, "a remembered rectangle set by hand (R.2)", beneath focus and beneath full screen):**

1. the stored record after import has both `provenance` and `composition` for the remembered rectangle;
2. leaving the presentation gives back the exact rectangle, protected, with no facts left;
3. both `provenance.current` and `composition.current` are saved for it;
4. a simulated return from the player leaves it unchanged (search still shown, same rectangle);
5. undo goes back into the presentation; redo gives the rectangle back protected;
6. after a reload: the same rectangle, protected, and both classifications saved.

### R.3 Restore default size and Reset panel layout (C2)

**Defect (Browser, before):** the composition followed a command's result whenever the result had the same size as a protected record (`sameSize`), or numerically equalled a protected remembered rectangle it took the place of (`givenBack`). Restore default size on a received Music whose composed size equals the default therefore stayed protected (reproduced before the correction: "a default size on a panel already at it…", `protected` was `true` after the command). In focus view the same happens through `givenBack` once R.2 protects the remembered rectangle; before R.2 that case was masked.

**Correction:** a command plan can say it **releases composition** (`releasesComposition: true` on the `CommandPlan`), and Restore default size (both placings, so also Reset this panel), Reset panel layout and Show search do. For those commands nothing of the composition is carried onto the panels they write, neither the current record nor a remembered rectangle in their slots. A size set by hand is carried exactly as before.

**Genuine no-op contract unchanged:** a second Restore default size on a panel already at its default reports `unchanged` and adds no undo step (one undo goes back past the only step, to the composition, protected).

**Evidence (Browser):**

- Restore default size in focus view, where the default equals the protected remembered rectangle: the same rectangle, out of focus view, **not protected**; `composition.current` not saved; undo gives back focus view, protected; redo releases again; reload keeps it released.
- Reset panel layout: released, facts cleared; undo gives back focus view, protected; redo releases; nothing of `composition` saved.

### R.4 Show search (C3)

**Defect (Source + Browser, before):** Show search that grew the panel released protection, as intended, but Show search on a panel already at least as tall as the height it had with the search changed only the restoration facts. The record was left as it was, so it stayed protected: the release was inconsistent, depending on height.

**Two parts to the correction:**

1. **Planner:** `planShowSearch` always writes the panel's height (`max(currentHeight, restoreHeight)`, unchanged), and the plan releases composition (R.3).
2. **History:** writing equal values does not give a new record. tldraw's validator returns the existing ("known good") object when nothing differs, and the store keeps it (Source: `validateUsingKnownGoodVersion`, and a temporary diagnostic, `docs/diagnostics/step6b/undo-pagestate.diag.ts`). A release cannot therefore be told apart by the record object when the record does not change. The same is true of Restore default size when the default equals the current rectangle.

**How such a release is kept** (`App.tsx`, `releasedUnderRef`):

- **Where:** against the page state's **meta object**, where the restoration facts live. The same step always replaces it (the facts change). Selection and hover keep it. History puts the very same meta object back on undo and redo; the diagnostic shows that the page state record around it is re-created by undo, so the record itself could not be used.
- **Ordinary changes:** a meta object that history did not put back takes over its predecessor's list.
- **Protection test, used everywhere** (fitting, capture, the record tracker, carrying through commands, playing music): "marked, and not released beneath the current meta object" (`composedMarks`).
- **What it never does:** change a recorded object, take a mark off a record, or add an undo step. A release step that left the meta object unchanged records nothing.

**Kept:**

- the `max` rule;
- the hand mark: a person's size, still set by hand after Show search;
- one undo step;
- under full screen, the rectangle given back (`fullScreen.restore`) is the one shown again, and the release drops its protection (the slot is not carried). In nested focus and full screen, Show search is refused while focus view hides the search, as before.

**Evidence (Browser, "Show search (R.4)", both when the panel grows and when it is already tall enough):**

1. height is `max(current, restoreHeight)`; when tall enough the rectangle is unchanged;
2. facts cleared, **not protected**;
3. `composition.current` not saved; provenance kept;
4. undo gives back the put-away rectangle, protected, with its fact;
5. redo releases again;
6. reload keeps it released;
7. the search is then put away by a return from the player, as on any ordinary panel.

### R.5 Music changed beneath focus view or full screen (C4)

**Defect (Browser, before):** a change of music happens through the panel's own update, not a presentation command. The current record lost protection (the record tracker requires the same music), but the rectangle remembered beneath focus view or full screen kept its mark, so leaving the presentation gave it back **protected** for music it was never composed with.

**Correction:** each protected remembered rectangle is associated with the music it was composed with (`composedIdentityRef`, a `WeakMap` from the rectangle object to `musicIdentity`). The association is made where the mark is made:

- when a command remembers a rectangle from a protected record;
- by copying it when a rectangle is re-created unchanged in its slot;
- from the panel's current music on re-association at load (protection is saved only for the current music, below).

**Where the association is checked:**

- **Given back:** a remembered rectangle is given back protected only when its music is the panel's music now.
- **Capture:** a remembered rectangle is saved as protected only when its music matches the panel's.
- **Full screen:** the protection check for playing music (R.7) applies the same test.

**History-safe:** the rectangles and their marks are never changed. Undo of the change of music puts back Track A, which matches again, so the rectangle is given back protected. Redo puts back Track B, so it is released.

**Not released:**

- a failed or obsolete playlist request, or choosing the same music again: the music identity does not change;
- restoration facts and hand provenance: untouched.

Clear Music, a command, releases by the same test.

**Evidence (Browser, "a change of music beneath a presentation (R.5)", beneath focus and full screen):**

1. leaving gives back the composed width, **not protected**, and nothing saved;
2. zoom refits it (app fitting applies again);
3. undoing the exit and the change, then leaving again, gives back S, protected.

**Further tests:**

- "a playlist link that fails beneath focus view…": still protected.
- "Clear Music beneath focus view…": released, nothing saved; undo back to the music and leaving again gives back S, protected.

### R.6 Persistence, dirty tracking, capture-first, native resize and Phase 0

- **Persistence:** every release changes a record or the facts, so it is saved by the existing dirty tracking; no protection-only change exists. A release kept against the meta object (R.4) is read by capture through the same protection test, so `composition.current` is not saved for it (Browser, R.4 and R.3 tests read the stored record).
- **Capture-first, native resize and Escape cancel:** unchanged mechanisms; their existing tests pass in the complete run (R.9).
- **Phase 0 provenance tests:** the four tests in `lifecycle-safety.spec.ts` pass; the hand carry is unchanged (the composition-only options of `carryMarks` are off for the hand set).

### R.7 Full-screen classification (Part G)

- **S, the full-screen rectangle itself, is never protected.**
  - At import, `protectReceivedComposition` no longer protects the current rectangle of a panel received in full screen. Previously it was protected until full-screen maintenance replaced it, which in a window of the same size might never happen.
  - S keeps fitting the recipient's window.
- **The rectangles remembered beneath S keep their protection**, whether or not they were set by hand.
- **Playing music:** `isCompositionProtected` (used by the Music panel's return from Spotify and its compact strip) is true for a protected record, **or** for a panel in full screen over a protected remembered rectangle composed with its current music. Returning from the player in full screen therefore cannot put the search away and change what full screen gives back.

**Evidence:**

- **Unit:** `protectReceivedComposition`, in full screen.
- **Browser:** "a Music panel received in full screen…":
  1. `composition.current` absent, and `fullScreenRestore` present;
  2. reported protected;
  3. after a window resize it still fills the window;
  4. leaving gives back the remembered rectangle, protected.
- The nested-chain test in `shared-presentation.spec.ts` now expects both remembered rectangles protected.

### R.8 Final transition matrix

| Event or operation | Protection after | Hand provenance | History |
|---|---|---|---|
| Composition-preserving import | current protected (except a full-screen panel's S); remembered focus and full-screen rectangles protected, set by hand or not | as received | none (baseline) |
| Reload, board switch, reopen link | kept: current by exact rectangle; remembered only for the current music | kept | none |
| Zoom, pan, window resize, player readiness, playback | kept (fit skipped) | — | none |
| Return from Spotify | collapse suppressed for a protected record, or a full-screen panel over a protected rectangle with the same music | — | none |
| Move, rotate, hide, show, stacking, artwork | kept (same size, same music) | — | step |
| Resize by hand (completed) | released | set | step |
| Native resize cancelled | kept (original object back) | — | none |
| Music changed (successful) | current released; remembered rectangles beneath no longer protected for the new music | kept | step |
| Same music, failed or obsolete request | kept | — | none |
| Clear Music | released, current and beneath | kept | step |
| Enter focus | remembered protected (with its music); new focused rectangle not | — | step |
| Exit focus | given back protected if remembered protected **and** same music | given back set by hand if remembered so | step |
| Put search away | new collapsed rectangle not protected | — | step |
| **Show search** | **always released** (current; and the full-screen remembered rectangle under full screen) | kept | step |
| Enter full screen | remembered protected; S never | — | step |
| Exit full screen | as exit focus | as exit focus | step |
| **Restore default size / Reset this panel** | **released**, even if equal to a protected rectangle | — | step |
| **Reset panel layout** | **released**, all panels | cleared | step |
| A no-op command | unchanged | unchanged | none |
| Undo / redo | follows the record and rectangle objects history puts back, and the meta object for releases that left a record unchanged | follows | — |

**Runtime owners added** (ownership matrix, Q):

| Owner | Holds | Durable form |
|---|---|---|
| `composedIdentityRef` (`WeakMap`) | the music each protected remembered rectangle was composed with | none; capture saves only matching rectangles |
| `releasedUnderRef` (`WeakMap`) | releases that left a record unchanged, keyed by meta object | none; capture leaves those out |

**Architecture answers revised:**

- **4:** every Music panel's current rectangle, except a full-screen panel's S, and its remembered rectangles, set by hand or not.
- **9:** add Show search, always.
- **11:** Show search always releases.
- **13:** S is never protected; the remembered rectangles are, and the return-from-player collapse is suppressed through them.

### R.9 Verification

All results are for this worktree with composition-preserving sharing on (`SHARE_AS_COMPOSED_APPROVED = true`).

**Before/after evidence.** The new tests were run **before** any correction: 11 tests, **7 failed, 4 passed**.

| Concern | Test(s) | Before the correction | After |
|---|---|---|---|
| C1 (R.2) | remembered rectangle set by hand, beneath focus and full screen | failed: the remembered rectangle was not protected at import | pass |
| C2 (R.3) | a default size equal to the current composition | failed: still protected after Restore default size | pass |
| C2 (R.3) | default size equal to the remembered rectangle beneath focus; Reset layout | passed before, because C1 masked them (the remembered rectangle was not protected at all) | pass, once C1 protects it |
| C3 (R.4) | Show search, already tall enough | failed: still protected | pass |
| C3 (R.4) | Show search that grows | passed (already released) | pass |
| C4 (R.5) | music changed beneath focus, and beneath full screen | failed: given back protected | pass |
| C4 (R.5) | failing playlist link beneath focus | passed (nothing released, as required) | pass |
| Part G (R.7) | received in full screen | failed | pass |

- The Clear Music test (R.5) was added after the corrections. Its correction is shown by mutation below.
- One test's premise was corrected while reproducing: the "already at its default" case first assumed a panel at the default without music, which the app fits.

**Mutation checks** (`docs/diagnostics/step6b/mutate-corrections.py`, log `logs/mutate-corrections.log`): each correction was undone alone, the test run, and the source restored and confirmed identical.

| Correction undone | Result |
|---|---|
| Hand-set remembered focus rectangle left out at import | R.2 focus test fails |
| Release flag ignored | 2 R.3 tests fail |
| Show search writes nothing at an equal height | R.4 test fails |
| Release of an unchanged record not kept | R.4 test fails |
| Given back whatever the music | 3 R.5 tests fail, Clear Music included |
| Playing music not protected through full screen | R.7 test fails |
| Full screen's S protected at import | the browser test still passes: full-screen maintenance replaces S at load, so the mark never reaches storage. The unit test (`protectReceivedComposition`, full screen) fails. |

**Results:**

| Check | Result |
|---|---|
| TypeScript `tsc -b --force` (app, API, browser tests) | clean |
| Vitest | **83 files, 808 tests passed**. No new test cases; new assertions were added inside existing ones. |
| Script tests | 13 passed |
| `composition-protection.spec.ts` | **22/22** (10 Policy B + 12 new) |
| `shared-presentation.spec.ts` | 14/14 |
| Phase 0 tests (`lifecycle-safety.spec.ts`) and the automatic-geometry spec | pass (in the complete run) |
| **Complete Chromium suite** (22.8 min; production and test source checksummed identical before and after the run) | **390 tests: 376 passed, 13 failed, 1 skipped.** The 13 failures are exactly the known baseline (11 `music-discovery`, `editor-mode-zoom:178`, `toolbar-menu-columns:59`). No Step 6B test failed. |
| After the complete run | `presentationCommands.test.ts`, a unit test, was updated to the new Show search contract: the height is written when unchanged, and `releasesComposition` is set. Assertions for Restore default size and Reset were added. With that file taken at its HEAD version, the checksum of all source equals the one taken for the complete run, so the browser results apply to the code being committed. |
| Production build | succeeded. The development share flag, `__presentation` and `startProjectionHere` are absent from the bundle; `isCompositionProtected` and `releasesComposition` are present, as production code. |
| `git diff --check` | clean |
| Generated screenshots (`docs/screenshots`) | restored after the run |

**Test inventory:**

- **Browser:** 378 → **390** (+12, all in `composition-protection.spec.ts`).
- **Modified browser tests:**
  - the nested-chain assertion in `shared-presentation.spec.ts`: both remembered rectangles are now protected;
  - `receive` in `composition-protection.spec.ts`, which can now skip waiting for the player.
- **Unit:** expectations updated for R.2, R.4 and R.7, in `presentationRecovery.test.ts`, `sharedPresentation.test.ts` and `presentationCommands.test.ts`.
- **Removed:** none.
- **Weakened:** none.

**Not claimed:**

- actual playback, or a logged-in Spotify player;
- compatibility with the deployed service;
- browsers other than Chromium.

### R.10 Decisions made without explicit guidance

1. **The release flag lives on the command plan** (`releasesComposition`), not keyed by command name, so a new command must opt in deliberately.
2. **A release that leaves a record unchanged is kept against the page state's meta object** (R.4). This is the one place where tldraw's handling of equal writes forced a choice. The alternatives were:
   - forcing a real change into the record, which would put an artificial value into the document;
   - taking the mark off the record, which would change what history refers to;
   - a new fact in the restoration facts, which would change the facts' format.

   The chosen form adds no persisted state. The reliance on undo putting back the same meta object was verified by a diagnostic and is exercised by the R.3 and R.4 undo/redo tests; it is an observed tldraw 3.15.6 behaviour, not a documented contract.
3. **Show search releases** the protection of the rectangle full screen will give back, under full screen, as well as a current record.
4. **"Reset this panel" releases**, like Restore default size; it uses the same planner.
5. **A remembered rectangle composed with other music** is not given back protected, but is otherwise kept exactly (its geometry and hand mark), so undo of the change of music restores protection without any change to it.
6. **Protection saved for remembered rectangles is re-associated with the panel's music at load.** This is sound because capture saves them only when they match that music.

### R.11 Readiness and commit

- **All four concerns and Part G are resolved** with bounded corrections inside the approved Policy B mechanism.
- **Unchanged:**
  - approved decisions: Policy B, record-associated protection, the adaptive rendering, the archive extension, framing, full-screen intent, atomic persistence and the independent-copy model;
  - the archive, IndexedDB, the recovery version, dependencies and tldraw.
- **Activation:** `SHARE_AS_COMPOSED_APPROVED = true`, retained.
- **The acceptance criteria are met:** permanent tests for each concern, failing before and passing after (or shown by mutation); the complete Chromium suite at baseline; the build clean; the report updated.
- **Step 6B is committed as one checkpoint** on `feature/canvas-layout-presets`. It contains:
  - the Step 6B production changes;
  - the permanent tests;
  - this report.
- **Not in the commit:**
  - the earlier assessment reports (4A, 5A, 6A, the presentation-history reports, publication safety);
  - `docs/diagnostics/`, with its prototypes, diagnostic scripts, mutation scripts, logs and screenshots.
- **Not pushed, merged or deployed.** Step 6C and layout presets are not begun.
- **Remaining general Step 6 inputs:** unchanged from Q.12. They are real playback and a logged-in player; browser zoom and DPR; tab closure; multi-tab behaviour; native interactions; the nested Hide restriction; intermittent tests; and a deployed-preview share test.
