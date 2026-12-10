# R2A — Final compatibility and release-candidate report

Branch `feature/canvas-layout-presets`, worktree `C:\local-dev\my-states-canvas-layout-presets`. Starting commit `1e9a0e7`. The R2A commits are listed in B. Diagnostics are in `docs/diagnostics/r2a/` (16 files, 65 KB as committed, synthetic content only). Nothing was pushed, merged or deployed, and no Vercel, Cloudflare or Supabase setting was changed or read for a secret.

## A. Executive summary

**What was investigated.**
- Mixed-version Writing recovery with a stale revision (Part B), using a controlled test and the actual builds of `origin/main` (`7f32491`) and this branch.
- Canvas rollback and mixed-version tabs (Part C), using actual builds.
- Recovered Writing and agent `note.delete` (Part D).
- Every named Firefox/WebKit failure (Part E).
- The product and catalogue position (Parts F and G).
- Preview and sharing infrastructure, from source and official Vercel documentation only (Part H).
- The manual acceptance procedures (Part I).

**Reproduced:**
1. **Unsafe automatic recovery after a stale revision. This is a real content-safety defect.**
   - Main saves a note as `{...stored, content}` and keeps the revision written by the newer build.
   - The newer build then trusted that revision and overwrote writing done in the older build, which was gone for good: the capture was deleted as "applied".
   - Reproduced with the actual builds for scenarios B (same as D, the rollback and re-upgrade) and E (concurrent old tab).
2. **Agent `note.delete` silently discarded every recovery copy of the note.** These include copies kept from other tabs and earlier sessions that the person had never seen.
3. **Rollback loses presentation facts.** A full-screen panel's original size is lost permanently. A focused panel falls back to its default size. Composition protection and provenance are lost. Writing, panels and content are intact.

**Ruled out or reclassified:**
- The four WebKit failures and the Firefox timing case were test defects, not product defects.
  - The app reports Not saved within about 2 ms of the failed write.
  - The Canvas scheduler meets its 1 s deadline in WebKit.
  - The camera is stored correctly; the test read it before the second zoom step.
- Backspace navigation in Playwright WebKit is engine behaviour that occurs on a page with no app at all.
- The tldraw CDN console errors do not affect any control.

**Corrections:**
1. A revision now embeds a fingerprint of the writing. A revision that no longer matches its writing is not trusted.
2. Agent deletion keeps recovered writing unless `discardRecoveredWriting: true` is given.
3. Deterministic browser tests for J, C, camera, Backspace, CDN and keyboard focus.

**Remaining material technical issues:** none known. See L.

**Product decisions outstanding:**
- Layout approvals: none received when this report was first written, so all eight layouts were draft. **Superseded: the owner approved all eight on 2026-12-10 (see O).**
- Viewport policy, Safari commitment, rollback limitation, sharing abuse-control acceptance.
- Vercel read access and Preview authorization.

**Status:**
- **Technical release candidate:** accepted as a technical checkpoint. It is not the final approved-layout candidate, because catalogue approval is pending.
- **Operational Preview readiness:** not ready. Vercel scope, Preview credential isolation and the Preview origin are unverified, and need owner access and authorization.

## B. Repository and baseline

| Item | Value |
|---|---|
| Branch / worktree | `feature/canvas-layout-presets` / `C:\local-dev\my-states-canvas-layout-presets` |
| Starting commit | `1e9a0e796c4df25363c88fe682d0716f64ce8ca7` (R1 docs `8ee7369` and all R1 checkpoints are ancestors) |
| Main comparison | `origin/main` = `7f32491`; branch was 30 ahead, 0 behind; `git fetch --dry-run` empty |
| R2A commits | `463ee2b` Writing recovery (fingerprinted revisions); `4167996` agent deletion keeps recovered writing; `1b22298` deterministic browser tests; then the docs commit with this report and diagnostics (the final commit) |
| Dependencies | `package.json` dependencies identical to main's; none added or upgraded |
| Formats | No IndexedDB schema, localStorage key, archive or share-format change. The revision value is local-only and never exported. Its new shape (`rev-<32 hex>.<16 hex>`) is an opaque string to every reader. |
| Original worktree | `C:\local-dev\music-images-canvas` still shows only its own `M src/styles/images.css` and `m .worktrees/feature-user-auth`; untouched |
| Left untouched | untracked `docs/stage-1-*.md`, existing `docs/diagnostics/*` other than `r2a/` |

**Changed files.**
- Production:
  - `src/noteRevision.ts`
  - `src/noteRecovery.ts`
  - `src/notesState.ts`
  - `src/storage.ts`
  - `src/canvasApi.ts`
- Unit tests:
  - `src/noteRecovery.test.ts`
  - `src/noteLineage.test.ts`
  - `src/canvasApi.test.ts`
- Browser tests:
  - `writing-durability`
  - `canvas-durability`
  - `boards`
  - `editor-mode-zoom`
  - `toolbar-menu-columns`
  - `writing-keyboard-focus`
  - `layout-picker`: the pre-existing fix for PostHog `ph_` keys, from the parent session.
- Docs: this report, `docs/r2a-owner-specification.md` and `docs/diagnostics/r2a/`.

## C. Mixed-version Writing recovery

**Actual stale-revision behaviour.**
- Main (`7f32491`) persists a note as `db.put({ ...stored, content, updatedAt })`. A revision and `recoveredFrom` stamp written by the newer build survive main's edit unchanged. So yes: an older application modifies a note without changing its revision.
- Before R2A, the newer build's committed identity was the revision whenever one was present. It used the stamp to accept a capture whose lineage it continued.

**Controlled reproduction.**
- The R2A tests (`src/noteRecovery.test.ts`, "R2A: writing saved by an older version…") write through the real IndexedDB store exactly as main does.
- Against the pre-fix modules, 6 of the 10 fail: stale base, stale intermediate, stale stamp, pre-fingerprint captures, in-transaction race, and the token-holds check (`r2a-tests-against-pre-fix.txt`).

**Actual historical-build evidence.** The harness is `mixed-version-writing.mjs`, with the logs `-pre-fix.log` and `-post-fix.log`. It uses production builds of main and of the candidate before and after the fix, sharing one disposable profile.

