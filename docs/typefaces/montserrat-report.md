# Montserrat ExtraBold: implementation report

Same branch and worktree as the earlier typefaces: `feature/writing-typefaces`, `.worktrees/feature-writing-typefaces`. Nothing is committed, pushed, merged or deployed. This work sits on top of the uncommitted Cormorant Garamond and Anton changes.

"Verified" means I ran or measured it here. "Assumed" means reasoning only.

## 1. Summary

Montserrat ExtraBold is the sixth choice in the Writing panel's Font menu, stored as `montserrat-extrabold`. It is an extension of the existing mechanism, with no refactor: one new value in the allow-list, one CSS block, four font imports per subset, and one table row in the tests.

## 2. What the earlier work already gave me (verified)

- A typeface is a value of the per-word `data-font` mark. It lives in the note's Markdown as `<span data-font="…">`.
- A typeface is defined by one CSS block in `src/styles/notes.css`, one entry in `textStyleChoices`, a copy in `AnimationPreview.tsx`, and self-hosted Fontsource CSS imported in `main.tsx`.
- Persistence, export, import and sharing carry the Markdown, so they needed no change.
- The earlier tests were not reusable per typeface, so I added a `typefaces` table in `notes-typefaces.spec.ts`. The shared tests now run once per row for all three faces, and they also pin the Cormorant and Anton settings (weight, spacing, leading).
- There is still no in-app image capture, no text-alignment control and no vertical alignment control. These matter for the compositions (see section 6).

## 3. Final configuration

| | Value | Same as proposed? |
|---|---|---|
| Stored value | `montserrat-extrabold` | yes |
| Family | Montserrat, "Helvetica Neue", "Segoe UI", Arial, sans-serif | yes |
| Weight | 800, a real face | yes |
| Bold inside it | 900, a real face | extension (brief 3.2 suggestion) |
| Italic | real 800 italic; bold italic is real 900 italic | yes |
| Letter spacing | 0.05em | **kept** |
| Line height | 1.15 on the span; a paragraph made wholly of one Montserrat span takes 1.15 × the text size | yes |
| Case | unchanged; no `text-transform` | yes |
| Stretch, style | normal | yes |

**Letter spacing.** I compared 0.03em, 0.05em and 0.07em on "NOTHING STANDS STILL." and "MAKE SOMETHING MATTER." (images below). 0.03em lets neighbouring round letters nearly touch, which pushes it back towards Anton's density. 0.07em is airy and starts to loosen words at small sizes. I kept 0.05em because it is clearly more open than Anton without losing the word shape. This is my visual judgement and is yours to overrule.

**Static versus variable.** Static files win for this use:

| Option | Typical cost (Latin, upright 800) | All four cuts, Latin |
|---|---|---|
| Static 800, 900, 800 italic, 900 italic | 19.0 kB | about 75 kB, fetched only if bold or italic is used |
| Variable (all weights) | 38.0 kB, plus 39.6 kB if italic is used | about 78 kB |

Both are the same size if every cut is used, but a note using only ExtraBold costs half as much with static files. `font-synthesis: none` still applies, so every weight and slant shown is a real face.

## 4. Font source and licence

`@fontsource/montserrat` 5.3.1 from npm (Fontsource), built from the official Montserrat project (`JulietaUla/Montserrat`). Licence: SIL Open Font License 1.1, which allows redistribution. Licence text is in `public/licenses/montserrat-OFL-1.1.txt`, and the package is listed in `THIRD_PARTY_LICENSES.md`. I did not compare these files with Google Fonts' own copies.

Asset sizes, woff2:

| Subset | 800 | 800 italic | 900 | 900 italic |
|---|---|---|---|---|
| Latin | 19,012 | 19,720 | 18,020 | 18,624 |
| Latin Extended | 33,624 | 35,180 | 32,420 | 33,800 |

`dist` also holds a `.woff` fallback of each. Fontsource's CSS lists both, and a browser only downloads one. A note without Montserrat downloads none of these (verified by test; the shared lazy-load test now also matches "montserrat"). Latin covers the Spanish accents, ¿ and ¡; Latin Extended covers Central and Eastern European letters.

## 5. Files

Modified: `src/panels/notesTextStyle.ts`, `src/styles/notes.css`, `src/animations/AnimationPreview.tsx`, `src/main.tsx`, `THIRD_PARTY_LICENSES.md`, `package.json`, `package-lock.json`, `src/panels/notesTextStyle.test.ts`, `browser-tests/notes-typefaces.spec.ts`.
Added: `public/licenses/montserrat-OFL-1.1.txt`, and the images in `docs/typefaces/montserrat/`.

Anton and Cormorant CSS were not touched, apart from the shared Anton paragraph-leading rule getting a Montserrat sibling next to it. Their settings are pinned by the parameterised tests.

## 6. Reference compositions

Method. All images are taken from the real app in Chromium at the largest base size (Social large, 48px) unless noted, in a 900 × 897 px editor area (16:9 is 1280 × 720). The other panels were hidden and the canvas reset to 100%.

Three things in the images are **not** done with existing controls, because the app does not offer them:
- Colours: `#FFDE00`, `#E51B19`, `#FF8A00`, `#142D70`, `#FF90C2`, `#111111`, `#101827` and `#E8E4DC` are set by a temporary CSS override.
- Centred alignment: there is no text-alignment control. Centring is a CSS override.
- Vertical centring and a hidden title line: also overrides, so the composition sits in the middle of the frame. In the real app the text starts at the top.

