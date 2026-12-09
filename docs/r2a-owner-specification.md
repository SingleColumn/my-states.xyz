# R2A — Final compatibility verification, targeted corrections and product acceptance

## 1. Objective

Prepare the accumulated `feature/canvas-layout-presets` branch of my-states.xyz for an explicitly authorized Preview deployment.

The R1 release-readiness exercise has been completed and its principal corrections have been accepted.

The authoritative report is:

`docs/r1-application-release-readiness-report.md`

R2A has five objectives:

1. Verify and, where necessary, correct specific deployment-compatibility risks identified during R1.
2. Resolve remaining material browser-verification questions.
3. Confirm that destructive agent operations do not silently discard independently retained recovered Writing.
4. Prepare the final product decisions and layout catalogue for owner acceptance.
5. Establish a verified release-candidate checkpoint and a precise handoff for Preview configuration and deployment.

This is a bounded release-preparation exercise.

Do not reopen the presentation, layout or local persistence architecture.

The principal requirement is:

**Ensure that deployment of the new application version does not introduce avoidable loss of existing user content, unsafe recovery behaviour or regressions in supported workflows.**

Do not push, merge, deploy or modify infrastructure during R2A.

---

# Part A — Repository and baseline

## 2. Repository and worktree

Continue using:

- Repository: `https://github.com/SingleColumn/my-states.xyz`
- Branch: `feature/canvas-layout-presets`
- Worktree: `C:\local-dev\my-states-canvas-layout-presets`

The final R1 documentation commit hash was not included in the report supplied for review.

Establish the actual starting HEAD rather than assuming it is `55a20a4`.

The expected R1 production checkpoints are:

| Commit | Description |
|---|---|
| `4f5eeb9` | P3B — Canvas durability implementation |
| `73abe31` | Preserve permanent board-write rejection status |
| `c6b608b` | Remove production editor debug handle |
| `32ba39f` | Correct WebKit keyboard ownership during Canvas gestures |
| `539fc91` | Replace obsolete Music sign-in tests |
| `886c09c` | Reconcile Editor focus-window tests |
| `f7b629d` | Responsive toolbar wrapping |
| `55a20a4` | Long-board-name toolbar correction |
| Final R1 documentation commit | Establish actual hash |

Before proceeding:

1. Verify the current branch and worktree.
2. Establish the complete starting commit hash.
3. Verify all earlier accepted checkpoints remain in the ancestry.
4. Inspect the complete working tree status.
5. Preserve existing reports and diagnostics.
6. Establish the current divergence from `origin/main`.
7. Identify whether main has changed since the R1 inspection.
8. Verify the installed dependency and storage-format versions.
9. Confirm composition-preserving sharing remains enabled.
10. Confirm the original development worktree remains unaffected.

The original worktree is:

`C:\local-dev\music-images-canvas`

Its previously reported unrelated changes must remain untouched, including:

- `src/styles/images.css`
- `.worktrees/feature-user-auth`

Do not reset, rebase or discard unrelated work.

Read-only remote repository inspection and fetching metadata are permitted.

Do not merge main into the feature branch.

Do not push any branch.

Do not trigger deployment.

## 3. Preserve existing formats and dependencies

Verify and retain:

| Component | Expected version |
|---|---|
| tldraw | 3.15.6 |
| Milkdown | 7.22.1 |
| React | 18.3.1 |
| Vite | 5.4.21 |
| Vitest | 4.1.10 |
| TypeScript | 5.9.3 |
| idb | 8.0.3 |
| Playwright | 1.63.0 |
| IndexedDB database | Version 3 |
| Board schema | Version 2 |
| Board archive | Format 3 |
| Canvas presentation recovery | Version 1 |
| Writing recovery records | Version 2, reads version 1 |

Do not upgrade dependencies.

Do not introduce a database migration or archive-format change.

An additional optional local recovery field, or a local recovery-record format adjustment, may be considered only if the mixed-version investigation demonstrates a specific requirement.

Any such change must preserve access to existing recovery records.

Do not change formats speculatively.

## 4. Required reference material

Read in full:

- `docs/r1-application-release-readiness-report.md`

Read the relevant sections of:

- `docs/persistence-p2-writing-durability-implementation-report.md`
- `docs/persistence-p2f-writing-final-hardening-report.md`
- `docs/persistence-p2f-final-corrections-report.md`
- `docs/persistence-p3b-canvas-durability-implementation-report.md`
- `docs/stage-1-step-5B-lifecycle-persistence-implementation-report.md`
- `docs/stage-1-step-6B-portability-implementation-report.md`
- `docs/stage-2D-canvas-layout-feature-acceptance-report.md`
- `docs/board-sharing-production-configuration.md`

Pay particular attention to R1 sections:

- C — Persistence rejection.
- D — Production hygiene.
- E — Keyboard and focus.
- G — Editor-mode behaviour.
- H — Toolbar and viewport support.
- J — Layout catalogue.
- K — Upgrade and rollback.
- L — Sharing and deployment readiness.
- N — Final regression results.
- P — Release-readiness decision matrix.
- Q — R2 handoff.

Reuse existing diagnostics under:

- `docs/diagnostics/r1/`
- `docs/diagnostics/r1-layout-review/`
- `docs/diagnostics/persistence-p2f/`
- `docs/diagnostics/persistence-p3a/`
- Other relevant existing diagnostic directories.

Do not repeat completed broad assessments.

---

# Part B — Mixed-version Writing recovery

## 5. Background

R1 exercised an upgrade from repository main `7f32491` to the release candidate, followed by rollback to main and another upgrade.

The report establishes that:

- Main can read and modify notes created or modified by the candidate.
- Main preserves the optional `revision` field when updating an existing note's content.
- Consequently, main can modify the note while leaving its revision token unchanged.

The last behaviour creates a potential compatibility risk.

Writing recovery uses committed revision identity to establish whether a recovery capture can safely be applied.

A revision token is only sufficient if every relevant writer changes it whenever the corresponding authoritative content changes.

Older application versions do not necessarily satisfy that requirement.

This is an inferred risk from R1's actual storage findings.

Do not describe unsafe recovery as a demonstrated defect until it has been reproduced.

## 6. Required safety invariant

**Automatic recovery must not overwrite independently committed newer Writing merely because an older application version preserved a stale revision token.**

If safe recovery cannot be established:

- Preserve the committed note.
- Preserve the recovery capture.
- Make the recovery capture independently retrievable.
- Do not silently overwrite either version.

This is consistent with the previously approved Writing recovery policy.

## 7. Inspect actual revision and recovery behaviour

Inspect:

- `src/noteRevision.ts`
- `src/noteLineage.ts`
- `src/noteRecovery.ts`
- `src/notesState.ts`
- `src/storage.ts`
- `src/RecoveredWriting.tsx`
- Other actual note persistence and recovery callers.

Establish:

