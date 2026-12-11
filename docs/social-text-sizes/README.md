# Writing text sizes for pictures shared on social media

Two sizes were added to the Writing panel's Text size choice, for compositions that will be shared as an image and seen on a phone.

| Setting | id | Font size | Line height |
|---|---|---:|---:|
| Small | `small` | 17 px | 25 px |
| Medium (default) | `medium` | 19 px | 30 px |
| Large | `large` | 21 px | 34 px |
| Extra large | `xlarge` | 24 px | 40 px |
| **Social** | `social` | 40 px | 52 px |
| **Social large** | `social-large` | 48 px | 62 px |

Stored in the same browser-local preference as before (`mic:notes-editor-font-size`). Nothing about boards, notes, sharing or layouts changed.

## What is in this folder

Only this README, the menu and bar screenshots are committed. The composition images (`original/`, `mobile/`, `contact-*.png`, about 38 MB) were left out of the repository and are kept locally.

- `menu-*.png` – the Text size row in the panel menu (Default, Terminal, Paper themes).
- `original/` – each composition at its real size, in screenshot view. Names: `<layout>-<content>-<size>.png`.
- `mobile/` – the same composition scaled as a whole to 320, 360 and 390 px wide (`…-360.png`). View these on a phone at 1:1.
- `contact-<layout>-<content>.png` – sizes down the side, feed widths across, at true pixels.
- `metrics/metrics.json` – measured column width, lines and words visible.

Layouts: `classic` (Images + Writing + Music, 900), `writing-led` (900), `balanced` (Images + Writing, 825).
Content: `reflection` (with a one-word title line), `reflection-untitled`, `poem`, `paragraph`.

## Finding that changes how these sizes feel: the first line is drawn as a title

The first line of every note is styled as the note's name at **1.5 x** the text size, in bold. At Social that line is 60 px; at Social large it is 72 px. A single-paragraph reflection with no title line is therefore *all* title (see `reflection-untitled`): large, bold and heavy in a 399-wide panel. A short title line followed by the text reads much better (see `reflection`). This is existing behaviour and was not changed.

## Capacity (measured, screenshot view)

Text column after padding, and what fits without scrolling. Words are counted from a long harbour passage with a one-word title.

| Layout | Panel | Column | Size | Lines in view | Words in view |
|---|---:|---:|---|---:|---:|
| Classic | 399 x 450 | 375 | 24 px | 10 | 54 |
| | | | 40 px | 8 | 26 |
| | | | 48 px | 6 | 12 |
| Writing-led | 399 x 900 | 374 | 24 px | 22 | 124 |
| | | | 40 px | 16 | 52 |
| | | | 48 px | 13 | 33 |
| Balanced | 825 x 345 | 801 | 24 px | 8 | 92 |
| | | | 40 px | 6 | 40 |
| | | | 48 px | 5 | 27 |

Words per line in the 375 px column: about 4 at 40 px, about 3 at 48 px. No word overflowed the column in any case; the longest ordinary word measured 298 px at 40 px and 306 px at 48 px, so a word of about 12+ letters is close to filling a 375 px line at Social large.

Effective size when the whole composition is shown 360 wide: 900-wide board 16.0 px (Social) and 19.2 px (Social large); 825-wide board 17.5 px and 20.9 px. In the 360 px images the Social text is comfortable to read and Social large is clearly prominent.

## Assessment

- **Social (40 px)** is the practical choice. In Classic it holds a title plus about 25 words; in Writing-led about 50; in Balanced about 40. Short poems keep their line breaks, though a 399-wide column wraps lines of more than about 4 words, which breaks a verse line into two (visible in `contact-writing-led-poem.png`).
- **Social large (48 px)** is restrictive in the two 399-wide panels. In Classic only 6 lines fit: the 20-word reflection with a title is cut off mid-line (`contact-classic-reflection.png`). It suits a very short line or two in Writing-led, or a short quotation in Balanced.
- **Line heights** (52 and 62 px, ratio 1.30 and 1.29) look right: slightly tighter than the ordinary sizes, which suits display-size text. No change recommended.
- **Clipping**: the panel cuts text at its bottom edge rather than at a whole line, so a note longer than the panel leaves a half-line visible in the picture. Existing behaviour; worth knowing before sharing.

## Limitations

- The size is a browser preference. Someone opening a shared interactive board sees it at their own size; only a screenshot carries your size.
- The sizes are not tied to a layout or to the picture's width; nothing warns when the text will not fit.
- The first-line title scaling above applies at every size.