| Scenario | Pre-fix candidate | Post-fix candidate |
|---|---|---|
| A upgrade, then recovery of unsaved writing | applied (correct) | applied |
| B / D stale base: main writes C keeping R1; re-upgrade with capture B on R1 | **C overwritten by B, capture deleted** | C kept; B kept as "changed" under Recovered writing |
| E old tab writes C while new tab holds capture B | **C overwritten, capture deleted** | C kept; B retained |
| F main re-saves the same writing (drops the trailing newline) | applied | applied: fingerprint ignores trailing whitespace |
| G main deletes the note | capture kept as deleted-note | same |

Scenario C (stale intermediate revision) is covered by the controlled test only. Building an older version that writes an intermediate pending revision is not possible with real builds, because main has no pending revisions.

**Correction.**
- `createRevision(content)` now returns `rev-<token>.<fingerprint>`. The fingerprint is a two-lane FNV hash over the Markdown with trailing whitespace excluded.
- `committedIdentity` returns the revision only while `revisionHolds`, meaning the fingerprint matches the stored content. Otherwise it returns the derived legacy hash of the content, document, title and `updatedAt`. The same applies to unfingerprinted (pre-R2A) revisions.
- `identityOf` honours the `recoveredFrom` stamp only when the revision holds.
- Every site that writes a revision passes its content:
  - persist;
  - adoption;
  - create;
  - blank note;
  - the name-as-first-line migration;
  - storage import;
  - recovery apply.

**Effect on recovery:**
- **Base protection:** the base is protected because the older build's edit changes the content, so the identity becomes legacy and no longer equals the capture's base.
- **Intermediate protection:** the same holds for pending (intermediate) revisions.
- **Recovery conflicts:** a capture that no longer matches is kept and marked `changed`, and offered under Recovered writing. Nothing is applied blind or deleted.
- **Existing records:** v1 and v2 captures are still read.
  - Captures made against an unfingerprinted revision can no longer be proven current, so they are retained as conflicts rather than applied. This decision is explained in K.
  - Legacy captures with no revision behave as before: applied if the content hash is unchanged, kept if it changed.
- **Atomic conditional application:** unchanged. `applyRecoveredNote` re-reads the note and decides `accepts` synchronously inside the IndexedDB `readwrite` transaction. A test lands a stale-revision write between the plan and the apply and verifies it is not overwritten.
- **Legitimate recovery still occurs:** scenarios A and F, plus the existing 46 recovery tests, all pass.

**Format and performance.**
- No format change; the revision string is opaque and local.
- Fingerprint cost (Node, `fingerprint-cost.txt`): 0.15 ms for 2,000 characters, 0.41 ms for 200,000, and 7.6 ms for 3.6 million (a picture-sized data URL).
  - It runs once per save capture and when a note is opened or planned for recovery, not per keystroke.
  - A 3.6M-character test bounds plan plus apply below 500 ms.
  - Against the P2F baseline this is within noise for ordinary writing. No startup change was measured beyond this one pass per recovered note.

**Remaining mixed-version limitations.**
- Ordinary simultaneous editing in an old and a new tab remains last-writer-wins, as before R2A: each tab's ordinary save replaces the note.
- `updateNoteRecord`'s superseded check still trusts `recoveredFrom` for ordinary saves. That is the same last-writer-wins and is not a recovery path.
- An older build cannot read or show "Recovered writing" copies made by the newer one. They wait, retained, until the newer build opens again.

## D. Canvas rollback

The harness is `canvas-rollback.mjs`, with its log `canvas-rollback.log`. It uses a candidate build, then main's build on the same profile, then the candidate again.

| Fact | Outcome after rollback to main |
|---|---|
| Ordinary geometry, panel IDs, Writing, images, Music choice | Intact |
| Full-screen Writing panel | Main saves the full-screen rect (1493 × 897) as ordinary geometry. **The original 460 × 720 is lost permanently.** After re-upgrade, "leave full screen" has no restore fact and re-enters full screen. |
| Music focus view | `focusView` stays true but its restore fact is gone. Leaving focus uses the fallback 460 × 720, so a manual 640 × 420 is lost. |
| Search collapse | Fact lost; `showSearch` reports not-applicable and the search stays collapsed until changed by hand |
| Layout provenance | Lost |
| Music composition protection | **Lost** (`isCompositionProtected` false after re-upgrade) |
| Mixed-version tabs | An open old tab's ordinary Canvas save drops `presentationRecovery` with the same consequences |

There is no deployment-version or update-notice mechanism, so an open old tab cannot be told to reload.

**Recommended operational rollback policy.**
- Prefer forward-fix.
- Roll back only for a content-safety or availability emergency. Accept that presentation state, full-screen and focus original sizes, and composition protection may be lost on boards opened during the rollback.
- Writing and board content are not at risk.
- Document this in the release notes. Owner acceptance is listed in L.

## E. Agent interface

**Before R2A.**
- `window.myStates` `note.delete` removed the note and **every** recovery copy for it: this tab's copies and copies kept from other tabs and earlier sessions.
- Those other copies are the writing the person may never have seen. That is a silent discard by an agent.

**Correction (Option A, preserve by default).**
- `deleteNote` removes this tab's own captures, which are covered by the deletion. Every other copy is marked `deleted-note` and shown at once under Recovered writing, not only after the next start-up.
- The agent command gains `discardRecoveredWriting?: boolean`. Only `true` passes that note's recovery keys to deletion. Copies of other notes are never touched.
- The UI deletion path is unchanged; it already asks for confirmation.
- There is no agent board-delete command; board deletion is UI-only, with confirmation.

**Permanent rejection.** Commands on an unsafe Canvas are refused by the general dispatch guard; this was already tested for `panel.move`. A `note.delete` for a missing panel reports "No panel has the id…" and changes nothing (new browser test).

**Tests.**
- Unit: `canvasApi.test.ts` checks that the flag `true` passes only note-1's keys, and that flag false or absent passes none.
- Browser (`writing-durability.spec.ts`, "R2A: agent deletion"):
  - writing is kept and shown as a deleted note;
  - the explicit discard removes only that note's copies;
  - a refused delete reports its reason.