1. How a committed note revision is generated.
2. Which fields constitute the authoritative persisted note content.
3. How legacy notes without a revision are identified.
4. How `baseRevision` is established.
5. How pending same-lineage revisions are represented.
6. How recovery determines whether the committed base remains compatible.
7. Whether content is independently validated when a revision token exists.
8. Whether Markdown, structured editor content and title metadata are treated consistently.
9. How `recoveredFrom` affects an applicable recovery decision.
10. How old-version note saves preserve or remove optional fields.

Do not assume the documented field names exactly match the current implementation.

## 8. Reproduce the proposed failure sequence

Use genuine IndexedDB records and actual application implementations.

Construct:

1. The release candidate saves note content A with revision R1.
2. The release candidate produces newer unsaved content B.
3. Content B is captured for recovery against the committed base R1.
4. An older application instance saves independently edited content C.
5. The older writer preserves R1.
6. The release candidate starts recovery.
7. Recovery examines the stored note and capture.

Inspect:

- Actual stored content.
- Actual revision.
- Recovery-record identity.
- Recovery classification.
- Conditional transaction outcome.
- Final committed note.
- Retained recovery records.

Required outcome:

Content C must not be automatically overwritten by B merely because its revision still equals R1.

If the current implementation is already safe, establish why and add permanent regression coverage.

## 9. Use actual historical builds

Where practical, reproduce the sequence using production builds of:

- Main `7f32491`, or the verified actual production baseline.
- The current release candidate.

Use an isolated persistent browser profile.

Both builds must use the same test origin so they access the same browser storage.

A disposable detached worktree is permitted for historical comparisons.

Do not alter the original development worktree.

Controlled storage-level experiments may supplement the actual-build tests, but distinguish those results.

A manually constructed stale revision is useful for deterministic coverage; it is not sufficient by itself to establish actual mixed-version application behaviour.

## 10. Required compatibility scenarios

Investigate the following representative cases.

### Scenario A — Ordinary upgrade

An existing production note has no revision token.

The candidate opens it, edits it, saves it and subsequently recovers valid unsaved Writing.

Required: ordinary upgrade and first recovery work.

### Scenario B — Stale base revision

The old version changes committed Writing without replacing the revision.

Required: incompatible recovery is retained rather than automatically overwriting the changed note.

### Scenario C — Stale intermediate revision

An intermediate same-lineage save commits.

An older application then changes its content while preserving that intermediate revision.

Required: recovery must not incorrectly accept the modified note as a legitimate intermediate commit from the originating lineage.

### Scenario D — Rollback followed by re-upgrade

A recovery capture exists.

The application rolls back to main, where the note is edited.

The release candidate is opened again.

Required: incompatible content remains protected.

### Scenario E — Concurrent old and new tabs

An older tab remains open during upgrade.

It commits Writing after the newer tab has captured recovery.

Required: conditional recovery must recognize applicable content incompatibility.

### Scenario F — No material content change

An older version writes the note record without materially changing the authoritative Writing.

Establish whether safe automatic recovery should remain possible.

Do not unnecessarily classify harmless metadata changes as competing Writing.

### Scenario G — Deletion

The old version deletes the note or board while a recovery capture exists.

Required:

- No resurrection.
- Applicable retained Writing remains independently retrievable.
- Conditional recovery does not recreate deleted records.

## 11. Correct only a demonstrated weakness

If revision-only validation is insufficient, investigate a bounded addition of content identity.

One possible design is to associate the committed revision with a fingerprint of the authoritative note content.

This is an illustrative approach, not a prescribed implementation.

Assess:

- Which fields determine content identity.
- How structured document content and Markdown relate.
- Whether document attributes or note titles must participate.
- Whether existing legacy-note fingerprinting can be reused.
- Whether pending intermediate revisions need corresponding content identities.
- Whether an additional optional field is required.
- How existing recovery captures without that field remain retrievable.

Prefer the smallest solution that establishes the necessary safety invariant.

Do not introduce a general multi-version synchronization protocol.

## 12. Preserve atomic conditional recovery

Any additional compatibility validation must participate in the conditional recovery decision.

Do not implement:

1. Read the stored content.
2. Compare its fingerprint.
3. Later perform an unconditional note write.

The comparison and application must retain the existing transactional safety properties.

Another writer must not be able to invalidate the checked committed state between validation and recovery application.

Do not introduce asynchronous processing that inadvertently allows an IndexedDB transaction to close before its required conditional write.

Preserve the actual transaction semantics.

## 13. Preserve lifecycle performance

If content fingerprinting is required, avoid adding unnecessary work to every keystroke or lifecycle capture.

In particular:

- Do not serialize a 3.6-million-character picture note repeatedly during ordinary typing.
- Do not introduce an asynchronous pagehide dependency that prevents synchronous recovery capture.
- Reuse already-known committed content identity where appropriate.
- Measure any additional capture, save-preparation or recovery cost.
- Preserve the approved recovery quota policy.

The earlier valid recovery copy must never be removed merely to attempt storing a replacement.

Do not revive the rejected set-aside mechanism.

## 14. Preserve existing recovery compatibility

If older recovery records lack sufficient information to establish safe automatic application:

- Retain their content.
- Apply them automatically only when safety can be established.
- Otherwise expose them through Recovered writing.
- Do not silently discard unique unsaved content.
- Do not rewrite an older mutable capture in a way that reintroduces the P2 concurrency races.

The release candidate's recovery implementation has not yet been publicly deployed.

A comprehensive migration architecture is therefore unnecessary.

Nevertheless, existing local development recovery copies must remain accessible.

## 15. Limits of mixed-version support

Distinguish two different requirements.

### Recovery-induced overwrite

A recovery mechanism must not introduce an unsafe overwrite that would not otherwise occur.

This is within R2A scope.

### Ordinary simultaneous old- and new-version editing

Ordinary saves retain the existing last-writer-wins behaviour.

An older tab may still perform an ordinary write after a newer tab commits.

R2A is not required to introduce collaborative editing or comprehensive mixed-version write coordination.

Do not claim complete mixed-version support merely because conditional recovery is safe.

## 16. Required verification

Add permanent tests where appropriate for:

- Stale base revision.
- Stale intermediate revision.
- Actual incompatible content.
- Matching content.
- Legacy notes without revisions.
- Existing recovery-record compatibility.
- Conditional transaction concurrency.
- Deleted notes and boards.
- Ordinary valid recovery.
- Rich Writing fidelity.
- Large-note performance.
- Recovery retry.
- Independent retained-copy retrieval.

Verify the existing Writing durability suite.

Where a material production correction is required, include representative production-build and cross-browser verification.

Do not reopen unrelated Writing persistence decisions.

---

# Part C — Canvas rollback and mixed-version presentation

## 17. R1 findings

R1 establishes that:

- The new candidate can open existing main-branch boards.
- Main can subsequently reopen boards saved by the candidate.
- Main drops `local.presentationRecovery` when it saves a board.
- Main ignores additional portable presentation information in shared-as-composed archives.

The report describes rollback as content-safe, with loss of presentation restoration facts.

That conclusion needs a more precise description of the affected presentation states.

