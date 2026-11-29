# Editor-mode prototype: implementation plan

Revision 3, 2026-11-18. Adds **"Where the work stands"** below, written against `main` at `2ae66e8`. Everything after it is revision 2 (2026-11-14, written against `bb5ff58`, tldraw 3.15.6, before any application code), unchanged.

**What changed in revision 2.** The first version treated the prototype as a way to choose between two architectures. This version treats it as a way to find out whether people write more when the app presents itself as a document. The data-model question is separated out and deferred (§5). A start-up setting, a measurement plan and a map of the functionality document are added. Stickers are out of the first test.

**How to read the labels.** *Verified* means I read the code at the cited lines. *Unverified* means I reasoned from the code but did not run it. *Opinion* is a judgement. Outside the spike results (§10.1, §10.2) and the status section below, nothing in this document was checked by running the app or the tests.

---

## Where the work stands (2026-11-18)

This section replaces the effort figures in §0 and §8 for the work that is left. The rest of the document still describes the full design.

### What exists on `main` (verified by reading the code at `2ae66e8`)

The spike code from §10 was kept, extended so it can be used by hand, and merged into `main`. It lives in `src/spike/` (`SpikeEditorLayer.tsx`, `SpikeModeSwitch.tsx`, `spikeFlag.ts`, `spike.css`), plus small edits marked `SPIKE` in `src/App.tsx`, `src/AppChrome.tsx`, `src/PanelShape.tsx` and `src/panels/NotesPanel.tsx`.

| What works | Notes |
|---|---|
| A **Canvas / Editor switch** in the toolbar, next to the logo | Shown to every desktop visitor. There is no feature flag. |
| The **page**: the first visible Writing panel, drawn full screen with its paper size, zoom and formatting tools | |
| Images and Music as **floating windows** | Moved by the header, resized from any edge or corner, brought to the front when pressed, minimised to their header. On the first switch, one narrow window goes on each side of the page, between the page's header and footer. |
| Panels drawn at the **canvas zoom**, held between 70% and 125% | Matches text size between the two modes. |
| The **hidden-canvas guards** (§7.8), including the Delete-key guard | On by default since `2ae66e8`. Before that they were off unless a browser setting was set, so keys could change or delete panels on the hidden canvas. |
| Window menu: Minimise or Open, Hide panel, Delete panel. The page has no panel menu. | |
| Music volume kept across a switch | Done with `usePanelSessionState`, not by reading the player as §7.7 proposed. |
| **Analytics:** `layout_mode` (`canvas` or `editor`) attached to every event, and a `layout_mode_switched` event with `from` and `to` | Added in `811d19e`. This removes the first trap in §4.1: writing events now say which view they happened in. The second trap (no event when the app *starts* in Editor mode) remains; A4 below covers it. |
| 4 browser tests in `browser-tests/editor-mode-zoom.spec.ts` | Zoom, Writing header size, first window placement, guards. |

**Where the build differs from the plan.**

- The app opens in **the mode used last** (localStorage `mic:spike-s1`). §3.1 rejected this, because the comparison in §4 needs to know whether a visitor's start mode was chosen or given.
- Windows **minimise to their header**. There is no dock (§7.11).
- **Focus view** is not offered in the window menu.
- Window places are kept in one localStorage entry (`mic:spike-windows`) shared by all boards, without validation or clean-up. §7.2 asked for one entry per board.

**Not checked:** whether a push to `main` deploys to the live site.

### What remains

The work is grouped by what each group makes possible. Effort is in working days and is an estimate (opinion). Complexity is how hard the work is to get right, not how long it takes.

**Group A. Needed before the user test can run.** Without A1 and A2 the test in §4 cannot be run at all: every new visitor starts on the canvas, and there is no way to change that.

| # | Work | Value | Complexity | Effort |
|---|---|---|---|---|
| A1 | **Feature flag** `VITE_ENABLE_EDITOR_MODE` (§7.14). When off, there is no switch and the app always opens on the canvas. | You decide who sees Editor mode. Today every visitor sees an unfinished feature. | Low. One build variable, read at load and checked by the switch and the layer. | 0.25 |
| A2 | **Start mode** (§3): replace "open in the mode used last" with the Settings choice (`mic:start-mode`) and the build default `VITE_START_MODE_DEFAULT`. | Makes the test possible: you can make new visitors start in Editor mode, and events can tell a chosen start from a default one. | Low to medium. The value must be known before the first paint, which the spike already does. Adds a "General" section to Settings. | 0.5 |
| A3 | **Welcome card wording** for visitors who start in Editor mode (§3.3). | The card describes moving and resizing panels on a canvas, which is not what an Editor-mode visitor sees. | Low. Text, plus choosing which text to show. | 0.25 |
| A4 | **Start and time events** (§4.2): `editor_mode_entered` (with `source`: start or switch, and `start_mode_source`: default or chosen), `editor_mode_left` (time spent), `start_mode_set`, `note_image_placed`. | `layout_mode` says which view an event happened in. These say which view the visitor *started* in, which is what §4.3 compares, and count pictures placed in a document. | Low. Four events in known places. | 0.5 |
| A5 | **Cursor in the page on open**, and an **"Add a Writing panel"** button on a board without one (§7.3). | The reason to start in Editor mode is to write at once. Today a board with no Writing panel shows an empty screen with no way forward except switching back. | Low. | 0.25 |
| A6 | **Hide canvas-only toolbar controls** in Editor mode: pan, zoom, and the panel view and layout menu (fit, reset size, hide selected, screenshot view) (§7.6, §7.12). | These act on the hidden canvas. In Editor mode they either do nothing visible or move the canvas out of sight. | Low. The screenshot view needs a switch to the canvas first. | 0.25 |
| A7 | **Try dragging a picture into the page** (step 8), and fix it if needed. | This is the "compose" half of the idea and item 3 in §4.3. It has not been tried in Editor mode. | Expected to be low, since the drop code exists. Unknown until tried. | 0.25 |
| A8 | **Investigate "No note selected"** after a reload (§10.1). | If a visitor can open the app to a page with no document, the main promise of Editor mode fails. | Unknown. Seen once; cause not found. | 0.5 |
| A9 | **Core browser tests** from §9: 1, 2, 5, 7, 8, 9, 15, 16 (round trip writes nothing, settings shared, document edited in both modes, start-up setting, picture drag, full key list, Settings screen, first visit). | The guard defect fixed in `2ae66e8` was not caught by the existing tests. These protect what the measurement depends on. | Medium. Needs a helper for starting in Editor mode, because `waitForCanvas` fails there (§9). | 1.5 |
| | **Group A total** | | | **about 4** |

**Group B. Quality of the experience.** The test can run without these. Each brings Editor mode closer to what §6 and §7 describe.

| # | Work | Value | Complexity | Effort |
|---|---|---|---|---|
| B1 | **Dock or minimise.** Either keep minimise-to-header and drop the dock from the plan, or build the dock (§7.11). | A dock clears the page completely. A minimised window leaves its header bar over the page. Which is better is a judgement to make by using it. | Keep minimise: no work. Dock: medium (a new component, put away and restore, keyboard access). | 0 or 1 |
| B2 | **Maximise a window** below the toolbar (§7.12). | Lets a panel be used large without leaving Editor mode. | Low. | 0.25 |
| B3 | **Focus view in windows** (§7.11). | The same compact views as on the canvas: the small Music player, picture-only Images. | Medium. A window's size must follow the panel's focus-view size. | 0.5 |
| B4 | **Window places per board, validated and cleaned up** (§7.2, step 5). | Each board keeps its own arrangement, entries for deleted panels are removed, and a damaged entry cannot break placement. | Low. Pure functions with unit tests. | 0.5 |
| B5 | **Second Writing panels and the Video panel** listed as unavailable, with the reason (§7.4, §2.2). | Today they disappear in Editor mode without explanation. | Low. | 0.25 |
| B6 | **Keyboard access for windows** (step 11). | People who do not use a pointer can move, resize and switch between windows. Minimise is already reachable through the panel menu. | Medium. Focus order, arrow keys, F6. | 0.5 to 1 |
| B7 | **Remaining browser tests** from §9: 4, 6, 10 to 14. | Covers the slideshow across switches, undo, matching looks, focus view, keyboard and Word Graph. | Medium. | 1 |
| | **Group B total** | | | **about 3 to 4.5** |

**Group C. Turning the spike into maintained code.** Worth doing only if the test says to keep Editor mode ("Go on" in §4.4).

| # | Work | Value | Complexity | Effort |
|---|---|---|---|---|
| C1 | **Shared panel frame** (step 2). The panel shell is currently written twice, in `PanelShape.tsx` and in the spike's `Frame`. | No visible change. Stops the two copies drifting apart, so a style fix in one also reaches the other. | Low risk. A pure refactor, checked by the existing tests. | 0.5 |
| C2 | **Move the code out of `src/spike/`** into the modules named in §8, and remove the console hook `window.__spike` and the `mic:spike-guards` switch. | Code that says what it is, with no testing switches shipped to visitors. | Low to medium. Mostly renaming; the browser tests use the spike's test ids. | 0.5 |
| | **Group C total** | | | **about 1** |

**Group D. Optional, unchanged from §8:** step 13 (keep panels mounted across a switch, 1 to 1.5 days), step 14 (one stacking order with Word Graph, 0.5), step 15 (show and hide the toolbar, 0.25). Spikes S4 (what is lost on a switch), S5 (music across switches; needs a Spotify login) and S6 (cost of the hidden canvas) are also still open, at under an hour each.

**Totals (opinion).**

| Scope | Effort |
|---|---|
| Group A: the minimum to run the test | about 4 days |
| Groups A and B | about 7 to 9 days |
| Groups A, B and C | about 8 to 10 days |

