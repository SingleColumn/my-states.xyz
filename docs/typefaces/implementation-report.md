# Writing panel typefaces: Cormorant Garamond and Anton

Branch `feature/writing-typefaces` (worktree `.worktrees/feature-writing-typefaces`). Nothing is committed, pushed, merged or deployed.

"Verified" means I ran it or measured it in this branch. "Assumed" means reasoning only.

## 1. How typography worked before (verified by reading the code)

| Question in the brief | What the code does |
|---|---|
| Typefaces available | Three, on selected words only: Sans serif, Serif, Typewriter. They are system font stacks (`notes.css`). The app UI uses Inter, self-hosted through `@fontsource-variable/inter`. |
| Where a font choice lives | In the note. It is the `textStyle` mark (`src/panels/notesTextStyle.ts`) with three attributes: font, size and colour. It is stored in the note's Markdown as `<span data-font="serif">…</span>`. |
| Panel-wide typography | Only the **base text size**: six steps, kept in `localStorage` (`mic:notes-editor-font-size`). The two largest are the social sizes, 40px/52px and 48px/62px. There is no panel-wide typeface, weight, letter spacing or line-height setting. |
| Where the control is | The right-click formatting bar, "Font" menu. It is a native `<select>`. |
| Themes | A theme may set a font stack, but only from fonts the browser already has. Themes do not touch the Writing panel's per-word fonts. |
| Persistence, export, sharing | The font travels inside the note Markdown. Export and import, reload and sharing all carry it with no extra code. Unknown values are dropped by an allow-list (`knownValue`, `readOpeningTag`), so the words stay and the styling is ignored. |
| Picture capture | **None exists in the app.** "Copy as" and "Export as" are removed from the context menu (`CanvasContextMenu.tsx`). Social images are made with ordinary screenshots (`docs/social-text-sizes`). |
| Text animations | `AnimationPreview.tsx` has its own copy of the allow-list and the font CSS. |
| Font synthesis | `font-synthesis: none` is set globally in `design-tokens.css`, so the browser never fakes bold or italic. |

## 2. Where the brief and the codebase disagree

1. **Typeface is content, not presentation state.** §9 says changing typeface must not modify the Markdown. A font choice is a mark on selected words, so it adds a `<span>` to the Markdown. That is how Font works today for the other three fonts. I kept it, because the alternative is a new panel-wide setting and a new persistence path, which §14 forbids. The words are never altered (verified).
2. **There is no panel-wide typeface.** "Use as the default font for the whole panel" is not possible without that new setting. Selecting all the text and choosing a font works.
3. **No capture pipeline exists.** §5 and §11 (waiting for fonts before capture, capture at different pixel ratios and zooms) have nothing to apply to. Screenshots are taken by the user outside the app. The fonts are self-hosted, so a screenshot shows them as the live panel does.
4. **The reference colours cannot be made with existing controls.** Text colour is limited to five named colours (muted, amber, red, blue, green). Page backgrounds come from board themes. `#FFDE00` on `#E51B19` and `#101827` on `#E8E4DC` are not reachable. The screenshots below set them with a temporary CSS override.
5. **A span cannot tighten a paragraph's leading.** Inline `line-height` can make a line taller but not shorter than its paragraph. See decision A.

## 3. What changed

Files modified:
- `src/panels/notesTextStyle.ts`: two new Font choices, `cormorant-garamond` and `anton`.
- `src/styles/notes.css`: typeface rules, weight handling, Anton leading, menu options shown in their own face.
- `src/animations/AnimationPreview.tsx`: same two values and CSS in the text-animation preview.
- `src/main.tsx`: font imports.
- `package.json`, `package-lock.json`: two font packages.
- `THIRD_PARTY_LICENSES.md`: two licence rows.

Files added:
- `public/licenses/cormorant-garamond-OFL-1.1.txt`
- `public/licenses/anton-OFL-1.1.txt`
- `src/panels/notesTextStyle.test.ts`
- `browser-tests/notes-typefaces.spec.ts`
- `docs/typefaces/` (this report and four screenshots)

No new persistence, data-model or settings code. The Font menu, the Markdown span and the allow-list are the existing ones.

## 4. Final typography configuration

| | Cormorant Garamond | Anton |
|---|---|---|
| Stored value | `cormorant-garamond` | `anton` |
| CSS family | "Cormorant Garamond Variable", Garamond, "EB Garamond", Georgia, serif | Anton, Impact, "Arial Narrow Bold", Arial, sans-serif |
| Weight | 500 | 400 |
| Line height | 1.35 on the span | 1.10 (see decision A) |
| Letter spacing | 0.01em | 0 |
| Case | unchanged | unchanged |
| Bold | real 700 (variable weight axis) | no bold face; no fake bold |
| Italic | real italic file | no italic face; no fake slant |

Bold and headings keep their own weight. The 500 and 400 apply only when words are not inside bold or a heading, so a bold word in Cormorant is 700.