Losing restoration facts can potentially mean losing a user's previously composed ordinary geometry.

## 18. Required rollback fixtures

Use representative boards containing:

1. Ordinary manually arranged panels.
2. A manually resized Music panel.
3. Composition-protected Music geometry.
4. A focused panel.
5. A full-screen panel.
6. Search-collapsed Music.
7. A supported nested temporary presentation.
8. Hidden panels.
9. Independent Writing, Images and Music content.

Choose a proportionate representative fixture set.

Do not test every theoretical combination.

## 19. Actual rollback sequence

For each relevant fixture:

1. Establish ordinary geometry and presentation state in the candidate.
2. Enter the applicable temporary presentation.
3. Save the coherent state.
4. Record the ordinary and temporary geometry and restoration facts.
5. Open the board using main.
6. Perform a legitimate board save.
7. Inspect the stored record.
8. Reopen using the candidate.
9. Attempt the applicable restoration operation.

Record:

- Whether Writing remains intact.
- Whether resource identities remain intact.
- Whether panel identities remain intact.
- Whether ordinary geometry is retained.
- Whether temporary geometry becomes the ordinary geometry.
- Whether the panel can be restored.
- Whether sizing provenance remains effective.
- Whether Music composition protection survives.
- Whether the resulting board remains usable.

Do not describe all geometry-related loss as merely cosmetic.

## 20. Mixed-version tabs

Exercise one representative scenario where:

- The candidate saves a board containing presentation recovery.
- An older tab subsequently performs an ordinary Canvas save.
- The candidate reopens the board.

Determine the actual consequences.

Do not introduce new board revisions or Canvas recovery records to solve general mixed-version editing.

The purpose is to understand deployment and rollback risk.

## 21. Recommend an operational rollback policy

Distinguish:

- Safe upgrade.
- Content-preserving but presentation-lossy rollback.
- Conditions that could cause Writing recovery conflicts.
- Ordinary last-writer-wins behaviour.
- Emergency production rollback.
- Forward-fix deployment.

Prefer an operational forward fix when practical if rollback would lose restoration information.

Do not claim that advising users to reload old tabs provides a technical guarantee.

Assess whether an existing update notice or deployment-version mechanism can communicate the need to reload without introducing substantial new infrastructure.

If no such mechanism exists, document the limitation.

Do not implement an application-wide version-coordination system without owner approval.

## 22. Acceptance

A documented loss of temporary presentation restoration during rollback may be acceptable if:

- It is accurately characterized.
- Existing Writing and resources remain intact.
- Normal upgrade is safe.
- Recovery does not introduce an unsafe Writing overwrite.
- The owner understands the operational consequences.

A demonstrated unsafe automatic Writing overwrite is not an acceptable release limitation.

---

# Part D — Agent interface and recovered Writing

## 23. Retain the intentional production interface

R1 establishes that:

`window.myStates`

is an intentional, documented agent-facing interface.

Retain it in production.

Do not remove or hide it merely because it exposes application commands.

The existing removal of `window.__spike` remains approved.

## 24. Investigate destructive agent commands

Inspect the actual implementation of:

- `canvasApi.ts`
- The `window.myStates` dispatch surface.
- Note-deletion commands.
- Board-deletion commands.
- Recovery cleanup.
- Permanent persistence-rejection handling.
- Unsafe Canvas containment.

Earlier recovery work distinguished:

- Deliberate deletion through the UI.
- Independently retained recovery content.
- Recovery captured after a deletion boundary.

The UI informs users when deletion also discards recovered Writing.

Determine whether the agent interface provides equivalent protection.

## 25. Required product-safety principle

Deleting the authoritative note or board does not necessarily mean that the user or agent intended to discard independently retained recovered Writing.

An agent deletion command must not silently expand its scope to include unresolved recovery content that was not explicitly authorized for discard.

Investigate the actual command contract before making changes.

Do not introduce a broad permissions system.

## 26. Recommended bounded policy

If the existing interface silently removes unresolved recovery copies, prefer one of the following bounded approaches:

### Option A — Preserve recovery by default

Delete the intended authoritative note or board.

Retain unresolved recovery independently unless its discard is explicitly requested.

### Option B — Require explicit destructive authorization

If unresolved recovery exists, refuse the broader deletion until the caller explicitly authorizes discarding the relevant recovery content.

Prefer Option A if it is compatible with the existing command contract.

If an API change is required, preserve existing legitimate callers where possible.

Document any intentional difference between UI confirmation and agent command semantics.

Do not require confirmation for every ordinary non-destructive agent command.

## 27. Agent deletion tests

Verify representative:

- Note deletion without recovery.
- Note deletion with unresolved recovery.
- Board deletion containing several retained recovery captures.
- Explicitly authorized recovery discard, if supported.
- Capture created by another tab after the deletion boundary.
- Stale-tab Writing following deletion.
- Unsafe Canvas state.
- Permanent persistence rejection.
- Agent command error reporting.

Inspect actual IndexedDB and localStorage records.

Ensure:

- No deleted record is automatically recreated.
- Unreviewed recovery is not silently discarded.
- Applicable errors are accurately reported.
- The agent does not report successful persistence when a write was rejected.

Retain normal application and agent functionality.

---

# Part E — Remaining browser failures

## 28. Applicable R1 results

The final R1 report records:

- Chromium: 570 tests in the complete run, 565 passed, 3 failed, 2 skipped.
- One actual toolbar regression subsequently corrected in `55a20a4`.
- The other two Chromium failures passed on rerun.
- Firefox and WebKit combined: 286 tests, 266 passed, 7 failed, 13 skipped.

R1 establishes that the outstanding Firefox and WebKit behaviours also occurred without the R1 production corrections.

That is useful causality evidence.

However, a pre-existing defect is not automatically suitable for release.

Investigate the following specific issues proportionately.

## 29. WebKit Writing save-status failure

Relevant test:

`writing-durability.spec.ts:411`

The reported failure is that Not saved does not appear within approximately three seconds after automatic retries in WebKit.

Writing remains available according to later assertions.

The actual cause is unestablished.

### Required investigation

Measure:

- Initial write failure.
- Each actual retry start.
- Each retry outcome.
- Retry exhaustion.
- Save-status changes.
- Queue and generation state.
- Browser timer delays.
- Actual DOM label.

Determine whether:

1. The test expects status too soon.
2. WebKit timer scheduling delays retries.
3. The application incorrectly reports Saving.
4. The application incorrectly reports Saved.
5. The actual failed state is not published.
6. An unrelated operation clears the failure.

The retry schedule uses successive delays of 0.5, 1, 2 and 4 seconds. The cumulative retry time and actual transaction duration must be considered when evaluating a timeout.

### Required outcome

The indicator must truthfully communicate the latest applicable persistence state.

Do not accept incorrect status simply because recovery preserves the Writing.

If the application is correct, correct the test's timing methodology.

If a product defect exists, implement the smallest correction and retain permanent coverage.

