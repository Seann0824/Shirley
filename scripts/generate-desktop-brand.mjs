// Re-export generated artwork without regenerating or changing the source illustrations.
// Uses macOS image tools and Swift; no additional npm dependencies are required.
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

if (process.platform !== "darwin") {
  throw new Error("Export on macOS (sips + iconutil + Swift), then commit the generated assets.");
}

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const source = join(root, "crates/reinsman/src/interface/desktop/assets");
const icons = join(root, "crates/reinsman/icons");
const temporary = mkdtempSync(join(tmpdir(), "reinsman-brand-"));
mkdirSync(icons, { recursive: true });

function resize(input, output, size) {
  execFileSync("sips", ["-Z", String(size), input, "--out", output], { stdio: "ignore" });
}

try {
  // The single artwork is the typographic monogram source rendered by `generate-brand-icon.py`
  // (the illustrated character / avatar exports were retired with the Code Geass artwork, and
  // the web logo export went with them: the interface renders no image brand mark at all).
  const appIcon = join(temporary, "reinsman-app-icon-rgba.png");
  execFileSync("swift", [join(root, "scripts/encode-desktop-icon.swift"), join(source, "reinsman-app-icon.png"), appIcon]);

  // PWA / favicon set referenced by manifest.webmanifest, index.html and the service-worker
  // precache list. Full-bleed like the Windows icon: the page supplies its own rounding, and the
  // monogram sits well inside a maskable icon's safe zone.
  const webIcons = join(root, "crates/reinsman/src/interface/desktop/web/public/icons");
  mkdirSync(webIcons, { recursive: true });
  for (const [filename, size] of [
    ["favicon-32.png", 32],
    ["apple-touch-icon.png", 180],
    ["icon-192.png", 192],
    ["icon-512.png", 512],
    ["icon-maskable-512.png", 512],
  ]) {
    resize(appIcon, join(webIcons, filename), size);
  }

  // Native icons use the macOS grid: continuous-corner squircle on an 824/1024
  // body, so Dock and Finder match the size and shape of system icons. The
  // artwork is scaled up 10% inside that mask: the source keeps a wide margin
  // around the portrait, and at Dock size the pale background made the icon
  // read lighter and smaller than its neighbours even though the body was
  // already grid-correct.
  const artworkZoom = "1.10";
  const macIcon = join(temporary, "reinsman-app-icon-macos.png");
  execFileSync("swift", [
    join(root, "scripts/render-desktop-icon.swift"),
    join(source, "reinsman-app-icon.png"),
    macIcon,
    artworkZoom,
  ]);
  for (const [filename, size] of [["32x32.png", 32], ["128x128.png", 128], ["128x128@2x.png", 256], ["icon.png", 1024]]) {
    resize(macIcon, join(icons, filename), size);
  }

  const iconset = join(temporary, "Reinsman.iconset");
  mkdirSync(iconset);
  for (const size of [16, 32, 128, 256, 512]) {
    resize(macIcon, join(iconset, `icon_${size}x${size}.png`), size);
    resize(macIcon, join(iconset, `icon_${size}x${size}@2x.png`), size * 2);
  }
  execFileSync("iconutil", ["-c", "icns", iconset, "-o", join(icons, "icon.icns")]);

  // ICO directory with PNG payloads for modern Windows at every common UI size.
  // Windows does not mask app icons, so these stay full-bleed and square.
  const sizes = [16, 24, 32, 48, 64, 128, 256];
  const images = sizes.map((size) => {
    const file = join(temporary, `windows-${size}.png`);
    resize(appIcon, file, size);
    return readFileSync(file);
  });
  const directory = Buffer.alloc(6 + sizes.length * 16);
  directory.writeUInt16LE(1, 2);
  directory.writeUInt16LE(sizes.length, 4);
  let offset = directory.length;
  sizes.forEach((size, index) => {
    const entry = 6 + index * 16;
    directory[entry] = size === 256 ? 0 : size;
    directory[entry + 1] = size === 256 ? 0 : size;
    directory.writeUInt16LE(1, entry + 4);
    directory.writeUInt16LE(32, entry + 6);
    directory.writeUInt32LE(images[index].length, entry + 8);
    directory.writeUInt32LE(offset, entry + 12);
    offset += images[index].length;
  });
  writeFileSync(join(icons, "icon.ico"), Buffer.concat([directory, ...images]));
  console.log("Exported the Reinsman logo, PWA icons, PNG app icons, macOS ICNS and Windows ICO.");
} finally {
  rmSync(temporary, { recursive: true, force: true });
}
