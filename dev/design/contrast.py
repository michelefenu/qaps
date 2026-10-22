#!/usr/bin/env python3
"""WCAG contrast check for the design tokens (B08, D014).

Reads the light and dark blocks from src/styles/_tokens.scss and checks every
foreground/background pair the UI uses. Exits 1 if any pair fails.
  python3 dev/design/contrast.py
"""
import re
import sys
from pathlib import Path

TOKENS = Path(__file__).resolve().parents[2] / "src/styles/_tokens.scss"

# (foreground, background, minimum ratio). 4.5 = text, 3.0 = non-text (focus ring).
PAIRS = [
    ("text", "surface-0", 4.5), ("text", "surface-1", 4.5), ("text", "surface-2", 4.5), ("text", "surface-3", 4.5),
    ("text-muted", "surface-1", 4.5), ("text-muted", "surface-2", 4.5),
    ("accent-text", "accent", 4.5), ("accent-fg", "surface-1", 4.5), ("accent-fg", "surface-2", 4.5),
    ("text", "accent-soft", 4.5), ("focus", "surface-1", 3.0), ("focus", "surface-2", 3.0),
    ("danger", "surface-1", 4.5), ("cell-null", "surface-1", 4.5), ("text", "selection", 4.5),
    ("syntax-keyword", "surface-1", 4.5), ("syntax-string", "surface-1", 4.5),
    ("syntax-number", "surface-1", 4.5), ("syntax-comment", "surface-1", 4.5),
    ("syntax-operator", "surface-1", 4.5), ("syntax-function", "surface-1", 4.5),
    ("syntax-type", "surface-1", 4.5), ("syntax-constant", "surface-1", 4.5),
    ("accent-fg", "surface-0", 4.5), ("danger", "surface-0", 4.5),
    # B18: banners and result/toolbar bars (surface-2), status bar and sidebar chrome (surface-0).
    # accent-soft backs the matched bracket and the selected completion: both use `text`.
    ("danger", "surface-2", 4.5), ("text-muted", "surface-0", 4.5), ("focus", "surface-0", 3.0),
    ("text", "surface-2", 4.5), 
] + [(f"env-{e}", bg, 4.5) for e in ("local", "dev", "staging", "prod") for bg in ("surface-0", "surface-1", "surface-2")] \
  + [("env-text", f"env-{e}", 4.5) for e in ("local", "dev", "staging", "prod")]


def block(source: str, name: str) -> dict[str, str]:
    body = re.search(r"@mixin %s \{(.*?)\n\}" % name, source, re.S).group(1)
    return dict(re.findall(r"--([a-z0-9-]+):\s*(#[0-9a-fA-F]{6})", body))


def luminance(hex_colour: str) -> float:
    def channel(v: int) -> float:
        c = v / 255
        return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4
    r, g, b = (int(hex_colour[i:i + 2], 16) for i in (1, 3, 5))
    return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b)


def ratio(a: str, b: str) -> float:
    hi, lo = sorted((luminance(a), luminance(b)), reverse=True)
    return (hi + 0.05) / (lo + 0.05)


def main() -> int:
    source = TOKENS.read_text()
    failed = 0
    for theme in ("light", "dark"):
        colours = block(source, theme)
        print(f"== {theme}")
        for fg, bg, need in PAIRS:
            r = ratio(colours[fg], colours[bg])
            ok = r >= need
            failed += not ok
            print(f"  {fg:>15} on {bg:<12} {r:5.2f}  {'ok' if ok else f'FAIL (needs {need})'}")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