Do not reopen the Writing scheduler or recovery architecture.

## 30. WebKit sustained-gesture persistence

Relevant test:

`canvas-durability.spec.ts:202`

The test expects at least three saves during the drag, while WebKit sometimes produces two.

R1 attributes this to browser pointer-event delivery, but the actual scheduling contract deserves verification.

Measure:

- Actual accepted Canvas changes.
- Time of the first uncaptured change.
- Maximum-wait scheduling deadlines.
- Actual timer execution.
- Capture completion.
- Queue delay.
- Transaction completion.
- Gesture completion.

The approved contract is:

- During a relevant active gesture, the scheduler uses a 1-second maximum scheduling wait.
- A completed gesture promptly schedules the final coherent state.
- Continuous accepted changes cannot indefinitely postpone every capture.
- Actual committed writes are subject to browser and transaction timing.

Do not treat a fixed count of writes as the sole product requirement.

If WebKit produces fewer accepted changes or executes tasks later, establish that experimentally.

If the scheduler misses applicable deadlines under normal execution, correct the actual defect.

Do not introduce synchronous Canvas recovery.

## 31. WebKit camera persistence

Relevant test:

`boards.spec.ts:116`

R1 reports approximately six failures in twelve repetitions on both pre-R1 and R1 source, with a zoom mismatch of approximately 0.96 versus 1.06.

This is not a rare isolated event.

Determine whether the difference arises from:

- The camera save not committing before reload.
- Camera capture timing.
- Viewport dimensions.
- Browser rendering or scaling.
- Startup camera restoration.
- Automatic fit behaviour.
- Zoom quantization.
- Test synchronization.
- Another established mechanism.

Inspect stored camera state independently before reopening.

Distinguish:

- Incorrectly persisted camera.
- Correctly persisted camera subsequently adjusted during initialization.
- Correct product behaviour with an incorrect test expectation.

Correct a demonstrated bounded defect if practical.

Do not redesign camera persistence or alter the approved camera policy.

If the behaviour remains unresolved but affects only view preference, report its frequency, consequences and release recommendation.

## 32. WebKit Backspace navigation

Relevant test:

`editor-mode-zoom.spec.ts:85`

R1 reports that pressing Backspace while a toolbar button owns focus can cause backward navigation in Playwright WebKit.

The report suggests that actual Safari may behave differently, but that has not been verified.

Investigate:

- Whether browser navigation is actually triggered.
- Whether an application key handler contributes.
- Whether the behaviour occurs only in the automation environment.
- Whether pending user work remains protected.
- Whether a bounded application event-handling correction is appropriate.

Do not globally suppress Backspace.

Preserve:

- Writing editing.
- Form inputs.
- Canvas deletion.
- Legitimate browser navigation.
- Keyboard accessibility.

If actual Safari verification is unavailable, retain the limitation and a precise manual procedure.

Do not claim that Safari is unaffected.

## 33. tldraw CDN errors

Relevant test:

`toolbar-menu-columns.spec.ts:7`

R1 reports:

- Firefox cross-origin loading errors.
- WebKit HTTP 403 responses.
- A test failure caused by the no-console-errors assertion.

Determine:

- Which actual assets fail to load.
- Whether toolbar icons become missing or unusable.
- Whether essential controls remain identifiable and accessible.
- Whether the failure is caused by network conditions or application configuration.
- Whether existing supported tldraw configuration provides a bounded correction.

An external asset failure is not automatically irrelevant if it makes application controls unusable.

Do not broadly suppress console errors.

If the controls remain fully usable and the failure is external, make the test distinguish that specific external condition from application errors.

Do not change the tldraw dependency.

## 34. Firefox save-status timing

Relevant test:

`writing-keyboard-focus.spec.ts:160`

R1 reports that the save sometimes completes before the test's not-yet-saved assertion.

Use controlled persistence barriers or equivalent deterministic synchronization.

Verify the intended focus-preservation property independently of the speed of the save.

Do not change product save timing merely to create a convenient test window.

## 35. Scope and stopping conditions

These are targeted investigations.

Do not repeat historical intermittent tests that have already received proportionate R1 investigation unless new evidence makes them relevant.

For every investigated issue report:

- Actual cause, if established.
- Baseline behaviour.
- Current behaviour.
- Product consequence.
- Correction.
- Permanent regression test.
- Remaining uncertainty.
- Release classification.

Correct demonstrated material defects.

Do not undertake speculative refactoring for unexplained low-impact symptoms.

---

# Part F — Product decisions and existing behaviour

## 36. Editor focus-window policy

The current implemented behaviour is:

- Music focus view uses a default size of 520 × 210 units.
- Canvas and Editor use the same default focus size.
- Focus windows are resizable.
- Focus-specific sizing is maintained separately from ordinary sizing.
- Leaving focus restores the ordinary size.
- Editor operations do not modify Canvas geometry.

The review recommends retaining this behaviour.

Unless the owner explicitly requests a different policy:

- Retain the existing implementation.
- Retain the corrected regression test.
- Do not implement an Editor-specific focus size.
- Do not remove the Editor focus command.
- Do not implement Editor layout presets.

Record the current behaviour as the recommended policy awaiting any necessary owner confirmation.

## 37. Supported viewport policy

The proposed release policy is:

| CSS viewport width | Intended support |
|---|---|
| 760 px and above | Supported desktop editing |
| 360–759 px | Essential controls remain reachable; editing is not optimized |
| Below 360 px | No current support commitment |
| Full mobile-specific editing | Deferred |

Retain the R1 responsive toolbar implementation.

Do not undertake a broad mobile redesign.

Correct the R1 documentation inconsistency concerning browser zoom:

A viewport that is 1440 CSS pixels wide at 100% zoom becomes approximately 720 CSS pixels wide at 200% zoom, all else being equal.

It therefore falls within the reachable narrow-viewport category, not the fully supported 760 px-and-above category.

Also account for available vertical space.

A width threshold alone does not establish that every viewport height provides a complete editing experience.

Do not invent a formal minimum height without evidence.

## 38. Verify toolbar behaviour with approved layouts

R1's actual production build contained no approved layouts.

The Layouts control was therefore absent.

Once the catalogue is approved, verify that production toolbar behaviour remains correct with the real control inventory.

Cover representative:

- Normal board name.
- Long board name.
- 1440 × 900.
- 1280 × 720.
- 1024 × 768.
- 900 px width.
- 760 px width.
- 700 px width.
- 360 × 520 as a narrow diagnostic case.

Verify:

- All essential controls are reachable.
- Menus are correctly positioned.
- Toolbar wrapping remains coherent.
- Layout picker controls remain accessible.
- Canvas framing accounts for toolbar height.
- Keyboard navigation remains functional.

Do not reopen the conditional framing architecture.

---

# Part G — Layout catalogue acceptance

## 39. Current catalogue

All eight layouts remain draft.

The report's recommendations are:

