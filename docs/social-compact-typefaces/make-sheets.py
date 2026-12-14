"""Scales each true-size composition capture (original/) to phone widths and builds contact sheets.

Run after the capture step of browser-tests/capacity-diagnostic.spec.ts:  python make-sheets.py
The whole composition is scaled as one picture (Lanczos), never the Writing panel alone.
"""
import json, os
from PIL import Image, ImageDraw, ImageFont

HERE = os.path.dirname(os.path.abspath(__file__))
shots = json.load(open(os.path.join(HERE, 'shots.json')))
os.makedirs(os.path.join(HERE, 'mobile'), exist_ok=True)
os.makedirs(os.path.join(HERE, 'contact-sheets'), exist_ok=True)

LAYOUT = {'balanced-side-by-side': 'Balanced', 'writing-led-new': 'Writing-led'}
FONT = {'serif': 'Serif', 'typewriter': 'Typewriter', 'editorial-serif': 'Source Serif 4', 'compact-sans': 'Roboto Condensed', 'editorial-sans': 'IBM Plex Condensed'}
ORDER = [('balanced-side-by-side', 'serif', 40), ('balanced-side-by-side', 'serif', 36), ('balanced-side-by-side', 'editorial-serif', 40),
         ('balanced-side-by-side', 'compact-sans', 40), ('balanced-side-by-side', 'editorial-sans', 40), ('writing-led-new', 'serif', 40),
         ('writing-led-new', 'compact-sans', 40), ('writing-led-new', 'editorial-sans', 36), ('balanced-side-by-side', 'typewriter', 40)]
try:
    label_font = ImageFont.truetype('arial.ttf', 15)
except OSError:
    label_font = ImageFont.load_default()

def scaled(img, width):
    return img.resize((width, round(img.height * width / img.width)), Image.LANCZOS)

for s in shots:
    img = Image.open(os.path.join(HERE, 'original', s['name'] + '.png')).convert('RGB')
    widths = (320, 360, 390) if s['passage'] in ('paragraph60', 'paragraph80') else (360,)
    for w in widths:
        scaled(img, w).save(os.path.join(HERE, 'mobile', f"{s['name']}__{w}.png"), optimize=True)

for passage in ('reflection20', 'paragraph60', 'paragraph80', 'poem', 'spanish'):
    tiles = []
    for layout, font, size in ORDER:
        name = f'{layout}__{font}__{size}__{passage}'
        tiles.append((f'{LAYOUT[layout]} · {FONT[font]} · {size}px', Image.open(os.path.join(HERE, 'mobile', f'{name}__360.png'))))
    cols, gap, head = 3, 16, 24
    w, h = tiles[0][1].size
    rows = (len(tiles) + cols - 1) // cols
    sheet = Image.new('RGB', (cols * w + (cols + 1) * gap, rows * (h + head) + (rows + 1) * gap), (24, 24, 24))
    draw = ImageDraw.Draw(sheet)
    for i, (label, tile) in enumerate(tiles):
        x = gap + (i % cols) * (w + gap)
        y = gap + (i // cols) * (h + head + gap)
        draw.text((x, y), label, fill=(230, 230, 230), font=label_font)
        sheet.paste(tile, (x, y + head))
    sheet.save(os.path.join(HERE, 'contact-sheets', f'{passage}-360.png'), optimize=True)
print('done')