**Preserved interface.** `window.myStates` is unchanged apart from the optional field, and is present in production.

## F. Remaining browser failures

Firefox and WebKit ran through `docs/diagnostics/r2a/xbrowser.config.ts`, a diagnostic config with one worker.

| Failure | Actual assertion | Root cause (established) | Product consequence | Correction / evidence | Classification |
|---|---|---|---|---|---|
| WebKit `writing-durability` J (Not saved) | label "Not saved" after an injected failure | A MutationObserver recorder (`webkit-j-probe.log`) shows Not saved within ~2 ms of the abort. WebKit's `keyboard.type` takes ~2.5 s, so the failed state and its successful retry both fell inside typing. The quota half used a fixed fault count that extra captures used up. | None: truthful status | The test records every label from the fault on and asserts the first is failed/Not saved. The quota part uses unlimited faults and `insertText`, and asserts exactly 5 puts (capture + 4 retries). WebKit 6/6, Firefox 6/6. | Test defect, fixed |
| WebKit `canvas-durability` C (sustained gesture) | ≥ N saves during a long drag | Deadlines are met: 1019–1031 ms per interval (`sustained-gesture-deadlines.txt`). WebKit delivers only 15–19 accepted pointer changes, with gaps of up to 560 ms, so there are fewer changes to save. | None: contract met | The test anchors each interval at pointer-down or the first move after the previous save (≤ 1.6 s / ≤ 1.25 s). It also requires 2–6 saves and at least 2 distinct committed states. WebKit 6/6, Firefox 6/6. | Test defect, fixed |
| WebKit `boards` camera | reopened camera equals saved camera | One Ctrl+wheel is applied as 1 or 2 zoom steps (0.9644, then 1.0608). The test read the camera between them. Storage and reopen are correct (`webkit-camera-probe.log`). | None | The test waits for 3 stable reads 150 ms apart. WebKit 12/12, Firefox 12/12. | Test defect, fixed |
| WebKit Backspace (`editor-mode-zoom`) | page stays after keys | Playwright WebKit navigates back on Backspace on a plain page with no app, even with a button focused (`backspace-probe.log`). The app does not call `preventDefault`, and the spec forbids global suppression. | Possible in a non-editable focus in real Safari; unverified | WebKit omits Backspace from that key loop, with an annotation; other engines keep it | Engine behaviour; **manual Safari check** (I) |
| Firefox/WebKit `toolbar-menu-columns:7` (CDN) | no console errors | Firefox refuses tldraw's icon sprite (`cdn.tldraw.com/3.15.6/icons/icon/0_merged.svg`) as a cross-origin mask, yet still draws every icon. The WebKit 403 is Vercel Analytics' development-only `va.vercel-scripts.com/v1/script.debug.js`, not tldraw. All requests to tldraw return 200. | None: all 20 menu items render their icons and keep accessible names (`cdn-probe.log`, `cdn-actions-menu-*.png`) | The test ignores exactly those two external messages and still fails on any other error. Firefox and WebKit pass. | External; test fixed |
| Firefox `writing-keyboard-focus:160` | "not yet committed" before the retry | Not reproduced (54/54 over 3 repeats). The test raced a ~0.5 s retry against typing and focus changes. | None | Controlled barrier: saves fail until released, then the next retry commits. Firefox and WebKit 5/5 each, Chromium 2/2. | Test defect, fixed |

## G. Product acceptance

**Editor focus policy (retained, awaiting confirmation).**
- Music focus default is 520 × 210 (`panelRegistry.ts`), the same on Canvas and Editor.
- Focus windows are resizable, and focus size is kept apart from ordinary size.
- Leaving focus restores the ordinary size, and Editor operations do not change Canvas geometry.
- No Editor-specific size or Editor presets were added.

**Viewport recommendation.**

| CSS width | Support |
|---|---|
| ≥ 760 px | Supported desktop editing |
| 360–759 px | Essential controls reachable; editing not optimized |
| < 360 px | No commitment |
| Mobile editing | Deferred |

Correction to R1: a 1440-px-wide window at 200% browser zoom is about 720 CSS px wide. It therefore falls in the reachable 360–759 tier, not the supported tier. The same window at 150% is about 960 px and stays supported. Height also matters: at 200% a 900-px-high window is about 450 CSS px high, so less of the board is visible. No minimum height is set, for lack of evidence.

**Toolbar with approved layouts.**
- Not verifiable: no layout is approved, so the production build has no Layouts control. This is the same as R1.
- After approval, run the §38 matrix on the production build:
  - board names: normal and long;
  - sizes: 1440 × 900, 1280 × 720, 1024 × 768, 900, 760 and 700 wide, plus 360 × 520.
- At each size check:
  - reachability;
  - menu position;
  - wrapping;
  - picker accessibility;
  - framing below the toolbar;
  - keyboard navigation.

**Catalogue.**
- All eight entries are `draft`, and `src/layoutCatalogue.ts` is byte-identical to the start.
- **No owner approval was received** when this section was written. Superseded by O: all eight approved on 2026-12-10.
- The R1 recommendations (not approvals):

| # | Layout ID | R1 recommendation | Captures (`docs/diagnostics/r1-layout-review/`) |
|---|---|---|---|
| 1 | `images-writing-music-classic-16-9` | Approve | `01-classic-all-16x9-*.png` |
| 2 | `images-writing-music-classic-1-1` | Approve | `02-classic-all-1x1-*.png` — **stale after `8fc6f52`** |
| 3 | `images-writing-music-writing-led-16-9` | Revise (Writing line length) | `03-writing-led-all-16x9-*.png` |
| 4 | `images-writing-music-writing-led-1-1` | Approve | `04-writing-led-all-1x1-*.png` — **stale after `8fc6f52`** |
| 5 | `images-writing-balanced-16-9` | Approve | `05-balanced-no-music-16x9-*.png` |
| 6 | `images-writing-balanced-1-1` | Approve; favours shorter Writing | `06-balanced-no-music-1x1-*.png` |
| 7 | `images-music-balanced-16-9` | Revise (Music card centred with empty space) | `07-balanced-no-writing-16x9-*.png` |
| 8 | `images-music-balanced-1-1` | Approve | `08-balanced-no-writing-1x1-*.png` |

