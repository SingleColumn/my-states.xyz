# Social compact, three text faces, and a Writing-led square

Starting point: branch `main`, commit `a396f7a`. Nothing is committed, pushed or deployed. Unrelated worktree changes (`docs/social-text-sizes/*` untracked, `.worktrees/feature-user-auth`) were left alone.

"Measured" = measured in real Chromium rendering in the screenshot view (`metrics.json`). "Reasoned" = not measured.

## Where the brief and the code disagreed

1. **There is no panel-wide typography setting.** A typeface is a choice on selected words (the Font menu in the right-click bar), stored in the note as `<span data-font="...">`. So "typography preference persistence" does not exist, and the new faces follow the same path as Cormorant, Anton and Montserrat did (allow-list value, no schema or storage change). They survive reload and sharing because they are note text. "Existing Serif" is Georgia, a system font, so its look and widths depend on the operating system; these measurements are on Windows.
2. **Text size** values matched the brief exactly (17/25, 19/30, 21/34, 24/40, 40/52, 48/62; Medium default). Only the new row was added.
3. **Catalogue**: eight entries, all already *approved* (2026-12-10), four 16:9 and four 1:1. The existing 1:1 Images + Writing "Balanced" is **stacked** (825x825, Writing 825x345), so the side-by-side comparison layout is a manual arrangement (below).
4. The first line of every note is drawn as a 1.5x title. All measurements use a one-word title line, "Harbour", then the passage.

## 1. Text size

`social-compact`, label "Social compact", 36 px / 46 px, between Extra large and Social. Menu: seven buttons in the existing row, still narrow (`controls/text-size-menu.png`); the picture sizes group now starts at Social compact. Same localStorage key; no new persistence.

## 2. Typefaces

| Label | Stored value | Family | Weights | Source / licence |
|---|---|---|---|---|
| Editorial Serif | `editorial-serif` | Source Serif 4 (variable, weight + optical size) | 400, 700, real italics | `@fontsource-variable/source-serif-4` 5.3.2, OFL-1.1 |
| Compact Sans | `compact-sans` | Roboto Condensed (variable weight) | 400, 700, real italics | `@fontsource-variable/roboto-condensed` 5.3.1, OFL-1.1 |
| Editorial Sans | `editorial-sans` | IBM Plex Sans Condensed (static) | 400, 700, real italics | `@fontsource/ibm-plex-sans-condensed` 5.3.1, OFL-1.1 |

Letter spacing is set to `normal` (a Paper theme tracks body text by 0.004em, caught by a test), no transform, no compression, line height is the size's own. Tooltips on the options name the family. Licence texts are in `public/licenses/`, listed in `THIRD_PARTY_LICENSES.md`. No external font requests: self-hosted WOFF2 from npm.

**Loading**: declared at start-up, fetched only when text uses the face (a browser test checks nothing is fetched for a plain note). Cost for a face used in English or Spanish (latin subset): Source Serif 122 kB upright (+130 kB italic), Roboto Condensed 51 kB (+57 kB), Plex 20 kB regular (+20 kB bold, +21 kB each italic). Latin-ext adds 101/110, 34/37 and about 16 kB per file. Everything added to the package: about 790 kB across all files and subsets, none loaded unless needed.

**Optical size (measured)**: the weight-only Source Serif file is the 14-pt text cut at every size: its line width at 40 px was 27,499 px for the 259-word text, versus 24,638 px with optical sizing (10% narrower) and 25,544 px for Georgia. I therefore ship the optical-size build; the browser applies it automatically. The cost is 2.4x the file size. Source: `source-serif-opsz.json`.

## 3. Layout

`images-writing-writing-led-1-1`, family `images-writing`, variant `writing-led`, 1:1, **draft**.

| Panel | x | y | w | h |
|---|---:|---:|---:|---:|
| Images | 0 | 0 | 320 | 900 |
| Writing | 335 | 0 | 565 | 900 |

The proposed 310 is below the Images panel's 320 minimum, so the stated alternative was used (35.6 : 63.6 of the width).

Catalogue changes: `writing-led` added to the `images-writing` variants; new `LAYOUT_VARIANT_RATIOS` table naming the one combination that is square-only; the validator expects every listed ratio except those, and now reports `unsupported-ratio` if a ratio that is not supported is added. All other checks are unchanged. The picker shows it only under 1:1, labelled "Writing-led" with a Draft tag (`controls/layout-picker-square.png`). It is a draft, so it shows in development only. Totals: four 16:9 and five 1:1.

## 4. Measured text capacity