Images in `docs/typefaces/montserrat/`:
- A: `A-red-on-yellow-square.png`, `A-red-on-yellow-16x9.png`, `A-darker-red-on-yellow-square.png`
- B: `B-blue-on-orange-square.png`
- C: `C-black-on-pink-square.png`
- D: `D-mixed-case-square.png`, `D-accents.png`
- E: `sheet-E1-same-size-anton-vs-montserrat.png`, `sheet-E2-matched-width-anton-vs-montserrat.png`
- Spacing: `sheet-spacing-A.png`, `sheet-spacing-B.png`, `sheet-spacing-zoomed-2.67x.png`
- Phone widths: `sheet-mobile-A.png`, `-B`, `-C`, `-D` (each at 360, 390 and 430 px wide)

My visual notes (judgement, not measurement):
- **A.** Wide, round, geometric letters with a calm rhythm. Red on yellow has strong impact. At phone width the three lines are readable but small. The darker red `#A80F0D` is a slightly easier read and I would use it for small sizes. I did not compute contrast ratios.
- **B.** Navy on orange reads well. The long word SOMETHING still fits on one line at 48px.
- **C.** Two short words keep their presence in a lot of empty space, though they are small in the frame.
- **D.** Lowercase is readable, with generous word spacing. ExtraBold is heavy for sentences, so I would think of it as short-sentence only. The accent lines render with the real face, including Á É Í Ó Ú Ü Ñ, ¿ and ¡.
- **E, same size.** At 48px Montserrat's widest line is 257 px, Anton's 148 px, so Montserrat is about 1.7 times wider. Anton looks dense and vertical. Montserrat looks open and horizontal.
- **E, matched width.** The sizes are fixed steps, so I could not match exactly. Anton at 48px (148 px wide) against Montserrat at 24px (roughly 130 px wide, by my measurement) is the closest pair. Montserrat is lighter and rounder at that size. I did not compress either face.

Findings:
- At the largest size, Montserrat's widest line fills about 30 percent of a 900 px square. On a 360 px phone that is roughly 19px type, with capitals about 13px tall. Fine for a short slogan, small for a poster. This is the same finding as for Anton: the size system tops out at 48px. I did not add sizes.
- Letter-spacing also adds space after the last letter of a line, so centred lines sit about 1.2 px left of true centre at 48px. Not visible in the images.

## 7. Tests

Run in `.worktrees/feature-writing-typefaces`:
- `npm test`: 91 files, 963 unit tests pass, and 13 node tests pass.
- `npm run build`: pass.
- Browser results: the new typeface spec passed on the `chromium` project (15 of 15 before the last menu-list edit, and the menu test was then updated). The final wider run across all three projects had not finished when this was committed, so it is **not** reported as passing here. Earlier in this work, 158 related tests passed in the `chromium` project, before Montserrat was added.

New and extended tests (`notes-typefaces.spec.ts`, `notesTextStyle.test.ts`):
- Montserrat is in the Font menu, shown in its own face (extended the existing menu test).
- Table-driven, one run per typeface: computed family, weight, letter spacing (as em), paragraph leading, no case change, no italic or stretch, accents and ¿QUÉ? kept, the font file actually loaded, the Markdown untouched, and the choice kept across a reload.
- Montserrat only: bold is 900, italic is a real 800 italic, bold italic is 900 italic, all four faces load, bold keeps the spacing.
- Letter spacing scales with text size: 0.95px at the default size and 2.4px at 48px.
- Long capital words, accents and "¡IMAGINA ALGO DIFERENTE!" wrap inside the panel at 48px, with no horizontal overflow and lines at least 52px apart.
- Anton and Cormorant settings pinned by the same table, so any later change to them fails a test.
- Export and import and the lazy-load check were extended or kept from the previous round; unknown names fall back as before.

## 8. Not verified (assumptions)

- **Shared boards.** Export and import is tested. The share link uses the same Markdown, but I did not open a share in a second browser.
- **Capture.** The app has no capture mechanism, so there is nothing to wait for. The screenshots here are Playwright captures of the live panel. I did not test other device pixel ratios, other canvas zoom levels, or a cold load against late font loading (`font-display: swap` means a first paint may briefly use the fallback).
- **Switching boards, Canvas and Editor modes, hiding and maximising the panel, layout presets and undo.** Not tested for Montserrat specifically. The choice is part of the note text, so I expect these to behave like the other fonts, but that is an assumption.
- **Cursor and selection when choosing a typeface.** Not specifically retested; the Font menu code path is unchanged.
- **Other browsers.** Chromium only. The paragraph leading comes from an editor plugin, not browser-specific CSS.
- **Headings, blockquotes, lists, links, footnotes and embeds with Montserrat.** Not individually tested. A heading inside a span keeps the heading's weight by an existing rule.
- The brief's 1:1 and 16:9 evaluation covered one composition at 16:9 and the others at 1:1.

## 9. Known limitations

- Bold inside Montserrat is 900, which is only a little heavier than 800. It is visible next to normal text but subtle.
- No text-alignment, vertical-alignment or custom colour controls exist, so the compositions can only be reproduced approximately with existing controls.
- 48px is the largest size.

## 10. Decisions for you

1. **Letter spacing:** keep 0.05em, or choose 0.03em or 0.07em? Compare `sheet-spacing-zoomed-2.67x.png`.
2. **Bold at 900:** keep it, or leave bold at 800 so bold has no visible effect, as with Anton?
3. **Proposals outside this scope:** a text-alignment control, a vertical-centre option, and a size above 48px would let the compositions be made in the app. Say if you want any of them specified separately.