**Review files.**
- Contact sheets: `00-contact-sheet-1440x900.jpg` and `00-contact-sheet-screenshot-mode.jpg`, plus `metrics.jsonl`, 43 files in all.
- Each layout has five captures:
  - 1024 × 768, 1280 × 720 and 1440 × 900, with long landscape writing;
  - 1440 × 900 with short portrait writing;
  - 1440 × 900 in screenshot mode.
- Captures 2 and 4 predate the Music geometry change in `8fc6f52` and should be regenerated for those two layouts before the owner approves them. Regenerate only those two, not the whole package.

## H. Infrastructure preparation

**Corrected Vercel scheduling assumption.** This project does not use legacy Cron Jobs. `vercel.json` declares `schedules.board-share-cleanup` (hourly, `POST /api/boardShareCleanup`), which is Vercel **Schedules** (Beta). Official documentation, read 2026-12-09:
- Legacy Cron Jobs run only on production. "Cron jobs run only on production deployments." (vercel.com/docs/cron-jobs/manage-cron-jobs)
- Schedules keep a separate set for production, for each custom environment and for each Preview branch.
  - **Preview branch schedules start Inactive.**
  - Production starts Active. (vercel.com/docs/schedules/concepts)
- Path targets receive `Authorization: Bearer <CRON_SECRET>` (vercel.com/docs/schedules/handle-runs).
- The cleanup handler accepts only `Bearer <hex of BOARD_SHARE_SESSION_SIGNING_KEY>`. So `CRON_SECRET` must equal that per-environment value for a scheduled run to be authorized. This is an R2B inspection item; no value was read.
- Hobby allows at most one run every 15 minutes, with 15-minute jitter. The hourly schedule is within that limit.
- There are no retries for path targets, and duplicate runs are possible. The cleanup uses a durable cursor and conditional writes, which suits this.

The R1 statement that "the cleanup schedule runs per environment against its own bucket" is therefore true only if someone activates the Preview branch schedule. Do not rely on it. Preview cleanup verification is:
1. Authorized manual `POST /api/boardShares?action=cleanup`, with the Preview operations key, against the test bucket only.
2. Expired synthetic shares are removed.
3. Unrelated objects are retained.
4. A request without the key, or with a wrong key, gets 401.

Production schedule registration and run history are a separate read-only check.

**Preview isolation requirements.** Before any push that can trigger a Preview build, the Preview environment (branch-scoped where possible) must have:
- `BOARD_SHARE_R2_BUCKET` = `my-states-board-sharing-test`;
- `BOARD_SHARE_R2_ACCESS_KEY_ID` / `_SECRET_ACCESS_KEY` for a token restricted to the test bucket only. This is owner confirmation in Cloudflare, because a Vercel function with production credentials bypasses CORS.
- `BOARD_SHARE_UPLOAD_ORIGIN` = the Preview Worker `my-states-board-upload-preview`;
- a distinct `BOARD_SHARE_SESSION_SIGNING_KEY` (and matching `CRON_SECRET`);
- `BOARD_SHARE_ALLOWED_ORIGIN` = the stable Preview origin;
- analytics on Preview disabled or clearly separated.

**Until this is verified, Preview deployment is blocked.**

**Required read-only access (minimum).** Read-only project access to the my-states Vercel project in scope `robert-tomas-projects`; R1's connector got 403. Alternatively, the owner completes this checklist:
- project ID and name;
- Git repository and production branch;
- whether Preview deployments build automatically for every branch;
- the production deployment's commit;
- the **names** and environment scopes of every `BOARD_SHARE_*`, `CRON_SECRET`, Spotify and analytics variable, including any branch-specific overrides;
- Deployment Protection settings for Preview;
- production schedule registration and its last runs;
- whether any Preview-scoped variable points at the production bucket.

**Stable origin strategy.**
- Use Vercel's branch alias for this branch: `<project>-git-<branch-slug>-<scope>.vercel.app`. The Preview Worker's current allow-list (`…-git-experiment-74365d-…`) shows the existing pattern.
- Read the exact alias from Vercel; it is truncated and hashed for long names, so do not guess it.
- Set that single origin in:
  - the Preview Worker's `BOARD_SHARE_ALLOWED_ORIGIN`;
  - the test bucket's CORS;
  - the branch-scoped `BOARD_SHARE_ALLOWED_ORIGIN`.
- No wildcard.
- Deployment Protection must allow anonymous recipients to open `/share/<id>` on Preview, or be tested with the protection bypass for automation. This is an owner decision.

If the alias is only known after the first deployment, do this:
1. Make the first Preview build with board sharing unconfigured for that branch, so the server answers 503 "not configured". Do not use production values.
2. Read the alias.
3. Configure the Worker, CORS and the variables.
4. Redeploy.

**Anonymous sharing abuse-control assessment.** Source: `api/boardShares.ts`, `api/_lib/shareService.ts`, `worker/boardShareUpload.mjs`.

1. **Rate limiting is enforced on share creation.** A conditional-write ledger in R2 (`trial/share-usage-v1.json`) is keyed by HMAC(IP), using Vercel's ingress `X-Forwarded-For`; a missing address gives 503. The limits:
   - 4 shares per source per 15 minutes;
   - 12 per source per day;
   - 100 per day globally.
   The HMAC is the identity; the ledger is the limit.
2. **Outstanding uploads are bounded:** 4 pending per source and 20 globally; a pending share lapses after 30 minutes.
3. Each create issues one fresh token and counts against those limits, so repeated authorizations are rate-limited.
4. **Upload tokens are effectively single-use.**
   - The Worker writes the staging object with `If-None-Match: *`, so a token can write once.
   - Completion allows at most 5 attempts.
   - Tokens are stored as digests.
5. Incomplete uploads hold their staging object and ledger bytes until the 30-minute deadline, then cleanup removes them.
6. **Size limits are checked at every layer:**
   - declared size ≤ 32 MiB at create;
   - the Worker rejects a Content-Length above the declared size and counts streamed bytes;
   - completion checks size and SHA-256 and validates the archive (≤ 50 MiB unpacked, notes ≤ 1 MiB each and 10 MiB total, images ≤ 25 MiB).