Setup: screenshot view, one-word title, 259-word synthetic text (`browser-tests/capacity-diagnostic.spec.ts`, dev-only, runs with `CAPACITY=1`). Text area = panel minus 28 px padding all round: **385 x 842** (balanced side-by-side, 443 wide) and **507 x 842** (Writing-led, 565 wide). "Visible words" = words fully inside the text area, in order. Every font was confirmed loaded and the computed family, size and line height checked. Balanced = Images 442 / Writing 443 with a 15 gap (my assumption for the owner's example; the exact example geometry was not given).

| Layout | Typography | Size | Visible words | 80-word passage fits | Relative |
|---|---|---:|---:|---|---:|
| Balanced reference | Existing Serif | 40 | 44 | No (44) | 100% |
| Balanced reference | Existing Serif | 36 | 60 | No (60) | 136% |
| Balanced reference | Source Serif 4 | 40 | 44 | No | 100% |
| Balanced reference | Roboto Condensed | 40 | 53 | No | 120% |
| Balanced reference | IBM Plex Sans Condensed | 40 | 52 | No | 118% |
| Writing-led | Existing Serif | 40 | 63 | No | 143% |
| Writing-led | Roboto Condensed | 40 | 75 | No | 170% |
| Writing-led | IBM Plex Sans Condensed | 36 | 92 | Yes | 209% |

Other measured points (full set in `metrics.json`): Typewriter at 40 holds 31 (balanced) and 41 (Writing-led): 70% and 65% of Serif's words. Source Serif 4 at 36: 63 vs Serif 60. In the existing 825x345 stacked layout, Serif at 40 holds 30. A word did not overflow horizontally in any run (longest word 371 px in a 385 px column, so very close in the narrow balanced panel).

## 5. What the evidence says

- **Social compact is the single largest gain** (+36% words in the balanced panel for 10% less type, by gaining two lines and reflowing).
- **Writing-led** gives +43% with the same Serif at 40, because the column is 507 instead of 385. Combined with a condensed face at 36 the 80-word paragraph fits.
- **Roboto Condensed** gives +18-20% over Serif and Plex Condensed +13-18% at the same size (40 px, both layouts). These are modest, not transformative; both read larger-looking than Serif at equal point size.
- **Source Serif 4 offers no capacity gain** over Georgia (equal or +1 to +5 words). Its value is aesthetic, not capacity. Not removed, per the brief. Reported for the owner to decide.
- Condensed sans looks clean at 36-40 px on the 360 px sheets; Roboto is more functional and slightly narrower, Plex has a more distinctive, editorial rhythm. This is my reading of the images: owner judgement required.
- Whether 36 px is readable on a phone is not something I can establish; it is 14.4 px effective at 360 px wide. Look at `mobile/*__360.png` on a phone.

## 6. Images in the narrow panel

In the screenshot view the picture fills its panel and is cropped to the centre (`object-fit: cover`, measured). Portrait, square and landscape pictures from the bundled collection were captured in the 320x900 panel (`images-panel/`). The picture box is 292x850, so the share of each picture's width that stays visible is (computed from the measured natural sizes): portrait 1440x1919 about 46%; square 1440x1440 about 34%; 16:9 landscape 1439x803 about 19%. It suits tall, centred subjects (a standing figure, skyline, tree, doorway); wide landscapes and edge-weighted subjects lose most of their content. No cropping behaviour was changed.

## 7. Files

Mobile images (whole composition scaled with Lanczos from true-size captures): `mobile/<layout>__<font>__<size>__<passage>__<320|360|390>.png` (320 and 390 only for the 60- and 80-word passages). Contact sheets at 360: `contact-sheets/{reflection20,paragraph60,paragraph80,poem,spanish}-360.png`, nine combinations each (the eight priority ones plus Typewriter balanced). `original/` (28 MB) and `mobile/` (13 MB) are not committed; regenerate with the capture spec then `make-sheets.py`. The contact sheets are committed. `make-sheets.py` rebuilds mobile and sheets from `original/`.

Changed source: `notesBaseTextSize.ts`, `NotesPanel.tsx`, `notesTextStyle.ts`, `NotesFormattingTooltip.tsx`, `notes.css`, `main.tsx`, `AnimationPreview.tsx`, `layoutCatalogue.ts`, tests, licences, `package.json` and lock, `tsconfig.browser-tests.json` (excludes the diagnostic).

## 8. Tests

- `tsc -b`, `npm run build`: pass.
- `vitest run`: 91 files, 967 tests pass.
- Playwright (all three theme projects): layout-picker, layout-authoring, notes-typefaces, notes-text-style, notes-toolbar: pass (after updating counts 6 to 7, 8 to 9). Layout-arrangement, layout-acceptance, notes-editor (chromium project): 97 pass.
- New tests: Social compact (menu order, 36/46, reload, no resize, screenshot view); each new face (family, weights 400/700, real italic, normal spacing, size untouched, markdown, fonts loaded, nothing fetched until used); Spanish text; layout validation (square-only, geometry, minimum, missing and unsupported ratios); picker schematic, apply, undo; size untouched by the layout.
- Not run: the full Playwright suite; other themes were covered only by the projects above.

## 9. Limitations

- Georgia and Courier New are system fonts: counts change on another OS.
- Capacity is quantised by lines of about three words; small differences (1-3 words) are noise.
- No browser other than Chromium was used.
- The layout geometry and 35:65 split are unreviewed visually by you; it stays draft.
