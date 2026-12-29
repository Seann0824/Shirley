# Reinsman desktop artwork

Revised on 2026-12-29: the illustrated Code Geass artwork is retired. The welcome character, the
chat avatar and the portrait-based app icon / logo were removed together with the rename to
Reinsman; the brand is a typographic identity now (serif "R" monogram on the ink tile), and the
empty chat opens with the wordmark reveal (`BrandReveal`) instead of an illustration.

## Source and exports

| Source | Export | Use |
| --- | --- | --- |
| `reinsman-app-icon.png` (generated) | `../web/public/icons/{favicon-32,apple-touch-icon,icon-192,icon-512,icon-maskable-512}.png` | Browser tab, iOS home screen, PWA manifest |
| `reinsman-app-icon.png` (generated) | Root `icons/` | Native desktop icons (masked, see below) |

The interface renders **no image brand mark at all** — no chat avatar, no sidebar mark. The brand
appears in two places only: the empty-chat wordmark animation
(`web/src/components/ai/BrandReveal.tsx`: real text + one inline SVG rein line, no bitmap), and
the app / favicon artwork listed above. The former 256 px `/brand/reinsman-logo.png` web export
and the `/brand/` directory were deleted along with the last avatar slot.

The source icon is **generated, not hand-drawn** — `python3 scripts/generate-brand-icon.py`
renders the 1254 × 1254 ink tile (`#171715`) with the Songti SC Bold "R" in the accent colour
(`#dbe66a`), optically centred on its measured ink box. The glyph covers 46 % of the canvas, well
inside a maskable icon's 80 % safe zone. Regenerating it is deterministic: Pillow + the macOS
system Songti font, no image service.

**Native icons are masked, web artwork is not.** `scripts/render-desktop-icon.swift` renders the
native set by clipping the artwork to Apple's continuous-corner rounded square on the macOS icon
grid — an 824/1024 body inset 100 pt on every side, corner radius 185.4 pt, corner smoothing 0.6.
The Dock and Finder therefore show rounded corners and the same optical size as system icons;
without this the artwork fills the whole square and reads larger and squarer than its neighbours.
The 1.10 zoom crop that the portrait source needed is still applied (the tile is full-bleed, so
the zoom only trims the outer background). Web and PWA icons keep the full-bleed square: the page
supplies its own rounding, and the Windows ICO stays full-bleed because Windows does not mask app
icons.

Native icons include 32px, 128px, 256px and 1024px PNGs plus macOS ICNS and a Windows ICO.

On macOS the Dock icon comes from `icons/icon.icns`: Tauri embeds it into the binary for dev
builds and applies it at launch, so **rebuild (`cargo desktop`) after re-exporting**. Tauri 2.7
only emits `rerun-if-changed` for `tauri.conf.json` and `capabilities`, never for `bundle.icon`,
so `build.rs` adds `cargo:rerun-if-changed=icons` itself — without it a re-exported icon would
never reach the Dock.

Re-export on macOS from the repository root:

```sh
python3 scripts/generate-brand-icon.py        # source tile -> assets/reinsman-app-icon.png
node scripts/generate-desktop-brand.mjs       # logo + PWA icons + native icon set
```

It uses Swift, sips and iconutil, with no image-service calls. The existing `bundle.active: false`
setting still applies; exporting does not create an installable app bundle.

## Manual acceptance — pending user verification

1. Run `cargo desktop` (build.rs runs `npm run build` for you, then recompiles and embeds the
   bundle). Expect the new "R" tile in the Dock, the nav rail and the browser tab — no illustrated
   character anywhere.
2. Open the app with an empty session. Expect the wordmark reveal: `Reinsman` arrives letter by
   letter, a thin rein line draws underneath and ends on an accent dot, then the hint text fades
   in. Switching into another empty session should replay it; sending a message should not.
3. Send a message. Expect the monogram tile beside the assistant reply, with a small pulsing
   status dot while streaming and none afterwards.
4. Enable "Reduce motion" in macOS accessibility settings and reopen an empty session. Expect the
   wordmark, rein line and hint to be visible immediately, with no letter-by-letter animation.
5. Dark theme: the monogram tile inverts (light tile, dark "R") and the wordmark uses the dark
   ink colour.