7. **Aggregate bound:** 512 MiB of active bytes per day across all shares. Shares expire after 24 hours, and records are retained 30 days for cleanup.
8. **Operator controls:**
   - per-share `disable` with the operations key;
   - removing any `BOARD_SHARE_*` variable and redeploying makes every sharing request answer 503.
   There is no single runtime switch that works without a redeploy.
9. Link resolution is also limited: 60 per source and 1,000 globally per 15 minutes.

**Residual risk:**
- A distributed attacker can use the global daily caps and deny sharing to others for up to a day. Storage cost stays bounded by about 512 MiB per day.
- Ledger contention degrades to 503 "busy", not to unbounded use.
- No load test was run, as instructed.
- **Assessment:** acceptable for a trial release with owner acceptance. A bounded improvement would be a no-redeploy kill switch (for example an Edge Config flag). It is not required before Preview.

**Supabase.** Not in this branch, and not required. Untouched.

## I. Manual acceptance

**Music playback (owner, real Spotify; no credentials to Claude).**
1. Choose a playlist.
2. Choose a track.
3. Press play without being signed in to Spotify, and note what plays: a 30-second preview, or nothing.
4. Follow the Embed's sign-in link, then return to my-states.xyz. Use the "return to my-states" message.
5. Press play again, and record whether the whole track plays.
6. Enter and leave Music focus view, enter and leave full screen, and resize the panel. Record whether playback continues.
7. Apply an approved layout, switch boards, then hide and show Music. These remount the player, so record that playback stops. Do not expect continuity here.
8. Record the browser, the Spotify account type, and what actually happened.

**Safari (real Safari on macOS; best-effort until done).**
- Writing:
  1. Type, close the tab within 1 second, and reopen: the writing is there or under Recovered writing.
  2. Fail a save (go offline, or fill storage in a test profile): the status reads Not saved.
- Canvas:
  1. Drag and resize for 10 s: the position persists on reload.
  2. Pinch or Ctrl-wheel, then reload: the camera persists.
- Keyboard:
  1. Delete or Backspace with a panel selected removes only that panel.
  2. **Backspace with focus on a toolbar button or a non-editable area does not navigate away.** This is the WebKit-engine finding.
  3. Undo and Redo work.
- Music Embed playback, as above.
- Share a board, then open the link in a private window and import it.

Until this passes, Safari is "accessible, engine-tested in WebKit, best-effort" and not a stated commitment.

**Windows scaling and browser zoom.** At Windows display scaling of 125%, 150% and 200%, and browser zoom of 100%, 150% and 200%:
- the toolbar fits or wraps cleanly;
- a long board name shrinks before the toolbar wraps;
- the Layouts picker opens inside the window;
- the board frames below the toolbar;
- Writing is legible;
- the Music controls and the play button are visible;
- Settings and share dialogs are centred and fully visible.

Also check a 760-px and a 700-px window.

**Approved-layout acceptance (after approval, production build).** For each approved ID, through normal interaction:
- the picker lists exactly the approved entries, with the aspect filter;
- panel assignment and proportions are correct;
- missing slots behave correctly, and hidden panels are restored;
- Undo and Redo work;
- the layout survives reload;
- Music composition protection holds;
- share preparation works;
- screenshot mode renders correctly.

**Remaining deployed checks (R2C):**
- Spotify search APIs and Vercel Analytics on a real deployment (the local preview cannot serve them);
- share create, upload, complete, resolve and expire against the test bucket;
- manual cleanup;
- Deployment Protection for recipients.

## J. Final verification

Production source: `4167996`. The production source is identical in `1b22298`, which is test-only, and in the final docs commit. The test tree is `1b22298`. One test edit was made after the complete Chromium run: the P3A "Try again" reload wait. That edit was verified on its own (see below).