| # | Layout | Recommendation |
|---|---|---|
| 1 | Images + Writing + Music, Classic 16:9 | Approve |
| 2 | Images + Writing + Music, Classic 1:1 | Approve |
| 3 | Images + Writing + Music, Writing-led 16:9 | Revise |
| 4 | Images + Writing + Music, Writing-led 1:1 | Approve |
| 5 | Images + Writing, Balanced 16:9 | Approve |
| 6 | Images + Writing, Balanced 1:1 | Approve; favors shorter Writing |
| 7 | Images + Music, Balanced 16:9 | Revise |
| 8 | Images + Music, Balanced 1:1 | Approve |

These recommendations are not owner approvals.

Do not change catalogue statuses on the basis of the recommendations alone.

## 40. Reuse the existing visual review package

R1 generated:

- Forty individual layout captures.
- Two contact sheets.

The expected directory is:

`docs/diagnostics/r1-layout-review/`

The principal review files are:

- `00-contact-sheet-1440x900.jpg`
- `00-contact-sheet-screenshot-mode.jpg`

Verify these files remain available.

Do not regenerate the complete package unnecessarily.

Provide the owner with:

- Contact-sheet locations.
- Individual image locations for every layout.
- Clear layout IDs.
- The corresponding R1 visual recommendation.
- Any limitations affecting the captures.

Ensure the owner can inspect the actual rendered application rather than only catalogue geometry.

## 41. Do not prescribe unsolicited layout redesigns

Two layouts remain recommended for revision.

### Writing-led 16:9

The R1 concern is excessive Writing line length and a large Writing area relative to the Images and Music column.

### Images + Music 16:9

The R1 concern is the vertically centered Music card with substantial unused space above and below it.

These may be addressed later through the existing visual authoring workflow.

Do not redesign them during R2A unless explicitly authorized.

A reasonable release option is to approve the satisfactory layouts and leave the other two draft.

Do not require all eight layouts to be approved before release.

## 42. Apply explicit owner decisions only

If the owner supplies layout approvals during this exercise:

1. Record the exact approved IDs.
2. Change only the corresponding catalogue statuses.
3. Preserve unapproved entries as draft.
4. Do not modify geometry unless separately authorized.
5. Verify the production picker exposes exactly the approved entries.
6. Verify applicable aspect-ratio filters.
7. Verify missing-slot behaviour.
8. Verify Undo and Redo.
9. Verify conditional framing.
10. Verify persistence and composition protection.

If no approvals are supplied, leave the catalogue byte-identical.

Continue the independent technical work.

Do not pretend that owner approval has been obtained.

## 43. Production acceptance of approved layouts

If actual approvals have been supplied, build the real production candidate and exercise each approved layout using normal user interaction.

Verify:

- Correct panel assignment.
- Correct panel proportions.
- Visibility behaviour.
- Existing hidden-panel restoration.
- Missing slots.
- Undo and Redo.
- Reopening after save.
- Music composition protection.
- Immediate sharing preparation where supported by isolated local fixtures.
- Screenshot-mode rendering.

Do not rely exclusively on a development-only diagnostic handle.

Use externally observable geometry and storage inspection where necessary.

If a production-only property cannot be established through existing automation, identify the specific remaining R2C check.

Do not introduce new production diagnostic access.

---

# Part H — Preview preparation and infrastructure documentation

## 44. Correct the Vercel cleanup assumption

R1 states that the cleanup schedule runs per environment against its own bucket.

Verify current official Vercel documentation concerning Cron Jobs and Preview deployments.

Ordinary Vercel Cron Jobs are associated with production deployments rather than automatically scheduled Preview deployments.

Do not require an automatically scheduled Preview cleanup invocation unless the actual platform configuration establishes that capability.

Correct the R1 handoff documentation accordingly.

The expected Preview cleanup verification is:

- Authorized manual invocation of the cleanup endpoint.
- Test-bucket-only operation.
- Verification that expired synthetic share records are removed.
- Verification that unrelated objects are retained.
- Verification that unauthorized requests are rejected.

Production cron registration and production execution history are separate read-only verification activities.

Do not add another Preview scheduling system merely for testing.

## 45. Preserve existing sharing infrastructure

R1 verified the following Cloudflare resources:

| Resource | Environment |
|---|---|
| `my-states-board-upload` | Production Worker |
| `my-states-board-upload-preview` | Preview Worker |
| `my-states-board-sharing-production` | Production R2 bucket |
| `my-states-board-sharing-test` | Preview R2 bucket |

The Preview Worker and test-bucket CORS were configured for an earlier experiment origin.

The new branch requires an appropriate Preview origin.

Do not change these settings during R2A.

Historical authenticated Cloudflare evidence is available in R1.

Do not repeat infrastructure inspection merely to reproduce the same inventory unless circumstances require it.

## 46. Vercel access and permissions

R1 could not inspect the `robert-tomas-projects` Vercel scope because the connector returned 403.

Do not request broad account permissions automatically.

Prepare the minimum necessary read-only access request or a manual owner checklist.

The verification must establish:

- Actual Vercel project identity.
- Git integration.
- Production branch.
- Preview deployment behaviour.
- Actual deployed production commit.
- Required environment-variable names.
- Applicable environment scopes.
- Branch-specific overrides.
- Preview deployment protection.
- Production cron registration.
- Whether Preview can access production storage.

Do not retrieve, print or include secret values in reports.

If proving isolation requires owner confirmation of credential scope, identify that requirement explicitly.

## 47. Preview environment isolation

Before any branch push that could trigger Vercel deployment, establish that Preview will use:

- The test R2 bucket.
- Credentials restricted to the test bucket.
- The Preview upload Worker.
- A separate Preview session-signing secret.
- The correct Preview origin.
- Appropriate Preview analytics configuration or disabled analytics.

The production Worker and bucket origin restrictions do not establish server-side credential isolation.

A Vercel Preview function using production R2 credentials could bypass browser CORS restrictions.

Treat unverified storage credential isolation as a blocker to authorizing deployment.

## 48. Preview origin strategy

Recommend a stable branch-specific Preview origin.

Determine how that origin can be established using the actual project configuration.

Account for:

- Vercel-generated deployment URLs.
- Stable branch aliases.
- Deployment protection.
- Worker origin allow-lists.
- R2 CORS.
- Vercel function origin validation.
- Anonymous recipient access.

Do not solve dynamic Preview URL handling by using broad wildcard origins.

If a deployment is required before the final URL exists, establish how to perform it safely with isolated or disabled sharing configuration.

Do not assume that the first deployment may safely use existing production settings.

Provide the exact sequencing for R2B.

Do not execute that sequence.

## 49. Supabase scope

R1 establishes that this feature branch does not contain Supabase application code.

Therefore:

- Do not introduce Supabase into the release candidate.
- Do not merge the independent user-authentication worktree.
- Do not require Supabase authentication as an R2C acceptance criterion for this branch.
- Do not modify Supabase configuration.

Authentication and server board storage remain separate future development.

## 50. Anonymous sharing abuse controls

R1 identifies:

