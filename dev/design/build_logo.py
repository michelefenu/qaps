#!/usr/bin/env python3
"""Build the Threshold SQL logo assets from one symbol definition (D017).

Writes into design/logo/final/:
  symbol.svg                 monochrome symbol (currentColor), 8x8 pixel grid
  app-icon.svg               app icon master: Laguna symbol on an Ossidiana tile
  wordmark.svg               monochrome lockup, text outlined (currentColor)
  wordmark-dark.svg / -light.svg   coloured lockups for Nur Dark / Light
and public/favicon.svg for the web build.

Needs fontTools, brotli and uharfbuzz (only for the outlined wordmark):
  python3 -m venv /tmp/fontvenv && /tmp/fontvenv/bin/pip install fonttools brotli uharfbuzz
  /tmp/fontvenv/bin/python dev/design/build_logo.py
Then regenerate the platform icons with: npx tauri icon design/logo/final/app-icon.svg
"""
from io import BytesIO
from pathlib import Path

import uharfbuzz as hb
from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.pens.transformPen import TransformPen
from fontTools.ttLib import TTFont
from fontTools.varLib.instancer import instantiateVariableFont

ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / "design/logo/final"
INTER = ROOT / "node_modules/@fontsource-variable/inter/files/inter-latin-wght-normal.woff2"

# Concept B "Broken jamb": the right jamb breaks at mid-height and steps outward.
# Cells on an 8x8 grid (x, y, w, h); one cell = 6 units of a 48 viewBox, so every edge
# lands on whole pixels at 16, 24, 32 and 48 px.
CELL = 6
# Outlines in cell coordinates: the frame (lintel, left jamb, upper right jamb) as one
# polygon, and the displaced lower segment. One path per shape avoids antialiasing
# seams between adjacent rectangles.
SYMBOL = [
    [(1, 1), (6, 1), (6, 4), (5, 4), (5, 2), (2, 2), (2, 8), (1, 8)],
    [(6, 4), (7, 4), (7, 8), (6, 8)],
]

NUR = {
    "ossidiana": "#23272b", "orbace": "#e2dbc4", "laguna": "#8ebdb6",
    "chiaro": "#f8f5ed", "basalto": "#585c69", "laguna_scura": "#527e77",
}


def symbol_rects(scale: float = 1.0, dx: float = 0.0, dy: float = 0.0) -> str:
    """The symbol as one <path>, `scale` relative to the 48-unit viewBox."""
    def pt(x: float, y: float) -> str:
        return f"{dx + x * CELL * scale:g} {dy + y * CELL * scale:g}"
    d = "".join("M" + "L".join(pt(x, y) for x, y in poly) + "Z" for poly in SYMBOL)
    return f'<path d="{d}"/>'


def instance(weight: int) -> tuple[TTFont, bytes]:
    font = instantiateVariableFont(TTFont(INTER), {"wght": weight})
    font.flavor = None
    buf = BytesIO()
    font.save(buf)
    data = buf.getvalue()
    return TTFont(BytesIO(data)), data


def text_path(text: str, weight: int, size: float, x0: float, baseline: float,
              tracking: float = 0.0) -> tuple[str, float]:
    """Outlines `text` shaped by HarfBuzz (kerning included); returns (path d, advance)."""
    font, data = instance(weight)
    upem = font["head"].unitsPerEm
    hb_font = hb.Font(hb.Face(data))
    buf = hb.Buffer()
    buf.add_str(text)
    buf.guess_segment_properties()
    hb.shape(hb_font, buf, {"kern": True, "liga": True})
    glyphs = font.getGlyphSet()
    order = font.getGlyphOrder()
    scale = size / upem
    pen = SVGPathPen(glyphs)
    x = 0.0
    for info, pos in zip(buf.glyph_infos, buf.glyph_positions):
        name = order[info.codepoint]
        t = TransformPen(pen, (scale, 0, 0, -scale, x0 + (x + pos.x_offset) * scale,
                               baseline - pos.y_offset * scale))
        glyphs[name].draw(t)
        x += pos.x_advance + tracking * upem
    return pen.getCommands(), x * scale


def cap_height(size: float) -> float:
    font, _ = instance(600)
    return font["OS/2"].sCapHeight / font["head"].unitsPerEm * size


def svg(view_w: float, view_h: float, body: str, title: str, extra: str = "") -> str:
    return (f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {view_w:g} {view_h:g}"{extra} '
            f'role="img" aria-label="Threshold SQL">\n  <title>{title}</title>\n  {body}\n</svg>\n')


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)

    symbol = svg(48, 48, f'<g fill="currentColor">{symbol_rects()}</g>', "Threshold SQL")
    (OUT / "symbol.svg").write_text(symbol)
    (ROOT / "public/favicon.svg").write_text(
        svg(48, 48, f'<rect width="48" height="48" rx="8" fill="{NUR["ossidiana"]}"/>'
                    # Full scale, raised half a cell (= 1 px at 16 px) so it sits centred.
                    f'<g fill="{NUR["laguna"]}">{symbol_rects(1, 0, -3)}</g>', "Threshold SQL"))

    # App icon master, 1024 px: tile with a margin so macOS/Linux docks look balanced;
    # the 8x8 symbol is scaled by 13 (cell = 78 px), i.e. still on whole pixels.
    s = 13  # one cell = 6 * 13 = 78 px
    tile = (f'<rect x="64" y="64" width="896" height="896" rx="200" fill="{NUR["ossidiana"]}"/>'
            f'<g fill="{NUR["laguna"]}">{symbol_rects(s, 512 - 4 * 78, 512 - 4.5 * 78)}</g>')
    (OUT / "app-icon.svg").write_text(svg(1024, 1024, tile, "Threshold SQL app icon"))

    # Wordmark: symbol height = 1.5 x cap height; "Threshold" semibold, "SQL" regular.
    size = 64.0
    cap = cap_height(size)
    sym = cap * 1.5
    sym_scale = sym / 48
    pad = 8.0
    baseline = pad + sym - (sym - cap) / 2
    sym_y = pad
    text_x = pad + sym + size * 0.32
    word, w1 = text_path("Threshold", 620, size, text_x, baseline, tracking=-0.008)
    gap = size * 0.24
    desc, w2 = text_path("SQL", 430, size, text_x + w1 + gap, baseline, tracking=0.03)
    width = text_x + w1 + gap + w2 + pad
    height = sym + 2 * pad
    mark = f'<g transform="translate({pad:g} {sym_y:g}) scale({sym_scale:.6f})">{symbol_rects()}</g>'

    mono = f'<g fill="currentColor">{mark}<path d="{word}"/><path d="{desc}" opacity="0.6"/></g>'
    (OUT / "wordmark.svg").write_text(svg(width, height, mono, "Threshold SQL"))
    for theme, (accent, text) in {
        "dark": (NUR["laguna"], NUR["orbace"]),
        "light": (NUR["laguna_scura"], NUR["basalto"]),
    }.items():
        body = (f'<g fill="{accent}">{mark}</g><path fill="{text}" d="{word}"/>'
                f'<path fill="{text}" opacity="0.6" d="{desc}"/>')
        (OUT / f"wordmark-{theme}.svg").write_text(svg(width, height, body, "Threshold SQL"))
    print(f"wrote {OUT.relative_to(ROOT)}/ and public/favicon.svg (wordmark {width:.0f}x{height:.0f})")


if __name__ == "__main__":
    main()