| Check | Result |
|---|---|
| TypeScript (`tsc -b`, inside `npm run build`) | Pass |
| Vitest (`vitest run`) | **954 / 954** passed, 90 files |
| Script tests (`node --test scripts/*.test.mjs`) | **13 / 13** |
| New compatibility tests | 10 R2A recovery tests and 1 agent-flag unit test pass. 6 of the 10 fail against the pre-fix modules. 3 agent-deletion browser tests pass. |
| Production build | Succeeds. The bundle contains no `__spike`, `__presentation`, `__noteFault`, `__notePuts` or `__myStatesShareAsComposed`; `myStates` is present. |
| Complete Chromium suite: all three projects, 2 workers, 1.6 h | **1,732 tests: 1,713 passed, 7 failed, 12 skipped** |
| — `chromium` (default project; R1's 576 + 1 counted this project alone) | **577 / 577 non-skipped tests passed** |
| — `chromium-terminal`, `chromium-paper` (themed) | 7 failed. All pre-existing: on a clean checkout of the starting commit `1e9a0e7`, the same tests fail in both themes (10 failures, one worker). |
| Firefox + WebKit (`xbrowser.config.ts`, 308 tests, 1 worker, 47 min) | **291 passed, 1 failed, 16 skipped** |
| Production runtime (`vite preview` of the candidate, Chromium) | Hygiene 3/3. Writing durability passes. |

**The 7 themed-project failures predate R2A.** None involves a file R2A touched.
- `panel-headings:29` (terminal and paper): heading size differs.
- `toolbar-layout:4` (terminal and paper): toolbar height 68 > 46, because the themed toolbar wraps at 1440 px.
- `presentation-publication:297` and `:427` (terminal): a click times out.
- `music-discovery:170` (paper): the Spotify logo is the black one on the paper theme, while the test expects white.

They are themed-test or theme defects outside R2A scope. They are listed for follow-up and not suppressed.

**Firefox/WebKit failure.** WebKit `canvas-durability:265` (D, cancel-with-Escape) once measured the reverted write at 103 ms against the test's 100 ms bound. That is still below the 150 ms debounce the bound exists to tell apart. It then passed 6/6 on repeat. Classification: timing-margin flake in WebKit under a long run; no product defect. The bound was left unchanged.

**Skips (by their own conditions; no test was newly skipped by R2A).**
- **Firefox/WebKit (16):**
  - the production-hygiene production check, which needs `vite preview`;
  - Chromium-only checks: DevTools-protocol freeze and hidden-page checks, and folder upload;
  - WebKit-only skips for upload-body interception;
  - the "no layout is approved" skip in canvas-durability;
  - the `moveBefore` feature check in Music;
  - the `boards` reload `fixme`.
- **Chromium (12, across three projects):** from the conditions listed in `browser-tests`:
  - the `boards` reload `fixme`;
  - the production-only hygiene check;
  - the no-approved-layout skip;
  - checks that run only in the default `chromium` project, which skip in the themed ones.

**Production runtime.**
- First run of `toolbar-menu-columns` and `writing-durability` on `vite preview`: 52 passed and 2 failed.
  - `toolbar-menu-columns:7` sees environment-bound console errors. One is the `/_vercel/insights` 404, which only Vercel serves (as in R1). The other is that the curated image library refuses the local origin through CORS. This is not an app error, and it is carried to R2C.
  - `writing-durability` P3A "Try again" was a test race: the old page's canvas answered before the reload. It is fixed in `1b22298`, and now passes 12/12 on production and 4/4 on dev.
- Spotify search is not served by the local preview, as in R1. It is carried to R2C.

**Existing-user upgrade.** Repeated after the fix on actual builds: `mixed-version-writing-post-fix.log`, scenario A.
- Main's boards, notes (without revisions) and assets open unchanged.
- Ordinary editing gives fingerprinted revisions.
- Conditional recovery applies.
- No archive or schema change.

**Performance.** Fingerprint cost is in C. Memory at the start was 1.8–2.4 GB free of 16 GB. Each suite ran on its own, with 1–2 workers. No timeout is attributed to memory.

## K. Decisions made without explicit guidance

1. **Content fingerprint inside the revision.**
   - Why: the revision token alone cannot detect an older build's edit.
   - Alternatives considered:
     - a separate `contentHash` field, which is a stored-shape change that main would also carry stale;
     - comparing a stored hash outside the revision;
     - dropping revisions.
   - Chosen: embed the fingerprint in the opaque string. There is no format change, and older builds carry it harmlessly.
   - Consequence: one hash pass per capture or open. Users see no change except that conflicts are kept rather than overwritten.
   - No owner approval needed.
2. **Trailing whitespace excluded from the fingerprint.**
   - Why: main re-serializes without the final newline (scenario F). Otherwise every main save would look like a conflict.
   - Consequence: a change made only to trailing whitespace is not detected. It carries no content.
3. **Unfingerprinted (pre-R2A) revisions are not trusted.**
   - Why: they cannot be proven current.
   - Alternative: trust them as before, which keeps the defect for existing data.
   - Consequence: a capture made against such a revision is retained under Recovered writing instead of applied automatically, once, after upgrade. No writing is lost.
   - Pre-R2A revisions exist only on development and branch builds; production main writes no revisions. No owner approval needed.
4. **Agent deletion: Option A** (keep by default, explicit flag to discard).
   - Chosen over Option B (refuse without the flag) because it keeps existing agent calls working and can never lose writing.
   - The owner may confirm the flag's name, because it is public API.

## L. Release decision matrix

| Issue | Classification |
|---|---|
| Stale-revision unsafe recovery | Fixed (was a technical blocker) |
| Agent silent recovery discard | Fixed (was a technical blocker) |
| Presentation loss on rollback | Accepted limitation, subject to owner acceptance; forward-fix policy |
| Mixed-version ordinary editing last-writer-wins | Accepted limitation |
| WebKit Backspace navigation on non-editable focus | Required manual Safari check; possible future enhancement |
| Real Safari | Owner product decision (support commitment) plus manual check |
| Layout approvals (0 of 8) | Resolved in O: 8 of 8 approved by the owner on 2026-12-10 |
| Captures 2 and 4 stale after `8fc6f52` | Regenerate those two before approval |
| Toolbar with approved layouts | Required verification after approval |
| Vercel scope and settings unknown | Preview configuration prerequisite |
| Preview credential isolation | Preview configuration prerequisite (**blocks Preview**) |
| Preview origin, Worker and CORS update | Preview configuration prerequisite |
| Preview cleanup verification | Required deployed verification |
| Spotify APIs, Analytics, sharing round trip | Required deployed verification |
| Themed-project test failures (7, pre-existing at `1e9a0e7`) | Separate future fix: themed tests or theme styling |
| WebKit Escape-cancel 103 ms vs 100 ms bound (once) | Accepted limitation (test margin); watch |
| Real Spotify playback | Manual check with the owner |
| Sharing global caps can be exhausted; no runtime kill switch | Owner acceptance; possible future enhancement |
| Viewport and Editor focus policy | Owner confirmation |

**Owner decisions.**

| Decision | Current behaviour | Recommendation | Consequence | Before Preview? | Before production? |
|---|---|---|---|---|---|
| Layout approvals | 8 draft, no Layouts control in production | Approve 1, 2, 4, 5, 6, 8 after regenerating 2 and 4; keep 3 and 7 draft | Picker appears with approved entries | No | Yes, if layouts ship |
| Editor focus | 520 × 210 shared default | Retain | None | No | Confirm |
| Viewport policy | Responsive toolbar, ≥ 760 supported | Adopt the table in G | Stated support boundary | No | Yes |
| Safari | Engine-tested only | Best-effort until the manual check passes | Support wording | No | Yes |
| Rollback limitation | Presentation lost on rollback | Accept; forward-fix | Rollback is safe for content only | No | Yes |
| Agent discard flag | `discardRecoveredWriting` | Accept | Public API name | No | Yes |
| Sharing abuse controls | Per-source and global caps, no runtime switch | Accept for the trial | Global caps can be exhausted | Yes (Preview shares) | Yes |
| Vercel read access | 403 in R1 | Grant read-only project access or complete the checklist | Enables R2B inspection | **Yes** | Yes |
| Preview deployment | Not authorized | Authorize after isolation is verified | R2B | **Yes** | — |

## M. R2B and R2C handoff

- **Candidate commit:** the final R2A commit, given in the final response. If layouts are approved, the candidate is a later commit with only the status changes. Rerun the toolbar, picker and acceptance suites on it.
- **Vercel inspection:** the checklist in H.
- **Origin:** the branch alias, read from Vercel.
- **Infrastructure changes (owner-authorized, R2B):**
  1. Branch-scoped Preview variables, as listed in H.
  2. A test-bucket-only R2 token.
  3. The Preview Worker's `BOARD_SHARE_ALLOWED_ORIGIN` set to the alias.
  4. Test-bucket CORS set to the alias.
  5. A Deployment Protection decision.
  6. Optionally, activate the Preview branch schedule. Otherwise test cleanup manually.

**Sequence:**
1. Inspect, read-only.
2. Create the test-only token.
3. Push the branch, with sharing unconfigured for the branch.
4. Read the alias.
5. Configure the Worker, CORS and variables.
6. Redeploy.
7. Verify that sharing works against the test bucket, and that the production bucket is unchanged.

**Conditions to authorize deployment:**
- isolation verified;
- owner authorization recorded;
- no production variable shared with Preview.

**Deployed acceptance (R2C):**
- the I procedures;
- Spotify search;
- analytics separation;
- share round trip, expiry and manual cleanup;
- recipient access under protection;
- production hygiene on the deployed bundle.

**Evidence:**
- deployment ID and commit;
- variable names and scopes (no values);
- Worker and CORS configuration;
- request logs for cleanup;
- screenshots and notes from the manual checks.

**Proceed to R3 when** R2C passes and the owner has made the production decisions in L.

## N. Final determinations

1. **R2A implementation:** complete.
2. **Mixed-version Writing recovery:** safe. Stale revisions can no longer cause automatic overwrite, which was reproduced with actual builds and fixed.
3. **Existing-user upgrade:** safe. Production main users have no revisions; their writing, boards, assets and archives are unchanged (scenario A).
4. **Canvas rollback:** content-safe. Presentation facts and composition protection are lost; forward-fix is recommended.
5. **Agent destructive operations:** safe by default. Discarding recovered writing needs an explicit flag.
6. **Browser limitations:** no failing automated case. Real Safari and Backspace on non-editable focus need a manual check.
7. **Product acceptance:** pending owner decisions.
8. **Catalogue:** 0 of 8 approved at first; 8 of 8 approved by the owner on 2026-12-10 (see O).
9. **Automated regression:**
   - Vitest 954/954 and scripts 13/13.
   - Default Chromium project 577/577. The 7 themed-project failures predate R2A.
   - Firefox/WebKit 291/292, with one timing-margin flake that passed on repeat.
10. **Technical release candidate:** accepted as a technical checkpoint; the layout candidate awaits approval.
11. **Operational Preview readiness:** not ready (Vercel scope, isolation and origin).
12. **Production release readiness:** not ready (Preview, R2C, owner decisions).

## Required final questions (§71)

1. Yes. Main keeps the stored `revision` when it saves new content.
2. It did before R2A (scenarios B, D, E). It cannot now: the revision is trusted only while its fingerprint matches the content.
3. Yes. Production builds of `7f32491` and of this branch before and after the fix were used on one disposable profile.
4. No. It needs proof that the content is still the content the token was issued for; that proof is now the fingerprint.
5. The committed identity is the revision only while `revisionHolds`. Otherwise it is a legacy hash of the actual content, which no capture's base can match.
6. Yes. Pending revisions get the same check (controlled test).
7. Yes. The decision is made again inside the IndexedDB transaction, and a race test confirms it.
8. Yes (scenarios A and F, plus the 46 existing recovery tests).
9. Yes. v1 and v2 captures are read. Captures based on pre-fingerprint revisions are retained for retrieval, not applied.
10. No.
11. No. 0.4 ms at 200,000 characters and 7.6 ms at 3.6 million, once per capture or open.
12. Each ordinary save replaces the note (last-writer-wins). Recovery copies are not affected.
13. Simultaneous editing in old and new tabs (last-writer-wins). The old build cannot show the new build's Recovered writing. Presentation facts are dropped by old Canvas saves.
14. Yes.
15. Ordinary geometry is kept. A panel saved while full screen or focused stores that size as ordinary.
16. Yes, after a rollback: full screen permanently, focus by fallback to its default size.
17. No.
18. Forward-fix. Roll back only for content-safety or availability emergencies, accepting the presentation loss.
19. Not any more. It did before R2A.
20. `discardRecoveredWriting: true` on `note.delete`. It affects only that note's copies.
21. Yes.
22. A test timing defect: WebKit's slow `keyboard.type` hid the brief failed state, and the quota part used up a fixed fault count. The app shows Not saved within about 2 ms.
23. Yes. 1019–1031 ms between saves against a 1 s maximum wait.
24. One Ctrl+wheel produced two zoom steps, and the test read the camera between them. Storage is correct.
25. Playwright WebKit navigates back on Backspace even on a plain page with no app. The app does not cause it and does not suppress it. Real Safari is unverified.
26. No. Every icon renders and every control keeps its accessible name.
27. Test defects. It did not reproduce; a controlled barrier now removes the race.
28. Shared 520 × 210 focus default, resizable, kept apart from ordinary size, restored on leave.
29. ≥ 760 px supported; 360–759 px reachable; below 360 px not supported; mobile deferred.
30. None.
31. Not verifiable until approval. The matrix is in G.
32. No.
33. No.
34. Authorized manual cleanup against the test bucket only. Check that expired synthetic shares are removed, unrelated objects remain, and unauthorized calls get 401.
35. No. Vercel Schedules support Preview branches, but those schedules start inactive. Legacy crons are production-only.
36. Yes, for creation and link resolution. The limits are per source (HMAC of the IP) and global, through an R2 ledger.
37. 32 MiB per archive and 50 MiB unpacked; 4 per 15 minutes and 12 per day per source; 100 per day and 20 pending globally; 512 MiB active per day; 24-hour expiry.
38. No.
39. The test-only R2 token, branch-scoped Preview variables, the Preview Worker origin, test-bucket CORS, and a Deployment Protection decision.
40. The docs commit that follows `1b22298`, which is the final commit on `feature/canvas-layout-presets`. The production source equals `4167996`.
41. Vitest 954/954; scripts 13/13; Chromium 1,713 passed, 7 failed (themed projects, all pre-existing at `1e9a0e7`), 12 skipped; Firefox/WebKit 291 passed, 1 failed (a WebKit timing-margin flake, 6/6 on repeat), 16 skipped; production build and hygiene pass.
42. None technical. Preview isolation blocks deployment, not the candidate.
43. See the table in L.
44. No.
45. Yes, as technical work. Owner decisions remain.
46. Not yet. It needs Vercel read access and confirmed credential isolation first.
47. No.
48. The owner grants read-only Vercel access (or completes the checklist) and confirms a test-bucket-only R2 token. Then R2B inspection, then the owner's layout decisions.

## O. Addendum after owner review (2026-12-10)

**Layout approval.**
- The owner approved all eight draft layouts on 2026-12-10, as drawn.
- This includes 3 and 7, which R1 had recommended keeping as draft. It also includes 2 and 4, whose captures predate `8fc6f52`. The owner approved them on the live app, not on those captures.
- Change: in `src/layoutCatalogue.ts`, all eight `status` values went from `draft` to `approved`, with a dated comment. No geometry changed.
- Tests updated to the new state:
  - `layoutCatalogue.test.ts`
  - `layoutMatching.test.ts`: production now offers the full catalogue.
  - `production-hygiene`: exactly 4 layouts per ratio, with no Draft label.
  - `layout-picker` A: no Draft label.

**Toolbar overflow (owner report).**
- Symptom: with a hidden Music panel playing (Music paused and Show in the toolbar) and wide-lettered themes such as Ukiyo, the top toolbar ran out of room. ··· was covered by Add panel, and the right end left the window.
- Reproduced: in all 14 themes, controls overlapped at 1024–1280 px, and Settings left the window at 900 px.

**Toolbar changes.**
- **Add panel moved into ···** (owner's choice):
  - The Panels column of the ··· menu now opens with an "Add panel" section: Images, Notes and Music.
  - The same rules apply as before: Music is a singleton; Notes is hidden while Writing is the page in Editor mode; there is no video entry.
  - `CanvasViewControls.tsx` and its CSS were removed.
  - This frees about 100–130 px of the toolbar for the planned register / log-in button.
- **Hidden-music buttons compact below 1600 px.** Music paused and Show become icon buttons with accessible names, like Pan.
- **Crowding guard.**
  - `AppChrome` measures whether the controls fit on one row, with the board name at its 48 px minimum. If they do not, it sets `.app-chrome.is-crowded`, which wraps the bar the way it already wraps below 900 px.
  - The bar is re-measured when it or its controls change size or content.
  - Wrapping is now the last resort, never overlap or clipping.

**Measured result** (probe in `docs/diagnostics/r2a/probe-toolbar-themes.spec.ts.txt`: 14 themes, 8 widths, short and long board names):
- 0 overlaps and 0 controls outside the window.
- Without hidden music: one row at ≥ 900 px in every theme.
- With hidden music: one row at ≥ 1024 px in every theme, and at 900 px in every theme except Ukiyo.
- Spare toolbar room at 1024 px is ≥ 113 px in every measured theme (`probe-toolbar-spare.spec.ts.txt`), enough for a log-in button.
- Regression test: `music-discovery` "R2A reported case…", Ukiyo at 1670–760 px. It fails without the guard and passes with it.

**Verification.**

| Check | Result |
|---|---|
| Vitest / script tests | 954/954, 13/13 |
| `npm run build` | passes |
| Complete Chromium suite: 3 projects, 2 workers, 2.5 h | 1,710 passed, 13 failed, 12 skipped |
| — of the 13: pre-existing, listed in F/J | 5 failures in 3 tests: `panel-headings:29` ×2, `presentation-publication:297`/`:427`, `music-discovery:170` (paper) |
| — of the 13: load flakes (all pass when rerun alone) | `composition-protection:311`, `:348`; `shared-presentation:197` ×2 (paper); `multi-tab-persistence:73` (paper; then 3/3 passes) |
| — of the 13: environment | `notes-editor:1207` ×3: the new tab cannot reach example.com from this machine (curl gets no response) |
| Themed `toolbar-layout:4` (pre-existing failure in J) | now passes in all three projects |
| Production build (`vite preview`) | `production-hygiene` passes: 4 + 4 approved layouts, no Draft label. `toolbar-layout`: all layout assertions pass; only the known CORS and analytics console errors remain. Picker and acceptance suites need development-only test handles, so they run only on the development server, where they pass. |
| Firefox / WebKit | Not rerun after this change |

## P. Addendum: the pre-existing themed failures (2026-12-10)

Commit `f09047e` clears the five failures that J lists as predating R2A. The causes were these:

| Test | Cause | Fix |
|---|---|---|
| `panel-headings:29` (terminal, paper) | Test defect: it hard-coded the standard 21 px heading. Terminal sets the compact scale (18 px) and Paper the spacious one (25 px) by design. | The test expects the size of the page's own type scale. It still checks one size across panels. |
| `music-discovery:170` (paper) | Test defect: it assumed a dark starting theme. Paper is light and correctly shows the black logo. | The test sets a dark theme first, then Paper. |
| `presentation-publication:297` (terminal) | Test geometry: the paused-canvas notice is taller in Terminal's wide lettering and covers the Writing panel's actions button. | The test opens the button by keyboard. |
| `presentation-publication:427` (terminal) | **App defect:** the toolbar's status message had nothing to press but took clicks meant for the notice's Reload page button, and was squeezed into a column about 110 px wide. | `.board-toolbar-error` in `app-chrome.css` now ignores the pointer and keeps its own width. |

**Verification.** Each affected spec passes in all three Chromium projects: `panel-headings` 2/2, `music-discovery` 30/30, `presentation-publication` 9/9. A wider run of 160 related tests also passed, apart from five `lifecycle-safety` tests that failed under load and passed on their own. `npm run build` succeeds. The full 2.5-hour suite was not repeated.

**Open cosmetic point.** In Terminal, while the canvas is paused, the notice still covers the top of the Writing panel's header. The notice's position was not changed; it is a design decision.

**Effect on the J counts.** The 7 themed failures listed in J no longer apply. Of the 13 failures in the O run, the other 8 stand: 5 load flakes (each passed alone) and 3 that cannot reach example.com from this machine.