- Anonymous share creation.
- Per-share upload tokens.
- A per-IP HMAC pseudonym.
- An individual archive-size limit.
- Server-side verification.
- Expiration and cleanup.

A pseudonymous IP identifier is not itself a rate-limiting mechanism.

Investigate the actual current source and existing configuration sufficiently to establish:

1. Whether share creation is rate-limited.
2. Whether concurrent or outstanding shares are bounded.
3. Whether a client can request repeatedly issued upload authorizations.
4. Whether upload tokens can be reused.
5. Whether incomplete uploads consume resources until cleanup.
6. Whether individual upload-size limits are enforced at all applicable layers.
7. Whether aggregate storage consumption has a practical bound.
8. Whether an existing emergency operator control can disable share creation.
9. Whether existing platform protections materially limit abuse.

Do not conduct load tests against production or Preview infrastructure.

Do not commission a broad new sharing security architecture.

Provide a concise release-risk assessment.

If actual rate limiting remains absent, identify:

- The practical exposure.
- Existing mitigating controls.
- A bounded possible correction.
- Whether the correction is required before production.
- Whether the owner must explicitly accept the residual risk.

Do not describe IP pseudonymization as enforced rate limiting.

Do not implement a new rate-limiting service without authorization.

---

# Part I — Manual acceptance preparation

## 51. Real Music playback

R1 established that the actual Spotify Embed loads and survives representative geometry changes.

It did not verify audible playback.

Prepare a concise owner-facing procedure for:

1. Selecting a playlist.
2. Selecting an individual track.
3. Starting playback without an existing Spotify session.
4. Observing the actual available preview behaviour.
5. Following the Spotify login link.
6. Returning to my-states.xyz.
7. Starting playback again.
8. Establishing whether whole-track playback is available.
9. Entering and leaving Music focus view.
10. Entering and leaving full screen.
11. Resizing the Music panel.
12. Applying an approved layout.
13. Switching boards.
14. Hiding and showing Music.

Record actual provider behaviour rather than assuming login guarantees unrestricted playback.

Do not claim playback continuity across operations that intentionally unmount the player.

Do not request Spotify credentials.

Do not perform authenticated playback without owner authorization.

## 52. Safari support

Actual Safari remains unverified.

Playwright WebKit verification is useful but does not constitute Safari acceptance.

Prepare a focused Safari checklist covering:

- Writing.
- Recovery of interrupted Writing.
- Canvas gestures.
- Keyboard ownership.
- Undo and Redo.
- Backspace behaviour.
- Save-status feedback.
- Camera reopening.
- Music Embed playback.
- Sharing and recipient import.

The review recommends not declaring Safari officially supported until representative actual Safari verification has been completed.

Do not change the application to exclude Safari users.

Distinguish:

- Browser access.
- Automated engine coverage.
- Best-effort compatibility.
- Explicit product support commitment.

## 53. Desktop zoom and display scaling

Prepare representative manual checks for:

- Windows display scaling at 125%, 150% and 200%.
- Actual browser zoom at representative levels.
- Narrow desktop windows.
- Long board names.
- Wrapped toolbar.
- Approved layout picker.
- Conditional framing.
- Writing legibility.
- Music player controls.
- Dialog positioning.

Do not treat synthetic CSS viewport resizing as complete verification of operating-system display scaling.

---

# Part J — Final release-candidate verification

## 54. Verification sequencing

Complete the bounded technical investigations and any necessary corrections before the final full regression run.

If the owner approves layouts during R2A, include those exact approvals before the final candidate verification.

Avoid repeatedly running the complete suite after every small correction.

Use focused tests during implementation.

Run final complete verification once the intended candidate is stable.

If owner layout approval remains outstanding:

- Verify and commit the technical checkpoint.
- Clearly identify that catalogue approval remains pending.
- Do not present that checkpoint as the final approved layout release candidate.
- Specify the additional verification required after catalogue approval.

## 55. Required automated verification

Run against the complete final R2A source and permanent test tree:

- TypeScript checking.
- Full Vitest suite.
- Script tests.
- New mixed-version recovery tests.
- Existing Writing recovery and durability tests.
- New agent-deletion safety tests, where applicable.
- Canvas durability tests.
- Permanent persistence-rejection tests.
- Unsafe-state containment tests.
- Keyboard and focus tests.
- Current Music tests.
- Editor-mode tests.
- Toolbar and menu tests.
- Layout and arrangement tests.
- Automatic Music geometry tests.
- Composition-protection tests.
- Board lifecycle tests.
- Sharing and archive tests.
- Complete Chromium regression suite.
- Focused Firefox verification.
- Focused WebKit verification.
- Production build.
- Representative production-runtime acceptance.

Preserve existing meaningful assertions.

Do not suppress failures solely to obtain a green test count.

## 56. Complete Chromium regression

R1's final complete Chromium run was on `f7b629d`.

The subsequent production CSS change in `55a20a4` received focused but not complete regression verification.

Run the complete Chromium suite against the actual final R2A candidate.

Identify:

- Exact production source revision.
- Exact permanent test tree.
- Total tests.
- Passed.
- Failed.
- Skipped.
- Reasons for every failure or skip.

Do not combine earlier and later results into an artificial clean final run.

## 57. Cross-browser verification

Prioritize Firefox and WebKit coverage of:

- Mixed-version Writing recovery.
- Existing recovery conflicts.
- Writing save-status failures.
- Canvas scheduling.
- Gesture completion and cancellation.
- Camera persistence.
- Keyboard ownership.
- Editor interactions.
- Toolbar reachability.
- Production hygiene.
- Existing current Music functionality.

Repeat the previously failing cases after any applicable correction.

Report actual outcomes.

A surviving browser-specific failure must have an explicit release classification.

## 58. Production-runtime limitations

R1 reported local `vite preview` failures because:

- Spotify search API endpoints are not served by the static production preview server.
- Vercel Analytics resources are not served by that local server.

Do not treat these as verified application defects without evidence.

Equally, do not claim those deployed functions have been verified.

Use controlled fixtures where appropriate to verify application behaviour.

Carry actual deployed API verification into R2C.

Do not deploy merely to eliminate environment-bound local tests.

## 59. Production hygiene

Verify again that the actual production runtime does not expose:

- `window.__spike`
- `window.__presentation`
- Fault-injection interfaces.
- Persistence diagnostics.
- Development-only layout authoring.

Retain the intentional documented `window.myStates` interface.

Verify that any changes made during R2A do not introduce new production test access.

## 60. Existing-user compatibility

Repeat representative upgrade verification after any mixed-version recovery correction.

Verify:

- Existing boards.
- Existing Writing.
- Existing assets.
- Resource identities.
- Existing archives.
- Optional revision and recovery fields.
- Ordinary editing after upgrade.
- Conditional recovery after upgrade.

Use disposable browser profiles.

Do not test on the owner's actual stored boards.

## 61. Performance and resource constraints

If the mixed-version correction introduces additional content validation, measure representative:

