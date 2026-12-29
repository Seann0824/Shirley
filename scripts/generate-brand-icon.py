#!/usr/bin/env python3
"""Render the Reinsman app-icon source: the serif monogram on an ink tile.

Replaces the illustrated (Code Geass) source artwork, which was retired together with the
welcome character and the avatar. The output is the single source the export script
(`scripts/generate-desktop-brand.mjs`) slices into the web logo, the native icon set and the
PWA icons.

Requires Pillow and the macOS system Songti font. Run from the repository root:

    python3 scripts/generate-brand-icon.py
"""
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parent.parent
OUTPUT = ROOT / "crates/reinsman/src/interface/desktop/assets/reinsman-app-icon.png"

CANVAS = 1254
INK = (0x17, 0x17, 0x15, 0xFF)        # --color-ink (light theme)
ACCENT = (0xDB, 0xE6, 0x6A, 0xFF)     # --color-accent
FONT = ("/System/Library/Fonts/Supplemental/Songti.ttc", 1)  # Songti SC Bold
# The glyph box (cap height + overshoot) must stay well inside a maskable icon's 80% safe
# zone, so it is kept at half the canvas height and optically centred.
GLYPH_HEIGHT = 0.50 * CANVAS


def glyph_mask(font: ImageFont.FreeTypeFont, origin: tuple[float, float]) -> Image.Image:
    """Render the glyph alone (white on black) so its ink box can be measured."""
    mask = Image.new("L", (CANVAS, CANVAS), 0)
    ImageDraw.Draw(mask).text(origin, "R", font=font, fill=255)
    # Ignore the faintest antialias fringe when measuring.
    return mask.point(lambda value: 255 if value > 8 else 0)


def main() -> None:
    # Scale the face so the glyph lands on the target height, then centre the *rendered* pixels:
    # measure the ink box of a probe render and shift the draw origin by the measured error.
    # (The font metric box left the glyph a couple of percent high and right of centre.)
    probe = ImageFont.truetype(FONT[0], 400, index=FONT[1])
    _, top, _, bottom = probe.getbbox("R")
    size = round(400 * GLYPH_HEIGHT / (bottom - top))
    font = ImageFont.truetype(FONT[0], size, index=FONT[1])

    left, top, right, bottom = glyph_mask(font, (0.0, 0.0)).getbbox() or (0, 0, 0, 0)
    origin = ((CANVAS - (right - left)) / 2 - left, (CANVAS - (bottom - top)) / 2 - top)
    left, top, right, bottom = glyph_mask(font, origin).getbbox() or (0, 0, 0, 0)

    image = Image.new("RGBA", (CANVAS, CANVAS), INK)
    ImageDraw.Draw(image).text(origin, "R", font=font, fill=ACCENT)

    OUTPUT.parent.mkdir(parents=True, exist_ok=True)
    image.save(OUTPUT)
    print(
        f"wrote {OUTPUT.relative_to(ROOT)} ({CANVAS}x{CANVAS}, glyph {right - left}x{bottom - top}px, "
        f"centre {(left + right) / 2:.0f},{(top + bottom) / 2:.0f})"
    )


if __name__ == "__main__":
    main()