These replace the 12 days in §0 and §8, which included work now done.

### Decisions needed

1. **Start mode.** Keep "open in the mode used last" (the spike's behaviour), or replace it with the start-up setting (§3). The measurement in §4 needs the setting, and A2 assumes it.
2. **Dock or minimise** (B1).
3. **Until A1 is done,** whether the Editor switch should stay visible to visitors. Check first whether a push to `main` deploys.

---

## 0. Summary

**The problem.** Users have written very little. The guess is that a text-editor mode would make it clearer that the purpose is to write, and that composing a document is more intuitive than composing a board.

**The prototype.**

- The current data model. Nothing about stored boards, documents or pictures changes.
- A second way to see the same board, called Editor mode: the Writing panel's document is a page, and the Music and Images panels float beside it as small windows that work exactly as they do on the canvas.
- A picture can be dragged from the Images panel into the document. The code for this exists today.
- A setting chooses whether the app opens in Canvas mode or Editor mode (§3).
- Measurements that show whether people write and compose more (§4).

**Out of the first test.** Stickers, the Video panel, phones and tablets, any change to stored data, documents that exist without a board.

**Effort.** About 12 days for a version fit to put in front of users, including under 1 day of spikes. About 8 days for a version only you evaluate (§8). The first version of this plan said 8 to 10 days; the setting, the measurements and the hand-set default account for the difference.

**How it is judged.** By behaviour: how many people start writing, reach 50 and 200 words, and place a picture in a document, compared between people who start in each mode, plus watching a few people use it (§4). The technical criteria are secondary and are in §12.

**The case against this plan** is in §11. Read it before committing.

---

## 1. The two questions

This work has been carrying two questions that need different evidence.

| | Question | Kind | What answers it |
|---|---|---|---|
| **Q1** | Is a data model that separates resources from the board better than the current one? | Architecture | A design comparison against what the product needs to do (§5). A prototype of Editor mode cannot answer it. |
| **Q2** | Would a writing mode that can pull in other panels make people write more? | Product | User behaviour with a working prototype (§4). The data model is irrelevant to it, because users cannot see where a record is stored. |

**Order.** Q2 first. If people do not write more in Editor mode, the larger data models have nothing to serve. If they do, their behaviour is evidence for which parts of those models are needed. Opinion.

**How they relate.** Q2 does not depend on Q1: Editor mode can be built on the current model (verified from code in Appendix A, to be confirmed by spike S1). Q1 does not depend on Q2, but a "no" to Q2 removes one argument for it.

### 1.1 Why other panels cannot be reached while writing today

Today, when the Writing panel is full screen, the user cannot reach or operate any other panel.

**Why it happens (verified).** Full screen is not a separate view. It resizes the Writing panel's canvas shape to the viewport and brings it to the front (`src/App.tsx:403-423`). The other panels are still shapes on the same canvas, underneath it. A panel can only be drawn where its shape is, because the shape is the only thing that renders it (`src/PanelShape.tsx:79-109`).

**What that says about the data model.** The limitation comes from *where a panel is drawn*, not from *where its configuration is stored*. The panel components need only a panel id and two React providers (Appendix A, A4), and the running state for music and slideshows already lives outside tldraw and outside the components (A13, A14). So a panel can be drawn a second way, beside the page, while its record stays where it is. That removes the limitation with no data-model change.

---

## 2. What the prototype is

### 2.1 In scope

| Part | Description |
|---|---|
| **The page** | The document of one Writing panel, shown as a sheet of paper with space at the sides. It reuses the look of today's full-screen Writing panel, with its paper size, zoom and formatting tools. |
| **Floating panels** | Every other panel on the board, shown as a window that can be moved, resized, put away in a dock and brought back. The same panel, the same settings, the same music still playing. |
| **Composing** | Dragging a picture from the Images window onto the page places it in the document. |
| **Mode switch** | A control in the toolbar switches between Canvas mode and Editor mode at any time. |
| **Start-up setting** | A setting chooses which mode the app opens in (§3). |
| **Measurement** | Events that record the mode, writing progress and pictures placed (§4). |

**Relation to the board.** Editor mode is another view of the same board. The panels beside the page are the board's own panels, and the document belongs to the board. This is "the board as the writer's desk". Changing the playlist in Editor mode changes it on the canvas, because it is the same panel.

**Relation to full screen.** To the user it looks like today's full-screen Writing panel with other panels beside it. Underneath it cannot be today's full screen with panels brought to the front: their positions would be canvas positions, so moving one beside the text would move it on the board, be saved with the board, and change size with the canvas zoom. Editor mode reuses the look of full screen, not its mechanics. The windows have their own positions and the board's arrangement is untouched.

### 2.2 Out of scope

| Left out | Why |
|---|---|
| Stickers | Not essential to the first test. No sticker code exists today. |
| Video panel | Out of scope in the original brief. It is listed in the dock as unavailable. |
| Phones and tablets | Editor mode needs the canvas loaded, and the app does not load it on those devices (`src/main.tsx:44-46`). |
| Any change to stored data | Keeps the prototype cheap and reversible. A picture in a document still depends on its Images panel (§5.2). |
| Documents without a board | That is the larger data model (§5.3). |
| A second Writing panel as a floating window | Keeps "one document" as the frame (§7.4). |

---

## 3. The start-up setting

**Requirement.** An option in the Settings screen controls whether the user sees Canvas mode or Editor mode when the app loads.

### 3.1 Behaviour

| Aspect | Position |
|---|---|
| **Where** | A new first section in Settings called "General", with one field: "When the app opens, show" and two choices, "Canvas" and "Text editor". Each choice has a one-line description in plain words. The existing sections are Appearance, API keys, Graph and Developer (`src/AppSettings.tsx:20`, `:150-155`). |
| **What it controls** | The mode shown every time the app loads. It does not change when the user switches mode with the toolbar during a session. |
| **Switching boards** | The current mode is kept. The page shows the new board's document. |
| **Storage** | localStorage, key `mic:start-mode`, value `canvas` or `editor`. It must be readable before the first paint, which rules out the IndexedDB preferences store used for themes (`src/storage.ts:571-578`). The welcome card and Word Graph settings use the same approach (`src/welcomePreference.ts:1`, `src/wordGraph/wordGraphSettings.ts:24`). |
| **A board with no Writing panel** | Editor mode shows an empty page with one button, "Add a Writing panel" (§7.3). |
| **Feature flag off** | The setting is not shown and the stored value is ignored. The app opens in Canvas mode. |

**Rejected: remember the last mode used.** A setting that changes by itself is hard to explain, and the measurement needs to know whether a person chose their start mode or was given it. Opinion.

### 3.2 What a new visitor gets

The setting needs a default for anyone who has not chosen. **You set that default by hand**, with a build-time variable `VITE_START_MODE_DEFAULT`:

| Value | Effect |
|---|---|
| `canvas` | Everyone without a stored choice opens in Canvas mode. Used when the variable is missing or has any other value. |
| `editor` | Everyone without a stored choice opens in Editor mode. |

- There is no random assignment. Every visitor without a choice gets the value you set.
- Changing the default means changing the variable and deploying again. It cannot be changed from inside the running app, because the mode must be known before the first paint (§7.14).
- The default is not stored for the visitor. If you change it, everyone who has not chosen follows the new value on their next load.
- A person who picks a value in Settings keeps it whatever the default. Their events are marked `chosen`, and the others `default`, so the two groups can be separated.
- People who used the app before Editor mode existed follow the default like everyone else. They are not treated separately, because they are few and do not come back often (decision, 2026-11-15).

**How the comparison works.** Before and after: run with `canvas` to get a baseline, then with `editor`, and compare new visitors in the two periods. This is weaker than a side-by-side split, because anything else that changes between the periods (traffic sources, season, other releases) is mixed into the result. Record the date of each change of default so the periods can be told apart in PostHog. The `layout_mode` and `start_mode_source` properties (§4.2) also show which default a visitor received.

### 3.3 The first thing a new visitor sees

A welcome card is drawn over the app on a first visit (`src/App.tsx:71`, `:812`). It says panels "can be selected, moved and resized" (seen in spike S1, §10.1), which describes the canvas and works against the test. Reviewing its wording for a visitor who starts in Editor mode is part of step 9.

---

## 4. Measurement and decision criteria

### 4.1 What exists (verified)

- `writing_mode_entered`, `writing_started`, `writing_50_words`, `writing_200_words` (`src/panels/NotesPanel.tsx:35-40`, `:83-94`). The three progress events carry a `writing_mode` property that is true when the Writing panel is full screen.
- Events for Spotify login, search and play, and for choosing an image collection (`src/panels/SpotifyPanel.tsx`, `src/panels/SlideshowPanel.tsx:209`).
- So today's baseline already exists in PostHog: of the people who arrive, how many reach each writing step.

**Two traps (verified from code, not run).**

- In Editor mode the page reports itself as full screen, so `writing_mode` will be true for all writing there. It cannot tell Editor mode from today's full screen.
- `writing_mode_entered` only fires on a change. A Writing panel that is already the page when it first appears will not send it (`src/panels/NotesPanel.tsx:33-39`). A visitor who starts in Editor mode would be missing from that count.

Both are solved by recording the mode separately.

### 4.2 What to add

| Event or property | When | Carries |
|---|---|---|
| `layout_mode` on every event | Set once at load and again on every switch | `canvas` or `editor`. PostHog can attach a value to all later events; confirm the call in the posthog-js documentation before using it. |
| `editor_mode_entered` | On load in Editor mode, and on each switch into it | `source` (`start` or `switch`), `start_mode_source` (`default` or `chosen`), how many panels are open as windows, how many Writing panels the board has |
| `editor_mode_left` | On each switch out, and when the page is hidden | Seconds spent |
| `start_mode_set` | When the setting is changed | The new value |
| `note_image_placed` | When a picture is dropped into a document | `layout_mode` |

### 4.3 What to compare

For new visitors, by the mode they started in:

1. the share who start writing;
2. the share who reach 50 words, and 200 words;
3. the share who place a picture in a document;
4. the share who play music or choose a picture collection while writing;
5. the share who come back within a week and write again.

**Leave out test sessions.** Every count above, the baseline included, must exclude events where `internal_tester = true`.
- A local server whose `.env` sets `VITE_POSTHOG_INTERNAL_TESTER=true` adds that property to every event (`src/main.tsx:27-29`). This covers the main checkout and any worktree with a `.env`, whatever the port, and it covers Claude's test sessions in the in-app browser.
- Set the filter once at project level, as PostHog's filter for internal and test users, so no insight can miss it. The setting's exact name and place are from memory; check them in PostHog before relying on it.
- The filter does not catch:
  - tests run on the live site, because production builds do not set the flag;
  - events sent before the flag existed.

  So run no tests on the live site during the comparison, and start the "before" window after the flag was added.

Where people drop off matters as much as the totals:

- **Few start writing in either mode:** the purpose is still not clear, or visitors did not come to write.
- **More start in Editor mode but few reach 50 words:** the framing works, and something else stops them.
- **More reach 50 and 200 words, and pictures are placed:** the composition idea is working.

### 4.4 Decision criteria

Set the bar before release, after reading the baseline. Opinion on its form:

- **Go on** (develop Editor mode further, then decide the data model in §5): the share of new visitors reaching 50 words is clearly higher for those who start in Editor mode, and people watched using it reach for the panels beside the page without being told.
- **Stop or rethink:** no visible difference in starting to write, and people watched using it do not understand what the page is for.
- **Unclear:** a difference in starting but not in continuing. Then the next question is what people would write about, which no mode answers.

**Caution.** With few visitors only a large difference will be visible in the numbers. Plan to watch about five people use each mode, and treat that as evidence of equal weight.

---

## 5. The data model: where the discussion stands

This section records the reasoning so far. **Nothing in it is built by this prototype.**

### 5.1 The idea

A board that contains a document, an Images panel and a Music panel is one kind of composition. A document that contains text, pictures and stickers is another kind. Both are built from the same building blocks.

| Thing | What it is | Example |
|---|---|---|
| **Resource** | A piece of content with its own stable address, living wherever it lives | A Spotify playlist, a picture on Cloudflare, an uploaded picture, a sticker, a document |
| **Panel** | A window for finding, viewing and playing resources of one kind | Music panel, Images panel, Writing panel |
| **Board** | A composition of panels: which ones, where, how big | Canvas mode |
| **Document** | A composition of content: text plus references to resources | Editor mode |

The rule that makes the two complementary: **when content is dragged from a panel into a document, the document records the resource's address, never the panel it came from.** A document is itself a resource, which is why a Writing panel on a board can show one.

### 5.2 What the code does today (verified)

| Building block | Where it lives | Who owns it |
|---|---|---|
| Text | Its own record with its own id (`notes` store, `src/storage.ts:155`). The Writing panel only points at it (`activeNoteId`, `src/types.ts:12`). | One board (`boardId`, `src/types.ts:111`) |
| Picture | Its own record with its own id (`assets` store, `src/storage.ts:156`) | One board and one or more panels (`panelId`, `panelIds`, `src/types.ts:82-85`) |
| Music | No record. The playlist reference sits in the Music panel's settings (`src/types.ts:10`). | The panel. This already fits the idea, since Spotify owns the playlist. |
| Sticker | I found no storage for these | n/a |

- A picture placed in a document is addressed as "panel X, picture Y" (`src/panels/noteEmbedLink.ts:34-40`). The document borrows it from an Images panel on the same board. If the panel goes, the picture in the document goes with it.
- The code marks this as temporary: the id-rewriting on import "goes away once embeds refer to content ids instead of panel ids" (`src/noteEmbedRemap.ts:12-15`).
- There is also an embed with no fixed picture that shows whatever its panel is showing (`src/panels/noteEmbedLink.ts:17`). That is a document depending on a panel, by design.

### 5.3 The options

| | Today | Option 1: the board is the only top-level unit | Option 2: board and document are both top-level units |
|---|---|---|---|
| In short | Blocks belong to panels | Blocks belong to the board. Documents address their content directly. | Blocks belong to nobody. Boards and documents both refer to them. |
| A document includes a picture directly | No | Yes | Yes |
| A document survives its source panel | No | Yes | Yes |
| The same block on two boards | No | No | Yes |
| A document with no board | No | No | Yes |
| Deleting | Simple | Simple | Needs rules for blocks still in use elsewhere |
| Export and import | As now | Small change. The id-rewriting shrinks. | Rewritten: gather what is referred to, handle items that already exist |
| Where panels are stored | tldraw | tldraw | Two places: tldraw for boards, and a new "writing workspace" for the panels beside a document that has no board |
| Stored-data change | None | Embed links, and who owns a picture | Documents, pictures and embed links |

In option 2 the two units are not symmetrical: a board can contain a document, but a document cannot contain a board.

### 5.4 Position (opinion, nothing built)

- **Sound in any case:** a document that addresses its content directly. Both options include it.
- **Worth it only if used:** documents and pictures that belong to no board. They buy reuse and independence, and cost deletion rules, a new export, and two homes for panels.
- **Option 1 is the first half of option 2**, so starting there wastes no work.
- **Strongest argument against changing anything now:** one developer, export only just made reliable, and other work in progress on the same records.

### 5.5 What this prototype can tell Q1

| Observation during the test | Points towards |
|---|---|
| People place pictures in documents, then lose them by changing or deleting the Images panel | Option 1 at least |
| People treat the document as the thing they made: they save it as a file, ask to share it, return to it rather than to the board | Option 2 |
| People make several documents on one board, or want one document on several boards | Option 2 |
| People want to write on a phone | Option 2 (Editor mode as built here cannot run there) |
| People use the page but never pull anything into it | Neither. The current model is enough. |

### 5.6 Rules for the prototype, so it does not close off either option

1. No new stored format. Pictures in documents keep today's address.
2. The Editor arrangement (which windows, where) is kept in the browser, not in the board record.
3. No new code that makes a document depend on a panel. The existing "follows the panel" embed is left as it is.

### 5.7 Not checked

How deleting a board removes its documents and pictures. The export format in `src/boardArchive.ts`. The Images panel's settings (`SlideshowSettings`). How the curated Cloudflare pictures are addressed in detail. The work in `.worktrees/feature-user-auth`.

---

## 6. The functionality document, item by item

Source: `00. Functionality.md`. "Same" means the same code runs. "Adapted" means Editor mode does the equivalent to a window. Every row is from reading code, not from running it.

### 6.1 Panels

| Item | In Editor mode |
|---|---|
| Selected | Adapted. Pressing a window brings it to the front and focuses it. |
| Moved, dragged | Adapted. The window moves. The panel's place on the board does not. |
| Resized | Adapted, partly. From a corner grip and by keyboard; on the canvas, from any edge. Window size is separate from board size (§7.11). |
| Renamed | **Mismatch to resolve.** I found no command for renaming a panel: not in the panel commands (`src/PanelHeader.tsx:6-16`) and not in the header menu (`:62-72`). A panel's title comes from its type. So there is nothing to carry over. A document is renamed by its first line, which is unchanged. |
| Default size and position | Adapted, partly. The window returns to its default size; its position is kept. |
| Duplicated | **Not available.** Switch to Canvas mode. |
| Deleted | Same, from the panel menu. The Delete key does nothing in Editor mode, on purpose (§7.8). |
| Forward, back | Partly. A window comes to the front when pressed. There is no "send back". |
| Hidden | Same. The panel leaves the dock and is listed under hidden panels in the toolbar. |
| Hidden panels revealed | Same, from the toolbar. The panel reappears in the dock. |
| Expanded to full screen, in front of others | Adapted. The window is maximised below the toolbar and is in front. |
| Grouped and moved, grouped and aligned | **Not available.** These act on a selection of canvas shapes. |
| New panels added | Same, from the toolbar. The new panel opens as a window. |
| Text keeps its size on resize; layout changes; other content resizes | Expected to carry over, because the window uses the same shell that the panels' size rules are written against (`src/styles/panel-shell.css:8-9`). Spike S1 checks it. |

### 6.2 Music panel

| Item | In Editor mode |
|---|---|
| Log in, log out, search, default to playlists, play a result, hide results, pause, next, previous | Same component, so the same. Music keeps playing across a mode switch (A13); a manual test confirms. |
| Hidden, full screen, default size | As §6.1. |
| Cannot be duplicated | Nothing can be duplicated in Editor mode. |
| Focus view | Same command (§7.11). |

### 6.3 Writing panel

| Item | In Editor mode |
|---|---|
| Blank page on first load; write immediately | The default board has a Writing panel with a blank document (`src/notesState.ts:165-180`), which becomes the page. Step 3 puts the cursor in it on open. This is the main benefit of starting in Editor mode. |
| First line is the title; title is the file name; title size; moving between title and body | Same component. |
| Save as Markdown, open a Markdown file | Same component (`src/panels/NotesPanel.tsx:52-61`). **Limitation:** a picture placed in the document is saved as a link only the app understands (`src/panels/noteEmbedLink.ts:5`), so the saved file does not contain the picture. This matters more once composing with pictures is the point. Not addressed in the prototype. |
| Looks like a sheet of paper with space at the sides | This is the page. |
| Scroll | Same. The wheel guard (§7.8) must not block it; test 1 checks. |
| Paper size options, zoom, show or hide the formatting toolbar | These appear when the panel reports itself full screen (`src/panels/NotesPanel.tsx:19`), which the page does. Test 14 checks each. |
| Formatting by button | Same component. |
| Formatting by right click | Same. The handler is on the editor itself (`src/panels/NotesFormattingTooltip.tsx:87-97`), not on the canvas. Test 14 checks that the canvas menu does not also open. |
| Text size, heading level, bold, italic, cursive, code, quote, highlight, font, colour | Same component. |
| Word Graph from the toolbar | Same, provided the page sits inside the Word Graph provider. Spike S1 checks. The Word Graph window stays above floating panels (§8, step 14). |

### 6.4 Boards

| Item | In Editor mode |
|---|---|
| Rename, export, import, delete, switch | Same. The toolbar stays (§7.6). After a switch or an import the page shows the new board's document. |
| Export | The Editor arrangement of windows is not in the export. |
| Screenshot view | Canvas only. Its button switches to Canvas mode first. |

### 6.5 Themes and Word Graph

| Item | In Editor mode |
|---|---|
| Global theme, per-board theme, theme on import, switching at any moment | Same. The new surfaces use values every theme already sets (§7.13). |
| Word Graph from a selected word; Graph settings | Same. |

### 6.6 What Editor mode drops, in one list

Duplicate, group, align, send back, the right-click canvas menu, resizing from any edge, resetting a panel's position, the Delete key for panels, the screenshot view. All remain available by switching to Canvas mode.

---

## 7. Design positions

### 7.1 Which data model

The current one, for the prototype. See §5.

### 7.2 Where the window arrangement lives

**Per board, per browser, in localStorage**, under `mic:editor-layout:<boardId>`. Same reasoning as `fullScreenMemory.ts`: it is about this window, not the board. It holds:

- the host panel id (§7.3);
- for each panel id: `x, y, w, h`, whether it is in the dock, whether it is maximised;
- the stacking order, as a list of panel ids.

It is validated on read and pruned of panels that no longer exist. It is not in tldraw, not in undo and not exported.

### 7.3 Which document is the page

The `activeNoteId` of one Writing panel, called the **host**. Chosen in this order:

1. the remembered host, if that panel still exists;
2. a Writing panel that is full screen on the canvas;
3. the visible Writing panel with the lowest id.

If the board has no Writing panel, Editor mode shows an empty page with one button, "Add a Writing panel", which calls the ordinary `panels.add('notes')`. It is not created silently, because that would be a board change the user did not ask for.

The page must be a real Writing panel, not the text editor used directly: every document operation, the save path and the one-editor-per-document guard are keyed by panel id (Appendix A, §A.3).

Switching documents uses the picker that full screen already shows (`NotesPanel.tsx:241-246`). It changes the host panel's `activeNoteId`, so the canvas shows the same document afterwards.

### 7.4 Other Writing panels

**Not shown as floating windows in the prototype.** They are listed in the dock as unavailable, with the reason. A document held by a second Writing panel cannot be opened on the page (`NotesPanel.tsx:66-72`).

**Measured:** the number of Writing panels on the board, on the mode-entered event.

### 7.5 Undo

- Text: the editor's own history, as today.
- Panel settings: tldraw's history, through the toolbar buttons and a small Ctrl+Z handler (§7.8).
- Window moves, resizes and docking: **not undoable.** They are arrangement, like scrolling.

This is a known confusion (§12). The history is not cleared on a switch, because losing undo is worse than an occasional unseen one. Opinion.

### 7.6 Mode switching

| Thing | On entering Editor mode | On returning to Canvas mode |
|---|---|---|
| Canvas camera | Untouched, and protected from the wheel (§7.8) | As it was |
| Canvas selection | Cleared | Not restored |
| Canvas tool | Set to select | Stays select |
| A panel that is full screen on the canvas | Left alone. If it is a Writing panel it becomes the host. | Still full screen |
| Screenshot view | Not available inside Editor mode. Its button switches to Canvas mode first. | n/a |
| Open menus, dialogs | Closed by the switch | n/a |

The toolbar stays in both modes. It is drawn inside tldraw's own interface (`src/App.tsx:775`), which is why only the canvas layer is hidden, not the whole tldraw container.

Opinion, for later: if Editor mode works, "Expand to full screen" on a Writing panel could simply enter Editor mode.

### 7.7 What must survive a switch

| Panel | Must survive | Prototype result |
|---|---|---|
| Music | Playback, track, playlist, search results | Survives (A13). The volume slider is the exception; fixed by reading the player's volume when the panel appears. |
| Images | Current picture, playing or paused, speed and other settings | Survives (§A.4). A fade in progress is cut. |
| Writing | Text, the open document | Survives. Undo history, cursor and scroll position do not, unless optional step 13 is done. |

A visitor who starts in Editor mode and stays there never sees these losses.

### 7.8 Keyboard, wheel and paste with a hidden canvas

tldraw's shortcuts still fire when its canvas is hidden: confirmed in spike S2, where `h` changed the hidden tool, Ctrl+D added an unseen copy of a panel and Delete removed the Writing panel (§10.2). **Do not use tldraw's read-only mode** to stop them: it silently drops hide, focus view, delete, add and resize (A2). Revised after spikes S2 and S3. On entering Editor mode:

1. `editor.selectNone()` and `editor.setCurrentTool('select')`.
2. `editor.blur()`. **The main guard.** tldraw binds its tool and action shortcuts (`useKeyboardShortcuts.mjs:25-27`), its canvas key handler (`useDocumentEvents.mjs:64-65`) and its paste handler (`useClipboardEvents.mjs:462-466`) only while the editor counts itself focused. Pressing inside the layer, the toolbar or a window did not focus it again in S2.
3. Set tldraw's preference `areKeyboardShortcutsEnabled: false` (`useKeyboardShortcuts.mjs:117-119`), as a second line for any code that focuses the editor again; in S2 it held on its own. **tldraw saves this preference in the browser** (`TLDRAW_USER_DATA_v3`), and S2 showed that a reload in Editor mode left the canvas with its shortcuts off. So it must be set from the current mode every time the editor mounts, beside the existing preference call at `src/App.tsx:234`. Whether it is shared between two open tabs is not tested.
4. Guard the app's own Delete handler with the mode (`src/App.tsx:332`). One line. It does not check tldraw's focus, only the selection, so it is the one path the blur does not cover.
5. Add a small Ctrl+Z / Ctrl+Shift+Z handler for when focus is not in a text field, since steps 2 and 3 also silence tldraw's own. Verified in S2, alongside the toolbar buttons.
6. ~~Stop `wheel` events at the Editor-mode root.~~ **Not needed.** tldraw pans and zooms from listeners on the canvas element itself (`DefaultCanvas.mjs:39`), and the layer is outside it.
7. ~~Paste guard.~~ **Not needed.** S3 showed steps 2 and 3 each stop it.

On leaving:

- Restore the preference, and **call `editor.focus()`**. Without it the canvas comes back with its shortcuts dead, and S2 showed that clicking the empty canvas does not bring them back.

When the app **starts** in Editor mode the same steps run as the editor mounts. In S2 they were in place before the first key was pressed; the gap between tldraw mounting and the guards running is one React commit and was not measured. Test 9 covers the key list in both cases.

### 7.9 Screen size

**Desktop only**, behind the same gate (`src/main.tsx:44`). On other devices the setting has no effect.

### 7.10 Which mode on load

The start-up setting (§3). The mode is not remembered per board.

### 7.11 Window size, focus view and the dock

**Window size is separate from board size.** Reasons:

- A canvas size is seen through a zoom. The same numbers look different.
- Canvas resizes are saved and undoable. Sharing would make a window resize an undoable board change that rearranges the canvas unseen.
- Full screen on the canvas sets the shape to the viewport size. Shared, that would give a window the size of the screen.

A window's first size is taken once from the panel's board size, limited to the viewport.

**Focus view.** The on/off state is shared, because it changes content in both modes. The size is derived:

> A window's size is the panel type's focus-view size when the panel is in focus view and the type has one; otherwise it is the stored size.

So the existing `togglePanelFocusView` runs unchanged in Editor mode (`src/App.tsx:455-483`). Cost: using focus view in Editor mode also resizes the panel on the board, unseen.

**The dock** exists only in Editor mode:

| | Focus view | Dock |
|---|---|---|
| What it is | A compact, live view of the panel | The panel put away, shown as a labelled chip |
| Stored | On the panel; shared; undoable | In the Editor arrangement; per browser; not undoable |
| Content | Drawn | Not drawn. Music keeps playing. |
| Canvas mode | Yes | No. "Hide panel" is the nearest thing. |

**First arrangement on a board.** Changed from the first version of this plan, which started with every panel in the dock. For this test a new visitor must see that music and pictures are there. So on a board's first entry the Images and Music panels open as windows down the right-hand side when the screen is wide enough to leave the page clear, and go to the dock otherwise. This is a visual judgement: try it in the prototype before settling it.

### 7.12 Panel controls

| Control (where) | Canvas today | Editor mode: floating panel | Editor mode: the page |
|---|---|---|---|
| Hide panel (panel menu; toolbar) | Hides and locks the shape | Same | Removed from the menu |
| Show hidden panel (toolbar) | Shows it, brings it to the front | Same; appears in the dock | n/a |
| Expand to full screen / restore (panel menu) | Resizes the shape to the viewport | Adapted: maximises the window below the toolbar | Removed. The mode switch is the way out. |
| Restore default size (panel menu) | Resets size and position | Adapted: default size, position kept | Removed |
| Delete panel (panel menu; Delete key) | Deletes; undoable | Same from the menu. The key does nothing. | Removed from the menu |
| Focus view (panel menu; Escape on Images) | On/off plus resize | Same command | n/a |
| Drag to move | tldraw drag | Adapted: any area not marked as content drags the window | n/a |
| Resize | Any edge or corner; minimum size | Adapted: corner grip and keyboard; same minimum | n/a |
| Select (press) | Selects the shape | Adapted: front and focus | n/a |
| Bring forward / back, duplicate, group, align, clipboard, right-click canvas menu | Canvas menu | **Not available** | n/a |
| Add panel (toolbar) | Creates a panel | Same; opens as a window | n/a |
| Reset panel layout, fit, pan, zoom (toolbar) | Canvas | Hidden | n/a |
| The panel's own actions (search, play, choose folder, drag handle, formatting, document picker) | In the panel | Same component | Same component |
| Wheel over content | Scrolls content, else pans | Scrolls content, else nothing | Scrolls the page |
| Right-click on text in a document | Formatting tools | Same | Same |

The mode-aware versions are supplied through the existing `PanelCommandsContext` (`src/PanelHeader.tsx:6-28`), so the commands in `App.tsx` do not change. `PanelHeader` gains an optional list of menu items to leave out, for the page.

### 7.13 Themes

A theme is one JSON file compiled to values on the page root; theme authors write no CSS and cannot target elements (§A.2). So "themes style the new surfaces" means the new surfaces use values every theme already sets. No new theme values in the prototype.

**One shared frame component** (step 2) draws, in both modes, the shell element with class `canvas-panel-shell`, the wrapper with `data-panel=<type>` and the identity style, and the wheel scope. The class name is kept although it becomes a misnomer; renaming it touches four stylesheets and the browser tests.

| Surface | Class and attribute | Values it reads |
|---|---|---|
| The page | `.canvas-panel-shell.is-full-screen[data-presentation="page"]` | The existing full-screen writing styles |
| Window frame | `.canvas-panel-shell[data-presentation="window"]` | `--color-panel-border`, `--radius-panel`, `--shadow-panel`, `--blur-panel` |
| Dock and chips | `.editor-dock`, `.editor-dock-chip[data-panel]` | `--background-app-badge`, `--color-app-badge-border`, `--accent-<type>` |
| Toolbar | Unchanged `.app-chrome` | Toolbar values |
| Resize grip, focus outline | `.editor-window-grip` | `--color-text-muted`, `--color-focus-ring` |

### 7.14 Feature flag

A build-time variable `VITE_ENABLE_EDITOR_MODE`, with a localStorage override for testing. A remote PostHog flag is the wrong tool here: it loads after the first paint, and the start mode must be known before it. No PostHog feature flag is used anywhere today (`src/panelReportFeature.ts`, `src/AppSettings.tsx:21`).

---

## 8. Implementation plan

Branch `prototype/editor-mode`, in its own worktree under `.worktrees/`. Each step leaves the app working and Canvas mode unchanged. The working tree on `main` has uncommitted changes that are not part of this work.

**Footprint in shared files.** `src/AppState.tsx`: no changes. `src/App.tsx`: about 30 lines, all additive. `src/AppSettings.tsx`: one new section, about 30 lines.

| # | Step | Files | Result that can be tested | Effort | Can be dropped? |
|---|---|---|---|---|---|
| 0 | **Spikes S1 to S3** (§10) | Throwaway | Written answers | 0.75 d | No |
| 1 | **Flag, mode state, start-mode preference.** A `useLayoutMode` hook modelled on `useMomentViewMode`: state, `enter`, `leave`, a context, a root attribute `data-layout-mode`. Initial mode from the start-mode preference (§3). | New `src/layoutMode.tsx`, `src/editorModeFeature.ts`, `src/startModePreference.ts`. `src/App.tsx`, `src/global.d.ts`, `.env.example`. | Vitest: flag and preference rules. With the flag off nothing changes. | 0.5 d | No |
| 2 | **Shared panel frame.** Move the component map, `panelIdentityStyle` and `useNativeWheelScrollScope` out of `PanelShape.tsx` into a frame used by the shape. Pure refactor. | New `src/PanelFrame.tsx`. `src/PanelShape.tsx`. | Existing Vitest and Playwright suites pass unchanged. | 0.5 d | No |
| 3 | **The page.** An Editor-mode layer in tldraw's `InFrontOfTheCanvas` slot draws the host Writing panel in the shared frame with the full-screen look. In Editor mode the canvas shape draws nothing for every panel, and the canvas layer is hidden. Host choice as §7.3. Its own `PanelCommandsProvider`. All guards from §7.8. Cursor placed in the page on open. | New `src/editorMode/EditorModeLayer.tsx`, `editorHost.ts`, `editorCommands.ts`, `src/styles/editor-mode.css`. `src/PanelShape.tsx` (one early return), `src/App.tsx`, `src/styles.css`. | Tests 1, 5, 9, 14. | 1.5 d | No |
| 4 | **Toolbar.** A mode switch in `AppChrome`, labelled "Canvas" and "Text editor". Canvas-only controls hidden in Editor mode. Screenshot view button as §7.6. | `src/AppChrome.tsx`, `src/CanvasViewControls.tsx`, CSS. | Test 1. | 0.5 d | No |
| 5 | **Arrangement store.** Read, validate, prune and write the Editor arrangement (§7.2). Pure functions for limiting a rectangle to the viewport, the derived focus size and the first arrangement (§7.11). | New `src/editorMode/editorLayout.ts`, `floatingRect.ts`. | Vitest only. | 0.5 d | No |
| 6 | **Floating windows and dock.** A window draws a panel in the shared frame. Drag by any non-content area, corner resize with the registry's minimum size, front on press, put away in the dock, bring back. | New `src/editorMode/FloatingPanelWindow.tsx`, `EditorDock.tsx`. CSS. | Tests 2, 4, 11. | 2 d | No |
| 7 | **Controls.** Editor-mode commands for the panel menu (§7.12). `PanelHeader` gains an optional list of items to leave out. Fix the volume slider (§7.7). | `src/editorMode/editorCommands.ts`, `src/PanelHeader.tsx`, `src/panels/SpotifyPanel.tsx`. | Tests 2, 6, 11. | 1 d | No |
| 8 | **Drag a picture into the document.** Expected to work with no new code, since the drop is handled inside the text editor (`src/panels/notesEmbed.tsx:120-139`). This step is the test and any fix. | Possibly none. | Test 8. | 0.25 d | No |
| 9 | **Start-up setting.** The "General" section in Settings (§3.1). The hand-set default (§3.2). Review of the welcome card's wording (§3.3). | `src/AppSettings.tsx`, `src/startModePreference.ts`, `.env.example`, possibly `src/WelcomeCard.tsx`. | Tests 7, 15. Vitest for the default rules. | 0.5 d | No |
| 10 | **Measurement** (§4.2). | `src/layoutMode.tsx`, `src/panels/notesEmbed.tsx` or its caller, `src/AppSettings.tsx`. | Manual, in PostHog debug mode. | 0.5 d | Only for a version nobody else uses |
| 11 | **Keyboard access.** Each window is a labelled region. Tab order runs dock, then windows in stacking order. On a focused title bar: arrows move, Shift+arrows resize, Enter opens the menu. F6 cycles windows. Dock and restore are buttons. | `FloatingPanelWindow.tsx`, `EditorDock.tsx`. | Test 12. | 1 d | Can be cut to focus order and dock buttons (0.5 d) |
| 12 | **Tests** (§9) | `browser-tests/editor-mode*.spec.ts`, `browser-tests/helpers.ts`, Vitest files beside each module. | | 2 d | No |
| 13 | **Optional: keep panels mounted across a switch.** Draw each panel once into a detached element and move that element between the canvas shape and the window, so nothing is rebuilt. Only if the losses in §7.7 matter in use. tldraw hides off-screen shapes rather than removing them (`Shape.mjs:83-91`), which is what makes this possible. | `src/PanelFrame.tsx`, `src/PanelShape.tsx`. | Test 5 extended: undo history survives a switch. | 1 to 1.5 d | Yes |
| 14 | **Optional: one stacking order with Word Graph.** Without this step the Word Graph window stays above every floating panel, and a panel under it is reached by moving or closing the Word Graph. | `FloatingPanelWindow.tsx`, `WordGraphWindow.tsx`. | Test 13, stronger form. | 0.5 d | Yes |
| 15 | **Optional: show and hide the toolbar** in Editor mode, with a small tab to bring it back. | `src/AppChrome.tsx`, CSS. | Manual. | 0.25 d | Yes |

**Totals.**

- **For users:** steps 0 to 12, about 12 days.
- **Trimmed, still for users:** keyboard access cut to focus order and dock buttons, about 11.5 days.
- **For your own evaluation only:** steps 0 to 8 with a thin slice of tests, about 8 days. No setting, no measurement, no keyboard window movement.

**An early reading at no extra cost.** After steps 1 to 4 the app can open on the page and switch to the canvas, with no floating panels yet. Using it yourself for a day at that point shows whether opening on a page already feels different. It is a checkpoint, not a test of the idea.

---

## 9. Test plan

Board: the default board (Writing, Images, Music), with a bundled sample collection selected for Images. New helpers in `browser-tests/helpers.ts`: `enableEditorMode(page)` (sets the flag before the app loads, as `openApp` does for the welcome card), `setStartMode(page, mode)`, `enterEditorMode`, `leaveEditorMode`, `waitForEditorMode`, `windowOf(page, panelId)`.

The existing `waitForCanvas` helper requires a visible panel header on the canvas (`browser-tests/helpers.ts:48`) and will time out when the app starts in Editor mode; `waitForEditorMode` replaces it there.

`window.myStates.describe()` stays the reference for what is stored. It remains available in Editor mode because tldraw stays mounted (`src/App.tsx:339`).

| # | Test | Kind | What it asserts |
|---|---|---|---|
| 1 | Switch modes both ways | Playwright | Root attribute changes; canvas layer hidden; the page fills the window under the toolbar and scrolls; `describe()` is equal before and after a round trip (nothing written); camera unchanged. |
| 2 | Same settings from both modes | Playwright | Change slideshow speed in a window, switch, read the same value on the canvas and in `describe()`. Then the reverse. |
| 3 | Music across switches | **Manual** (needs a Spotify Premium login) | Music keeps playing through three switches; track and position continue; the volume slider matches what is heard. |
| 4 | Slideshow across switches | Playwright | Playing stays playing; a paused show keeps its picture; the picture after a switch is the same or later, never reset. |
| 5 | Edit and save the same document from either mode | Playwright | Type in Editor mode, switch, the text is in the canvas panel; type there, reload, both edits are present. |
| 6 | Undo and redo of panel changes | Playwright | A change made in Editor mode is undone by the toolbar button and by Ctrl+Z with focus outside text; a change made on the canvas is undoable after switching. Ctrl+Z inside the document undoes text only. |
| 7 | Start-up setting | Playwright | With the setting on "Text editor", a reload opens in Editor mode with the same host, windows and dock, and the cursor in the page. With "Canvas", a reload opens on the canvas even if the session ended in Editor mode. A stored host id for a deleted panel falls back. Switching boards keeps the mode. |
| 8 | Drag a picture into the document | Playwright | Dragging the handle from a floating Images window onto the page inserts one picture; the document's Markdown contains the `my-states://panel/` link; the picture is still there after a switch to the canvas and back. |
| 9 | tldraw shortcuts do not fire | Playwright | In Editor mode after a switch **and** after starting in it: with focus on the body, on a window button and on the dock, press `v`, `h`, `d`, Delete, Backspace, Ctrl+A, Ctrl+D, arrows, Escape. `describe()`, the tool and the camera are unchanged, including after wheel events over the page and a window. After returning to Canvas mode, `h` works again. |
| 10 | A panel looks the same in both modes | Playwright, on the existing `chromium-terminal` and `chromium-paper` projects | With the canvas at zoom 1 and a window at the same size, a fixed list of elements (shell, header, title, a button, body text, footer) has equal computed styles and sizes. A check by eye is the manual part. |
| 11 | Focus view and dock | Playwright | Focus view in a window: Music shrinks to 380×260, Images hides its controls; Escape leaves it on Images; undo restores it. Dock: the window goes to the dock, the slideshow keeps advancing, restore brings back the same rectangle. |
| 12 | Windows by keyboard only | Playwright, no pointer | Tab reaches the dock and each window; restore from the dock; move and resize with arrows; put away; F6 changes which window is in front. |
| 13 | With the Word Graph window open | Playwright, using the existing word-graph fixture | Word Graph stays above all floating windows; windows not covered stay usable; closing it returns focus to the document. |
| 14 | Writing features on the page | Playwright | Paper size options, zoom and the formatting-toolbar toggle are present and work; right-click on selected text opens the formatting tools and not the canvas menu; open and save a Markdown file. |
| 15 | Settings screen | Playwright | The "General" section shows the two choices; choosing one stores it; with the feature flag off the section is absent. |
| 16 | First visit in Editor mode | Playwright, empty storage | The app opens on a blank page with the cursor in it; Images and Music are visible as windows or in the dock (§7.11); the welcome card can be dismissed and focus returns to the page. |

**Vitest.** `editorLayout.test.ts` (validation, pruning, corrupt storage, first arrangement), `floatingRect.test.ts` (limits, minimum size, derived focus size), `editorHost.test.ts` (the order in §7.3), `layoutMode.test.ts` (flag off, initial mode), `startModePreference.test.ts` (each value of the build default, a missing or unknown value falls back to `canvas`, a stored choice wins over the default, a bad stored value is ignored).

**Regression.** The whole existing suite runs with the flag off and must pass unchanged after step 2 and again at the end.

---

## 10. Spikes

| # | Question | How | Effort | If the answer is bad |
|---|---|---|---|---|
| **S1** (passed, §10.1) | Does content in `InFrontOfTheCanvas` draw below the toolbar and its menus? Does a panel drawn there in the shared frame look the same as on the canvas at zoom 1, and resize its contents the same way? Is the Word Graph provider above it? | Draw one Images panel and one Writing panel there by hand; compare computed styles under two themes. | 2 to 3 h | Draw the layer beside `<Tldraw>` instead and re-declare the few values tldraw's container provides. Adds about half a day and makes "looks the same" a continuing cost. |
| **S2** (passed, §10.2) | Do the guards in §7.8 silence tldraw (no tool change, no selection, no delete, no camera move), both after a switch and when the app starts in Editor mode? Does undo still work from the toolbar? | Hide the canvas with one CSS rule, apply the steps in the console, press the keys in test 9. | 2 h | Fall back to a key filter as the screenshot view uses. That needs care not to starve the text editor of keys. |
| **S3** (passed, §10.2) | Does paste, with focus outside a text field, create a shape on the hidden canvas? | Same build; paste text and an image. | 0.5 h | Add a paste guard at the Editor-mode root. |
| **S4** | How bad are the losses on a mode switch in practice? | After step 3: write, undo, switch, switch back, undo. | 0.5 h, after step 3 | Do step 13. |
| **S5** | Does music really continue (A13)? | After step 6, with a real login. | 0.5 h, after step 6 | Unexpected; investigate. |
| **S6** | What does a mounted, hidden canvas cost while typing in a long document, and at start-up? | Performance recording, Editor mode against today's full screen. | 1 h, any time | A reason to change the data model later (§12). Not a blocker for the test. |

**Not investigated.** The work in `.worktrees/feature-user-auth` and any link-sharing branch. How `theme.schema.json` is generated. `src/themes/validate.ts` beyond a search. Whether the existing Spotify browser tests mock the player. The posthog-js call for attaching a value to all events.

### 10.1 Result of spike S1 (run 2026-11-15)

**Verdict: passes without the fallback.** The front-of-canvas layer is a sound place for the page and the floating windows.

**How it was run.** Branch `spike/editor-mode-s1` in `.worktrees/spike-editor-mode-s1`, from `main` at `bb5ff58`, uncommitted. Throwaway code behind localStorage `mic:spike-s1` = `1`: `src/spike/SpikeEditorLayer.tsx`, `spikeFlag.ts`, `spike.css`, plus three small edits (`InFrontOfTheCanvas` entry in `src/App.tsx`, an early return in `src/PanelShape.tsx`, the component map exported). The layer drew the host Writing panel as a page and the Images and Music panels as fixed windows at their board size, with the canvas layer hidden. Measured in the in-app browser at 1024×768 by reading computed styles of every element in each panel, with the flag off (canvas) and on (layer), then comparing element by element.

**Answers.**

| Question | Result | Evidence |
|---|---|---|
| Does the layer sit below the toolbar and its menus? | **Yes.** | The layer is drawn right after `.tl-canvas` with no z-index; the toolbar sits in `.tlui-layout` at z-index 300. With the board menu and the panel view menu open over the page and a window, every point tested inside each menu hit the menu. |
| Does a window look the same as the panel on the canvas at 100% zoom? | **Yes.** | Images (79 elements) and Music (32 elements): no difference in font, size, spacing, colour, border, shadow, radius or grid, under two themes (Minimal and Scrapbook). The Scrapbook corner decoration on the shell is identical. |
| Does the page look the same as today's full-screen Writing panel at 100% zoom? | **Yes.** | 90 elements, same structure and styles. One header padding differs by 0.7px (82.7 against 82), not explained. |
| The one difference found | Not visible | The shell and its wrapper inherit a slightly brighter text colour outside tldraw's shape container (`.tl-html-container` sets `color: var(--color-text-1)`, which is 80% opacity). Nothing inside the panel inherits it, because `.panel` sets its own colour. Fix in the real frame: set the same colour on it. |
| Does a window's content respond to its size as on the canvas? | **Yes.** | Narrowing the Images window from 460×720 to 300×400 changed its grids from two columns to one; text size stayed at 15px and 21px. Same for the Music window at 340 and 700 wide. |
| Are the providers reachable? | **Yes.** | The Writing panel mounted on the page with the app state, panel commands and Word Graph providers. The panel commands were replaced locally to make the page report itself as full screen, which gave it its zoom control, paper options and note picker. |

**Other observations.**

- **Clicks reach the panels.** Choosing a collection by mouse in the Images window saved it to the board. The frame needs `pointer-events: auto`, because the shell's own rule hands every press to tldraw.
- **Right-click formatting works on the page.** Selecting a word and right-clicking opened the formatting tools, not tldraw's menu. The Word Graph button opened the Word Graph window (it asked for an API key), drawn above the Images window as §8 step 14 predicted.
- **The wheel did not move the hidden canvas** in three tries: over the page (it scrolled the document), over a window, and over the page margin. tldraw's camera transform was unchanged. This narrows finding F2 but does not close it; spike S2 still checks it.
- **Hairline borders differ when the canvas is zoomed out.** At 68% canvas zoom, borders on the canvas were 0.67px; in a window they are always 1px. Windows will look slightly crisper than canvas panels at that zoom. Expected, and not a problem.
- **Today's full screen depends on the canvas zoom.** At 68% zoom the full-screen Writing panel showed body text at about 13px; at 100% it is 19px. The page always shows the 100% size, so writing may look larger than people are used to in full screen. A design point, not a defect.
- **Possible existing defect, not caused by the spike.** After the first visit and a reload, the Writing panel showed "No note selected" although one note was stored: the panel's `activeNoteId` was empty. It happened with the spike off as well. Seen once; cause not investigated. It matters for this test, because the plan relies on a blank page being ready to write in (§6.3).
- **The welcome card describes the canvas.** It says panels "can be selected, moved and resized". This confirms the concern in §3.3.

**Not covered by S1.** Keyboard shortcuts, paste and selection on the hidden canvas (S2, S3). Moving or resizing a window by hand. Starting the app in Editor mode. Music playback (no Spotify login was used). Performance (S6).

**Time taken.** About 2 hours, against the 2 to 3 estimated.

### 10.2 Result of spikes S2 and S3 (run 2026-11-15)

**Verdict: both pass.** With the guards in §7.8 (as revised), no key, wheel or paste reached the hidden canvas, and undo still worked. Two of the original guards turned out to be unnecessary, and two new requirements were found.

**How it was run.** Same worktree and branch as S1, still uncommitted. The spike gained a mode switch that can be flipped while the app runs (`window.__spike.set`), so both "switch into Editor mode" and "start in Editor mode" could be tested. It also gained the guards from §7.8 behind a second switch, `mic:spike-guards`, and the Delete-key guard in `src/App.tsx`. Keys were real key presses in the in-app browser. After each one I recorded the panels, their positions, the selection, the tool, the camera, tldraw's focus and the shortcut preference.

**S2: keys, wheel and undo.**

| Situation | Keys pressed | Result |
|---|---|---|
| **No guards.** Writing panel selected on the canvas, switch to Editor mode, focus on the page body | `h` | **Leaked.** The hidden tool changed to the hand tool. |
| Same | `d`, `v`, right arrow | `d` did nothing; `v` set the tool back; the arrow did not move the panel. |
| Same | Ctrl+D | **Leaked.** An unseen copy of the Writing panel was added to the board. |
| Same | Delete | **Leaked.** The Writing panel was deleted, and the page disappeared with it. |
| **Guards on.** Same start, switch to Editor mode, focus on the body | `h`, `d`, right arrow, Ctrl+A, Ctrl+D, Delete, Backspace, Escape | Nothing changed on the canvas. Ctrl+A selected the page's text, which is the browser's own behaviour. |
| Guards on, after a mouse click in the Images window | `h`, Ctrl+A, Delete, Ctrl+D | Nothing changed. The click did not focus tldraw again. |
| Guards on, after clicking the toolbar's Undo button | `h`, Ctrl+A, Delete, Ctrl+D, left arrow | Nothing changed. |
| Guards on, tldraw focused again from the console (so only the preference and the Delete guard are left) | `h`, Ctrl+A, Delete, Ctrl+D | Nothing changed. Each line of defence holds on its own. |
| **Started in Editor mode** with guards on, no click | `h`, Ctrl+A, Delete, Ctrl+D, right arrow | Nothing changed. tldraw was unfocused with shortcuts off by the time the page was ready. |
| Guards on, cursor in the document | Ctrl+A, Delete, then Ctrl+Z three times | Normal text editing: the text was selected, deleted and restored. Ctrl+Z in the document changed no panel. |
| Guards on, Images panel hidden from its menu in Editor mode | Ctrl+Z, then Ctrl+Shift+Z, with focus outside text | The hide was undone and redone by the hand-made handler. The toolbar's Undo button also undid it. |
| Wheel | (S1) over the page, a window and the page margin | The camera never moved. Explained by code: the wheel listeners are on the canvas element (`DefaultCanvas.mjs:39`), outside which the layer sits. |

**Two problems found, both with a simple fix (in §7.8).**

1. **The shortcut preference survives a reload.** tldraw stores it in the browser. After a reload in Editor mode and a return to Canvas mode, the canvas had shortcuts off and `h` did nothing. Fix: set it from the mode every time the editor mounts.
2. **Leaving Editor mode leaves tldraw unfocused.** Back on the canvas, `h` did nothing, and clicking the empty canvas did not help. After `editor.focus()`, `h` worked. Fix: focus the editor on leaving.

**S3: paste.** Real Ctrl+V could not be used, because the in-app browser does not pass the system clipboard to the page: pasting into the document did nothing either. Instead a paste event carrying text was sent to the page, which reaches the same tldraw handler (`useClipboardEvents.mjs:493-529`).

| Situation | Result |
|---|---|
| Control: canvas showing, tldraw focused, focus on the body | A tldraw text shape was added to the board. |
| Editor mode, no guards, focus on the body or on a window button | **Leaked.** An unseen text shape was added to the hidden canvas. |
| Editor mode, guards on, focus on the body or on a window button | Nothing added. |
| Editor mode, guards on, tldraw focused again (preference only) | Nothing added. |
| Editor mode, guards on, paste into the document | The text went into the document, and nothing was added to the canvas. |

**Found in passing, not about Editor mode.** The control row means that today, on the canvas, pasting text with no text field focused adds a plain tldraw text shape to the board. That is not a panel. Seen only with a synthetic paste event; not checked with a real Ctrl+V.

**Not covered.** Pasting an image. Two tabs open in different modes. Every tldraw shortcut (only those listed were pressed). The timing gap at start-up.

**Time taken.** About 2.5 hours for both, against the 2.5 estimated.

---

## 11. The case against this plan

1. **It is a large bet on a guess.** About 12 days for one developer, to test whether framing and composition are what stop people writing. Other explanations are untested: visitors may come for the music and pictures, or may not return at all.
2. **The result may be unreadable.** With few visitors the numbers may not separate the two modes. The plan leans on watching people for that reason, which is slower and less conclusive.
3. **A positive result will not say why.** Opening on a page and having panels beside it are tested together. If writing rises, the cause could be either.
4. **The first test leaves out part of the idea.** No stickers, and pictures in a saved Markdown file are only links. A flat result could undersell what composing a document might become.
5. **The technical ground is unproven.** Every guard in §7.8 exists because tldraw assumes it is visible. Two layout assumptions rest on spike S1. Starting the app in Editor mode adds a case the first version of this plan did not have: guards that must be in place before the first key press.
6. **Mode switches lose the writer's place.** Undo history, cursor and scroll position are lost on each switch unless step 13 is done. People who start and stay in Editor mode are unaffected; people who switch often will notice.
7. **Anyone who expects a board needs a way back.** Existing users are few and are not treated separately (§3.2), so the few who return will open in whatever mode you set. The mode switch must be impossible to miss.

**A cheaper first look, free today:** the baseline in PostHog (§4.1). If almost nobody starts writing, framing is the likely problem and this plan addresses it. If many start and few continue, it probably does not.

---

## 12. Limits of building on the current data model

These are technical. They do not affect whether the test can run, and they feed the later decision in §5.

| Limitation | Basis | Becomes a reason to change the data model when |
|---|---|---|
| **Editor mode needs tldraw loaded.** No phone or tablet surface. | Verified (A3, `src/main.tsx:44-46`) | A phone or editor-only surface is wanted, or Editor mode becomes the usual start and tldraw's load time is noticeable. |
| **A mode switch rebuilds every panel.** | Verified from code (§A.4) | People notice, and step 13 does not fix it cleanly. |
| **One undo history for both modes.** Undo in Editor mode can revert a canvas change the user cannot see. | Verified (A7) | People report undo "doing nothing" or changing something unseen. |
| **The Editor arrangement lives in one browser.** Not in an export or a shared link. | Design choice (§7.2) | Sharing needs to show a board in Editor mode as its author arranged it. |
| **A picture in a document depends on its Images panel.** | Verified (§5.2) | People lose pictures from documents. This points to option 1 in §5.3. |
| **A document belongs to one board.** | Verified (`src/types.ts:111`) | People treat documents as their own thing. This points to option 2. |
| **A document held by a second Writing panel cannot be the page.** | Verified (`NotesPanel.tsx:66-72`) | Boards with several Writing panels are common. |
| **Hidden-canvas side effects need individual guards.** | Verified (F2 to F4) | The list in §7.8 keeps growing, or one guard cannot be made reliable. |

**Technical criteria for "the current model was enough for the prototype":** S1 passes without its fallback; the guard list did not grow by more than two items; the tests pass, including "nothing is written by a round trip"; changes to `App.tsx` stayed small and additive.

---

## Appendix A. Verification of the original brief's claims

The first brief listed sixteen claims marked as verified. Each was checked against the code.

| Item | Result | Evidence and corrections |
|---|---|---|
| **A1** | Confirmed | Shape type `'music-panel'` (`src/panelShapeTypes.ts:1`). Props `w, h, panelId, panel, visible, focusView` (`src/panelShapeSchema.ts:29-36`). Position, rotation, lock and stacking order are on the shape record, not in props (`src/panelStore.ts:74-76`, `:142-144`). |
| **A2** | Confirmed, with a consequence the brief misses | `getPanel` `:60`, `withPanelEdit` `:87-98`, `writePanelShape` `:113-123`, `updatePanelConfig` `:125-135` in `src/panelStore.ts`. **Read-only blocks writes.** tldraw's shape mutators return early when read-only (`node_modules/@tldraw/editor/dist-esm/lib/editor/Editor.mjs`, about 20 guards from `:3295`). Only `panels.updateConfig` lifts it (`src/AppState.tsx:250`). `setVisible` and `setFocusView` (`:251-252`) and every command in `src/App.tsx` do not. |
| **A3** | Confirmed, and stronger than stated | `src/AppState.tsx:79`, `:237`, `:242`. Document and slideshow loading both depend on the editor being ready (`src/notesState.ts:148`, `src/slideshowState.ts:73`). If the editor detaches, documents are saved and cleared and every slideshow's timer and pictures are thrown away (`src/slideshowState.ts:91-99`). Unmounting `<Tldraw>` detaches it (`src/App.tsx:355-358`). So unmounting tldraw ends the board session. |
| **A4** | Confirmed | The three panel components take `{ panelId }` and import nothing from tldraw. They need two providers above them: `AppStateProvider` and `PanelCommandsProvider`, which throws if missing (`src/PanelHeader.tsx:24-28`). Word Graph also needs `WordGraphProvider` (`src/panels/NotesFormattingTooltip.tsx:47`). |
| **A5** | Partially true | See §A.1. |
| **A6** | Confirmed | `src/panelRegistry.ts:184-295`. The one-Music-panel rule is enforced at `src/AppState.tsx:255`, `src/App.tsx:299-312` and `:739-753`. The type-to-component map is private to `src/PanelShape.tsx:31-36` and must be moved. |
| **A7** | Confirmed | `withPanelEdit` as above. Loading a board clears history (`src/App.tsx:191`). The undo and redo buttons are tldraw components (`src/AppChrome.tsx:45-55`, `:150-157`). |
| **A7b** | Confirmed | `src/panelRegistry.ts:31-32`, `:195`, `:226`. `togglePanelFocusView` at `src/App.tsx:455-483`. The size to give back is held only in memory (`:90`). The Images focus view listens on `window`, so it works outside the canvas (`src/panels/SlideshowPanel.tsx:24`, `:146-171`). |
| **A7c** | Confirmed | `src/PanelShape.tsx:104`, `:241-243`; `src/PanelHeader.tsx:79`. No stylesheet selects on `data-panel` except one screenshot-view rule for video (`src/styles/moment-view.css:45`). A panel's identity is carried by an inline style. |
| **A7d** | Mostly refuted | See §A.2. |
| **A8** | Confirmed | `Note` at `src/types.ts:109-126`. `activeNoteId` at `src/panelRegistry.ts:133`. |
| **A9** | Partially true, by a different mechanism | See §A.3. |
| **A10** | Confirmed | `src/App.tsx:403-423`; `:89`; `src/fullScreenMemory.ts`; `isWritingMode` at `src/panels/NotesPanel.tsx:19`. The full-screen size **is** written to the shape, so it is saved and undoable; only the knowledge that it is full screen is local to the window. It is restored on load (`src/App.tsx:205-212`). |
| **A11** | Confirmed | `src/momentView.tsx:10-14`, `:54-58`, `:66-78`, `:85`. Read-only is safe there only because nothing writes while it is on. |
| **A12** | Confirmed | `src/wordGraph/WordGraphWindow.tsx`: limits `:21-26`, drag and resize `:115-138`, maximise `:152`, drawn into `document.body` `:160`. `z-index: 7` (`src/wordGraph/wordGraph.css:2`). Its position is saved in its own database (`src/wordGraph/wordGraphStorage.ts:14`). It sits above the toolbar's menus and the app hides it while one is open (`src/styles/app-chrome.css:65-72`). |
| **A13** | Confirmed in code; needs a manual test | The player is created in `useSpotifyState` (`src/spotifyState.ts:236-267`), which runs above `<Tldraw>` (`src/AppState.tsx:110`). It is disconnected only when the session ends or the user logs out (`:196`, `:366`). |
| **A14** | Answered | See §A.4. |
| **A15** | Confirmed | Drag type at `src/panels/notesEmbed.tsx:35`; drop handler `:120-139`; drag source `src/panels/SlideshowPanel.tsx:350-366`; link format `src/panels/noteEmbedLink.ts:34-40`. |
| **A16** | Confirmed on committed `main`; being fixed in the working tree | At `HEAD`, importing a board copies documents unchanged, and picture ids differ between a live board and an archive. The uncommitted working tree adds `src/noteEmbedRemap.ts` to follow them. I ran no test. |

### A.1 Can panels be drawn outside the canvas? (A5)

**Verified.**

- No panel reaches `useEditor()`. Its only users are `AppChrome`, `AppState`, `CanvasContextMenu` and `PanelShape`.
- Pointer claiming, selection and the wheel scope are on the canvas wrapper in `src/PanelShape.tsx`, not in the panels.
- The panels' CSS depends on the wrapper class `.canvas-panel-shell` for: border, radius, shadow and blur (`src/styles/panel-shell.css:1-11`); the container the panels' size rules query (`:8-9`, used throughout `src/styles/full-screen.css:54-136`); handing the pointer back to content (`:25-34`); the theme ornament (`:364`); and the full-screen writing look (`src/styles/full-screen.css:21`, `:50`; `src/styles/notes.css:396`, `:759`).
- The full-screen header rule multiplies by `--tl-scale` (`src/styles/full-screen.css:51`), which only tldraw defines. Outside the canvas the frame must set it to 1.
- `.canvas-panel-shell` sets `pointer-events: none !important`. A floating frame must override that.

**Unverified.** Whether panels take font, size or colour from tldraw's container. The Word Graph window sets its own font (`src/wordGraph/wordGraph.css:5`), which suggests content outside does not get them. This is spike S1.

**Conclusion.** Feasible if the floating frame reuses the same shell class and wrapper. That is what the shared frame component is for.

### A.2 The theme system is not what the brief describes (A7d)

- *"One CSS file plus a JSON manifest per theme"*: **refuted.** A theme is one JSON file and the author writes no CSS (`src/themes/THEME_AUTHORING.md:3`, `:9`). The app compiles it to values set on the page root (`src/theme.ts:26-46`, `src/themes/compile.ts:31-52`).
- *Three tiers of values*: **confirmed** (`src/themes/tokens.ts:30`, `:75`, `:97`).
- *Stable `data-panel` / `data-state` hooks*: **not found.** Themes cannot target elements at all (`THEME_AUTHORING.md:90`).
- *`@layer` ordering*: **refuted.** Order is the import order in `src/styles.css:4-11`.
- *Layout independent of themes*: **true in effect.** A theme can only set values the schema names (`THEME_AUTHORING.md:11`, `:89`).

### A.3 The one-editor-per-document guard comes from panels (A9)

- The text editor itself has no dependency on the canvas (`src/panels/NotesEditor.tsx:77-101`).
- There is no separate list of open editors. A document's owner is the Writing panel with the lowest id that points at it (`src/notesState.ts:242-249`), and any other panel refuses to open it (`src/panels/NotesPanel.tsx:66-72`).
- Editor registration, the unsaved flag and the save timer are all per panel id (`src/notesState.ts:366-387`, `:482-506`).

**Consequence.** A page that used the text editor without a Writing panel would have no save path and would bypass the guard.

### A.4 What survives when a panel is rebuilt (A14)

| State | Where it lives | Survives? |
|---|---|---|
| Slideshow: pictures, playing, current picture, timer | Outside the component (`src/slideshowState.ts:434-447`) | Yes. The timer keeps running while nothing is drawn. |
| Slideshow: a fade in progress | Component state (`SlideshowPanel.tsx:409-410`) | No. |
| Slideshow: collection browser open, picture strip open, viewer open | Component state (`:52-60`) | No. |
| Music: player, track, login, search results | `useSpotifyState` (`src/spotifyState.ts:121-153`) | Yes. |
| Music: search text, search type, collapsed search, link field | Component state (`SpotifyPanel.tsx:62-77`) | No. |
| Music: volume slider | `useState(70)` (`SpotifyPanel.tsx:72`) | No. After a rebuild the slider reads 70 while the player keeps its real volume. Unverified by running. Fixed in step 7. |
| Document: text, pending save | Saved as the editor goes (`src/notesState.ts:382-386`) | Yes. |
| Document: undo history, cursor, scroll position | The editor instance | No. |
| Document: text size, paper width, zoom, formatting toolbar | localStorage (`NotesPanel.tsx:20-23`) | Yes. |

### A.5 Findings the brief did not mention

- **F1. The toolbar is inside tldraw** (`src/App.tsx:775`, `src/AppChrome.tsx:2`). Verified.
- **F2. The wheel can move and save the hidden canvas.** **Refuted for the Editor-mode layer** (spikes S1 and S2, §10.2). The container listener at `useDocumentEvents.mjs:181` only stops the browser's own Ctrl+wheel zoom. Panning and zooming come from listeners on the canvas element (`DefaultCanvas.mjs:39`), and the layer is outside it.
- **F3. Keys can delete panels the user cannot see.** tldraw binds its shortcuts on `document.body` (`useKeyboardShortcuts.mjs:31`). The app's own handler deletes the selected shapes on Delete or Backspace unless focus is in a text field (`src/App.tsx:326-334`). With the canvas hidden, Ctrl+A then Delete would delete every panel. Verified from code; not run.
- **F4. Paste can create a shape on the hidden canvas.** **Confirmed, and stopped by the guards** (spike S3, §10.2). The handler is bound only while tldraw counts itself focused and checks the shortcut preference (`useClipboardEvents.mjs:462-466`, `:498`), so blurring the editor or turning the preference off each stop it.
- **F5. The Word Graph window is in a different stacking context** from anything inside the tldraw container.
- **F6. The panel menu's four frame actions are a fixed list** (`src/PanelHeader.tsx:62-72`). Some make no sense for the page.

---

## Appendix B. Where this plan departs from the original brief

- **No read-only mode.** It would make half the panel controls do nothing, with no error (A2).
- **The page is a real Writing panel**, not the text editor used directly, and there is no separate "editor document" per board (§A.3).
- **Only the canvas layer is hidden**, not tldraw, because the toolbar is inside it (F1).
- **`WordGraphWindow` is not generalised.** It is a dialog: it swallows every key and all clipboard events, and Escape closes it (`WordGraphWindow.tsx:86-97`). Panels need the opposite. Only its rectangle arithmetic is reused, in a new module.
- **The commands in `App.tsx` are not made mode-aware.** `PanelCommandsContext` is already the seam, which keeps the footprint in shared files small.
- **"Exactly as in Canvas mode" is not met literally.** The gestures that belong to tldraw have no Editor-mode equivalent (§6.6).
- **The mode is not remembered per board.** The start-up setting decides it (§3).
- **Not a remote feature flag** (§7.14).
- **Not built on today's full screen** (§2.1).
- **The goal is a product question, not an architecture choice** (§1).