- Short Writing.
- 200,000-character Writing.
- Large picture-containing Writing.
- Normal save preparation.
- Lifecycle recovery capture.
- Recovery application.
- Startup.

Compare with the accepted P2F baseline.

Do not repeat the complete P2 performance programme unnecessarily.

Before extensive test execution:

- Record available memory.
- Use appropriate browser worker counts.
- Avoid simultaneous resource-heavy suites.
- Stop disposable processes created by the exercise.
- Do not terminate unrelated owner applications.

Do not attribute timeouts to memory pressure without evidence.

---

# Part K — Release classification

## 62. Material technical blockers

The following should prevent technical acceptance if demonstrated and unresolved:

- Automatic recovery overwrites incompatible committed Writing.
- A mixed-version transition silently discards independently retained Writing.
- A destructive agent command discards recovery without appropriate authorization.
- The application incorrectly reports Saved after an applicable failed write.
- Canvas persistence can indefinitely postpone every capture during normal sustained activity.
- Keyboard routing causes destructive unintended changes.
- Existing-user upgrade loses note content or essential board content.
- An essential supported control becomes unreachable.
- A new material regression is introduced.
- A production diagnostic interface is unintentionally exposed.

Do not normalize a demonstrated content-safety defect merely because it existed before R2A.

## 63. Accepted or potentially acceptable limitations

Subject to accurate documentation, the following need not block the technical checkpoint:

- Approved residual asynchronous Canvas durability windows.
- No synchronous Canvas recovery copies.
- Ordinary concurrent last-writer-wins editing.
- Presentation restoration loss during rollback, if explicitly characterized.
- Low-impact camera-view discrepancies without content corruption.
- Unoptimized narrow-viewport editing.
- Unverified actual Safari support.
- Local production-preview inability to serve Vercel-only APIs.
- Remaining owner layout decisions.
- Manual playback verification awaiting owner participation.

Distinguish technical acceptance from production-release authorization.

## 64. Preview prerequisites

The following remain prerequisites to R2B authorization:

1. Exact release-candidate commit established.
2. Vercel project and environment scope established.
3. Preview storage and credentials isolated from production.
4. Preview origin strategy established.
5. Required Worker and bucket configuration changes identified.
6. No unintended production deployment or resource mutation.
7. Explicit owner authorization for the configuration changes and deployment.

Do not declare the branch operationally ready for Preview while these prerequisites remain unverified.

## 65. Owner decisions

Produce a concise decision table covering:

- Actual layout approvals.
- Editor focus behaviour.
- Supported viewport policy.
- Safari support commitment.
- Acceptance of presentation-related rollback limitations.
- Agent recovery-discard policy, if a material API decision is required.
- Anonymous sharing abuse-control policy.
- Vercel read-access authorization.
- Preview deployment authorization.

For each provide:

| Decision | Current behaviour | Recommendation | Consequence | Required before Preview? | Required before production? |
|---|---|---|---|---|---|

Do not ask the owner to decide internal implementation details that can be resolved through evidence.

---

# Part L — Explicit exclusions

## 66. Preserve completed persistence architecture

Do not introduce:

- Canvas recovery snapshots.
- Canvas recovery lineage.
- New board revisions.
- A new storage engine.
- General synchronization.
- Collaborative editing.
- Remote board storage.
- Google Drive integration.

Retain:

- Writing's 250 ms debounce and 2-second maximum scheduling wait.
- Canvas's 150 ms debounce and 1-second maximum scheduling wait.
- Prompt Canvas gesture-completion persistence.
- Prompt cancellation persistence.
- Bounded retry.
- Immutable Writing recovery.
- Conditional recovery.
- Existing quota policy.
- Capture-first containment.
- Coherent Canvas capture.
- Ordinary last-writer-wins behaviour.

Only demonstrated bounded corrections arising directly from this prompt are authorized.

## 67. Preserve completed product functionality

Do not implement:

- Editor layout presets.
- New screenshot-output dimensions.
- New layout geometry without owner authorization.
- A broad mobile redesign.
- Spotify SDK restoration.
- New Music integrations.
- Supabase authentication.
- Account synchronization.
- Paid plans.
- Server storage limits.
- Creator compensation.
- AI functionality.
- Dependency upgrades.

Do not turn R2A into a general product-development exercise.

## 68. No infrastructure changes

During R2A, do not:

- Push the branch.
- Merge into main.
- Deploy to Vercel.
- Change Vercel environment variables.
- Change Preview aliases.
- Deploy Cloudflare Workers.
- Change Worker variables.
- Change R2 CORS.
- Change bucket permissions.
- Rotate credentials.
- Create cron schedules.
- Invoke production cleanup.
- Write test data to production.
- Modify Supabase.
- Change DNS.

Prepare the required actions for R2B.

Do not execute them.

---

# Part M — Required implementation and assessment report

## 69. Report location

Produce:

`docs/r2a-final-compatibility-and-release-candidate-report.md`

Preserve relevant new diagnostics under:

`docs/diagnostics/r2a/`

Do not include credentials, private Writing or actual user boards.

Use synthetic content.

## 70. Required report structure

### A. Executive summary

State:

- What was investigated.
- Which inferred risks were reproduced.
- Which risks were ruled out.
- Corrections implemented.
- Remaining material issues.
- Product decisions outstanding.
- Technical release-candidate status.
- Operational Preview readiness.

### B. Repository and baseline

Provide:

- Branch.
- Worktree.
- Starting commit.
- Actual main comparison.
- Final commit.
- Changed files.
- Dependency and format versions.
- Original worktree status.

### C. Mixed-version Writing recovery

Describe:

- Actual stale-revision behaviour.
- Existing recovery compatibility checks.
- Controlled reproduction.
- Actual historical-build evidence.
- Correction, if required.
- Base and intermediate revision protection.
- Recovery conflict handling.
- Existing recovery-record compatibility.
- Atomic conditional application.
- Remaining mixed-version limitations.

### D. Canvas rollback

Describe:

- Actual restoration outcomes.
- Ordinary geometry.
- Full screen.
- Focus.
- Search collapse.
- Manual sizing.
- Composition protection.
- Existing content preservation.
- Recommended operational rollback policy.

### E. Agent interface

Describe:

- Existing destructive command behaviour.
- Recovery-discard semantics.
- Correction, if required.
- Explicit authorization.
- Permanent rejection.
- Preserved intentional production interface.

### F. Remaining browser failures

For every investigated failure describe:

- Actual assertion.
- Reproduction.
- Root cause, if established.
- Product consequence.
- Correction.
- Permanent regression evidence.
- Remaining release classification.

### G. Product acceptance

Describe:

- Current Editor focus policy.
- Viewport support recommendation.
- Toolbar behaviour.
- Actual catalogue statuses.
- Owner approvals received.
- Unresolved decisions.
- Visual review files.

### H. Infrastructure preparation

Describe:

- Corrected Vercel cron assumptions.
- Preview isolation requirements.
- Required read-only access.
- Stable origin strategy.
- Required Preview-only configuration changes.
- Anonymous sharing abuse-control assessment.
- Outstanding operational prerequisites.