## 5. Font sources, licences and sizes

Both come from Fontsource npm packages, as Inter already does. Both are SIL Open Font License 1.1, which allows redistribution. The licence text is in `public/licenses/` and the packages are in `THIRD_PARTY_LICENSES.md`. I did not check Google Fonts' own copies against these.

| File (woff2) | Bytes |
|---|---|
| Cormorant latin, upright / italic | 37,640 / 39,260 |
| Cormorant latin-ext, upright / italic | 33,736 / 34,392 |
| Anton latin | 18,612 |
| Anton latin-ext | 31,356 |

`dist` also contains Cormorant's Cyrillic and Vietnamese files and Anton's `.woff` fallbacks. They are never downloaded unless text needs them. The unicode-range subsets cover English, Spanish and the other Latin-script European languages.

Cost: **nothing is fetched** for a note with neither typeface (verified by a test that reads the resource list). A used face costs one file, 19 to 39 kB. The main JS bundle is unchanged apart from a few lines of CSS.

## 6. Tests

- `npm test` (Vitest and node tests): pass.
- `npm run build` (type-check and production build): pass.
- Browser, 158 tests in the `chromium` project covering notes editor, toolbar, text style, animations, writing durability, shared presentation, board sharing and panel headings: **all pass**.
- `notes-text-style.spec.ts` and the new spec on all three projects: pass.

New browser tests (`notes-typefaces.spec.ts`):
- Both faces are in the menu, shown in their own face, and the old three remain.
- The computed face is the real one, and the font file is actually loaded. The test checks `document.fonts` faces, because `document.fonts.check` returns true for a family that does not exist.
- The Markdown gains only the span, and the text size setting is untouched.
- Real bold and italic in Cormorant. Nothing faked in Anton: synthesis is off and only the 400 face exists.
- Reload, and export then import, keep both.
- Unknown or wrong-case names (`Anton`, `anton2`) fall back to plain words.
- At the 48px size: no horizontal overflow, and Anton lines at least 48px apart.
- No font file is fetched for a plain note.

## 7. Reference compositions

Screenshots in this folder:
- `composition-a-cormorant-navy.png`: Cormorant on `#101827`, 48px size.
- `composition-a-cormorant-black-medium.png`: `#111111`, the default size, plus the accent and quotation test lines and bold and italic.
- `composition-b-anton-red.png`: Anton `#E51B19` on `#FFDE00`, 48px size.
- `composition-b-anton-darkred.png`: the same with `#A80F0D`, 40px size.

What I saw (my own visual judgement, not an automated check):
- Cormorant Medium is legible on both dark backgrounds at both sizes. All the accented characters and curly quotes render in the face.
- Anton stacks tightly with no overlap or clipped letters.
- Red on yellow is high impact. The darker red is more comfortable at 40px. This is a taste call for you.
- The default panel is a tall, narrow 444px window, so Composition A's first line wraps at 48px ("certain / beauty").

## 8. Differences between live and captured rendering

None found. The screenshots come from the same live rendering, and there is no separate capture renderer.

## 9. Not verified (assumptions)

- 1:1 and 16:9 panel shapes. I used the default portrait panel only. No resizing or presets were tested.
- A shared board opened in a second browser. Export and import is verified, and the shared board carries the same Markdown. Fonts ship with the app, so nothing needs installing. I did not run a share round trip.
- Capture at other device pixel ratios, canvas zoom levels or after a cold load. A cold load was not tested against fonts finishing late. `font-display: swap` means a first paint can briefly use the fallback.
- Browsers other than Chromium. The paragraph leading is applied by an editor plugin (`wholeFaceLeading`), not by a `:has()` rule.
- Appearance on a phone. Not tested.

## 10. Known limitations

- Bold and Italic on Anton have no visible effect. The Markdown keeps them.
- Cormorant's 1.35 line height has no visible effect in a normal paragraph. At the social sizes it is slightly looser than the 1.3 base.
- The largest base size is 48px. The old "much larger" word size (1.6em) is still readable from Markdown but has no menu entry now. Poster-style Anton may want something bigger. I did not change the size system.

## 11. Decisions for you

A. **Anton leading.** Because a span cannot tighten a paragraph, I added a rule: a paragraph set wholly in Anton, with no manual size, is marked by an editor plugin and gets 1.1 leading. (An earlier `:only-child` CSS rule also matched a paragraph with one Anton word among plain text, because CSS ignores text nodes. A review caught it and the plugin replaced it.) A paragraph that mixes Anton with other text keeps the normal leading, so lines never collide. Alternative: drop the rule, and Anton keeps the base leading (1.3 at the social sizes).
B. **Menu preview.** I showed all five Font options in their own face, not only the two new ones, so the list looks consistent. Say if you want the old three left plain.
C. **Poster scale.** Is 48px enough for Anton, or do you want a larger size step? Separate piece of work.
D. **Colours.** Composition A and B need custom colours the app does not offer. Do you want preset colours added later? Out of scope here.