### I. Manual acceptance

Provide:

- Music playback procedure.
- Actual Safari procedure.
- Windows scaling and browser zoom procedure.
- Approved layout acceptance procedure.
- Remaining deployed checks.

### J. Final verification

Provide exact results for:

- TypeScript.
- Unit tests.
- Script tests.
- New compatibility tests.
- Chromium.
- Firefox.
- WebKit.
- Production build.
- Production-runtime verification.
- Performance where applicable.
- Every remaining failure and skip.

Identify the exact source revision covered.

### K. Decisions made without explicit guidance

For every additional decision explain:

- Why it was required.
- Alternatives.
- Selected outcome.
- Architectural consequences.
- User-facing consequences.
- Whether owner approval remains necessary.

### L. Release decision matrix

Classify every remaining issue as:

- Technical release blocker.
- Preview configuration prerequisite.
- Required deployed verification.
- Owner product decision.
- Accepted limitation.
- Separate future enhancement.

### M. R2B and R2C handoff

Specify:

- Exact candidate commit.
- Remaining owner decisions.
- Required Vercel inspection.
- Safe Preview-origin strategy.
- Exact required infrastructure changes.
- Proposed deployment sequence.
- Conditions for authorizing deployment.
- Deployed acceptance checklist.
- Required evidence.
- Conditions for proceeding to R3.

Do not deploy.

### N. Final determinations

State separately:

1. R2A implementation status.
2. Mixed-version Writing recovery safety.
3. Existing-user upgrade safety.
4. Canvas rollback implications.
5. Agent destructive-operation safety.
6. Remaining browser limitations.
7. Product acceptance status.
8. Catalogue approval status.
9. Automated regression status.
10. Technical release-candidate readiness.
11. Operational Preview readiness.
12. Production-release readiness.

## 71. Required final questions

Answer explicitly:

1. Can an older application modify a note without changing its revision?
2. Can that stale revision cause unsafe automatic recovery?
3. Was the failure reproduced using actual historical builds?
4. Is a revision token alone sufficient for recovery compatibility?
5. How are incompatible committed contents identified?
6. Are intermediate same-lineage revisions also protected?
7. Does conditional recovery remain atomic?
8. Can legitimate ordinary recovery still occur?
9. Are existing recovery records preserved?
10. Does the correction require any format change?
11. Does the correction materially affect recovery performance?
12. What happens when old and new tabs perform ordinary saves?
13. What remains unsupported in mixed-version use?
14. Can normal upgrade preserve existing Writing and boards?
15. What happens to ordinary geometry when presentation facts are lost during rollback?
16. Can a focused or full-screen panel lose its original ordinary geometry?
17. Does Music composition protection survive rollback?
18. What operational rollback policy is recommended?
19. Can agent deletion silently remove separately retained recovery?
20. What explicit authorization is required for recovery discard?
21. Does the intentional production agent interface remain available?
22. What caused the WebKit Not saved assertion failure?
23. Does sustained-gesture scheduling satisfy its approved contract in WebKit?
24. What caused the WebKit camera mismatch?
25. What is established about Backspace navigation?
26. Do the tldraw CDN errors affect actual control usability?
27. Are remaining Firefox timing failures product or test defects?
28. What is the retained Editor focus-window policy?
29. What is the recommended supported viewport range?
30. Which layouts have actually been approved?
31. Does production toolbar behaviour remain correct with approved layouts?
32. Is actual Spotify playback verified?
33. Is actual Safari verified?
34. How should Preview cleanup be verified?
35. Is automatic Vercel cron execution expected on Preview?
36. Does the current sharing implementation enforce actual rate limits?
37. What resource-consumption limits exist?
38. Is Vercel Preview credential isolation verified?
39. What infrastructure changes are required before Preview?
40. What is the exact final candidate commit?
41. What are the complete final automated test results?
42. Which material release blockers remain?
43. Which owner decisions remain?
44. Is another general persistence assessment necessary?
45. Is R2A ready to close?
46. Is R2B ready to be authorized?
47. Is production deployment currently justified?
48. What is the smallest coherent next step?

---

# Part N — Commit policy and stop

## 72. Final repository review

Before committing:

- Inspect the complete R2A production diff.
- Inspect every recovery compatibility correction.
- Inspect every conditional recovery transaction change.
- Inspect every recovery-content identity calculation.
- Inspect agent-deletion semantics.
- Inspect browser-specific corrections.
- Inspect permanent tests.
- Verify catalogue statuses.
- Verify no unauthorized geometry changes.
- Verify temporary historical-build experiments are restored.
- Verify no unintended dependencies or format changes.
- Verify Writing recovery remains intact.
- Verify no Canvas recovery mechanism was introduced.
- Verify composition-preserving sharing remains enabled.
- Verify production diagnostic interfaces remain absent.
- Verify no infrastructure settings were changed.
- Verify the original worktree remains untouched.
- Run `git diff --check`.

## 73. Commit policy

A small number of cohesive commits is authorized for independently verified bounded corrections.

Suggested separation, only where actual changes are required:

1. Mixed-version Writing recovery safety.
2. Agent recovery-discard safety.
3. Browser correctness and deterministic regression tests.
4. Explicitly owner-approved catalogue changes.
5. Release-candidate verification and documentation.

Do not create artificial implementation commits for investigations that establish existing behaviour is correct.

Do not amend earlier commits.

Include:

- Relevant production changes.
- Permanent regression tests.
- Necessary documentation.
- Final R2A report.

Exclude:

- Large diagnostic logs.
- Disposable browser profiles.
- Downloaded browser binaries.
- Synthetic archives.
- Temporary source mutations.
- Unrelated worktree changes.
- Secret values or credentials.

Do not use indiscriminate `git add -A`.

## 74. Final response

Provide:

- Starting and final commit hashes.
- Mixed-version recovery findings.
- Actual correction, if required.
- Canvas rollback findings.
- Agent-deletion findings.
- Browser-verification findings.
- Corrections implemented.
- Actual layout approval status.
- Exact final automated test results.
- Remaining owner decisions.
- Remaining manual acceptance checks.
- Preview infrastructure prerequisites.
- Explicit release blockers.
- Recommended R2B sequence.

Deliver the complete report.

Conclude with one of:

- **R2A complete. Technical release candidate accepted; ready for authorized Preview preparation.**
- **R2A technical work complete. Specific owner decisions or configuration prerequisites remain.**
- **R2A incomplete because a specific material technical blocker remains.**

Do not conflate technical acceptance with permission to deploy.

## 75. Stop

Do not begin R2B.

Do not deploy.

Do not push.

Do not merge into main.

Do not modify Vercel or Cloudflare infrastructure.

Do not modify Supabase.

Do not implement remote storage.

Do not begin another general persistence assessment.

Stop after completing the bounded technical investigations and authorized corrections, verifying the candidate, preparing remaining owner decisions and delivering the R2A report.