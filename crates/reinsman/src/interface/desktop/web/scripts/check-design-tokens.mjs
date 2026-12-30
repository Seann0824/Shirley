// Design-token drift gate — see docs/design-tokens.md.
//
// Radius is the first family to be closed; the same shape of check is meant to be
// added family by family (color / type / motion / shadow) rather than written all
// at once. The rules enforced here:
//
//   R1  a component never writes a radius value — no arbitrary `rounded-[7px]`,
//       no Tailwind default step (`rounded-lg`), no bare `rounded`
//   R2  a component only names a semantic alias (`rounded-control`, …) or a shape
//       (`rounded-full` / `rounded-none`)
//   R3  the numeric scale (`--radius-scale-N`) is used only inside tokens.css —
//       components do not reach past the alias layer
//   R4  tokens.css keeps `--radius-*: initial` so Tailwind's own eight steps can
//       never come back as a second vocabulary
//   R5  plain CSS (`border-radius:`) goes through a token, never a literal
//
// Padding (second family closed, same two-layer shape, one difference worth knowing):
// Tailwind's `--spacing` is the single base for padding *and* gap / margin / width /
// height / size / inset, so it cannot be reset the way `--radius-*: initial` was —
// the numeric steps are the scale and stay. The alias layer lives in the `--padding-*`
// namespace, which drives p/px/py/pt/pr/pb/pl/ps/pe and nothing else.
//
//   R6  a padding class is either a step on the 4px scale (0/.5/1/1.5/2/3/4/5/6/8/10/12/16)
//       or a `--padding-*` alias — 10px (2.5) and 14px (3.5) are folded away and never
//       come back
//   R7  no arbitrary padding value (`p-[13px]`) — name a token in tokens.css instead
//   R8  plain CSS padding is `0`, `var(--padding-*)`, or `calc(var(--spacing) * N)` with
//       N on the scale; the one exception is the em-based inline-code inset, which is
//       proportional to the font size and not a scale step
//
// Run: npm run lint:tokens   (no dependencies; scans src/ with the same path alias
// rules as vite — everything is a plain recursive walk, no bundler needed)

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const srcDir = join(root, "src");
const tokensFile = join(srcDir, "styles", "theme.css");

/** The padding scale: Tailwind's own numeric steps, the ones we keep. */
const PADDING_SCALE = new Set(["0", "0.5", "1", "1.5", "2", "3", "4", "5", "6", "8", "10", "12", "16"]);
/** Off-scale steps that used to exist; named so the message can say where they went. */
const PADDING_FOLDED = {
  "2.5": "2 (8px) or 3 (12px)",
  "3.5": "3 (12px) or 4 (16px)",
  "7": "6 (24px) or 8 (32px)",
};
/** Proportional (em) values that are not scale steps: the inline-code inset only. */
const PADDING_CSS_LITERALS = new Set(["0.1em 0.35em"]);

/** Shape utilities: not scale steps, not aliases — a pill and a reset. */
const SHAPES = new Set(["full", "none"]);
/** Corner variants (`rounded-tl-*`) exist in Tailwind; keep the list explicit. */
const CORNERS = "t|b|l|r|tl|tr|bl|br|s|e|ss|se|es|ee";
const CLASS_RE = /(?<![\w-])rounded(?<rest>-[^\s"'`${}()<>,;:]*)?/g;
/** `p-x`, `px-x`, `py-x`, `pt-x`, … with an alias, a scale step or an arbitrary value. */
const PADDING_CLASS_RE = /(?<![\w-])p(?<axis>[xytrblse]?)-(?<val>\[[^\]]*\]|[A-Za-z0-9._-]+)/g;
/** `rounded-tl-2xl` -> `2xl`; `rounded-control` -> `control`; `rounded` -> "". */
const cornerPrefix = new RegExp(String.raw`^(?:${CORNERS})-`);

function walk(dir) {
  const out = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...walk(full));
    else out.push(full);
  }
  return out;
}

/** Strip comments so prose about "a rounded pill" is never read as a class name. */
function stripComments(text) {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "))
    .replace(/(^|[^:])\/\/[^\n]*/g, (m, p1) => p1 + " ".repeat(m.length - p1.length));
}

const tokensCss = readFileSync(tokensFile, "utf8");
const aliases = new Set(
  [...tokensCss.matchAll(/--radius-(?<name>[a-z0-9-]+)\s*:/g)]
    .map((m) => m.groups.name)
    .filter((name) => !name.startsWith("scale-")),
);
const scales = new Set(
  [...tokensCss.matchAll(/--radius-(?<name>scale-\d+)\s*:/g)].map((m) => m.groups.name),
);

const paddingAliases = new Set(
  [...tokensCss.matchAll(/--padding-(?<name>[a-z0-9-]+)\s*:/g)].map((m) => m.groups.name),
);
const textAliases = new Set(
  [...tokensCss.matchAll(/--text-(?<name>[a-z0-9-]+)\s*:/g)].map((m) => m.groups.name),
);
const shadowAliases = new Set(
  [...tokensCss.matchAll(/--shadow-(?<name>[a-z0-9-]+)\s*:/g)].map((m) => m.groups.name),
);
const animateAliases = new Set(
  [...tokensCss.matchAll(/--animate-(?<name>[a-z0-9-]+)\s*:/g)].map((m) => m.groups.name),
);
const durationAliases = new Set(
  [...tokensCss.matchAll(/--duration-(?<name>[a-z0-9-]+)\s*:/g)].map((m) => m.groups.name),
);


// ---------------------------------------------------------------------------
// Families added after radius + padding (see docs/design-tokens.md). Tailwind's
// own default scales for type / shadow / animation are still live (we cannot
// reset them the way `--radius-*: initial` does: `@source` scans streamdown's
// dist, whose markdown styles use `text-sm` / `shadow-lg` / `animate-spin`), so
// the closure is enforced here instead of in the theme:
//
//   R9   a component names one of our `--text-*` sizes (`text-body-sm`, …); it
//        never falls back to Tailwind's default type steps (text-xs/sm/base/lg/…)
//   R10  a shadow is one of `--shadow-*` (card/nav/overlay/detail/snapshot/sheet)
//        or `shadow-none`
//   R11  motion names a role — `duration-<role>` (registered as @utility in
//        theme.css) and one of `--animate-*`; a raw `duration-150` or a default
//        `animate-spin` / `animate-pulse` is drift
//   R12  no colour literals in component code: no `#hex`, no `rgb(`/`hsl(`/
//        `color-mix(`, no Tailwind palette class (`bg-white`, `text-red-600`)
//   R13  no raw native control outside `src/ui/` — button / input / textarea /
//        dialog / details / window.confirm must go through the design system
// ---------------------------------------------------------------------------

/** Tailwind's default type steps that must not come back (we have `--text-*`). */
const DEFAULT_TYPE_STEPS = new Set(["xs", "sm", "base", "lg", "xl", "2xl", "3xl", "4xl", "5xl", "6xl", "7xl", "8xl", "9xl"]);
/** Tailwind's default shadow steps that must not come back (we have `--shadow-*`). */
const DEFAULT_SHADOWS = new Set(["xs", "sm", "md", "lg", "xl", "2xl", "inner"]);
/** Tailwind's built-in animations that must not come back (we have `--animate-*`). */
const DEFAULT_ANIMATIONS = new Set(["spin", "pulse", "bounce", "ping"]);
/** Tailwind's palette names: a colour always resolves through a `--color-*` token. */
const PALETTE_HUES =
  "white|black|slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose";
/** Utilities that take a colour from the palette (and only these). */
const PALETTE_UTILS =
  "bg|text|border|ring|fill|stroke|from|via|to|divide|outline|decoration|caret|accent|placeholder|shadow";

const TEXT_CLASS_RE = /(?<![\w-])text-(?<val>\[[^\]]*\]|[A-Za-z0-9-]+)/g;
const SHADOW_CLASS_RE = /(?<![\w-])shadow-(?<val>\[[^\]]*\]|[A-Za-z0-9-]+)/g;
const DURATION_CLASS_RE = /(?<![\w-])duration-(?<val>\[[^\]]*\]|[A-Za-z0-9.]+)/g;
const ANIMATE_CLASS_RE = /(?<![\w-])animate-(?<val>[A-Za-z0-9-]+)/g;
const PALETTE_CLASS_RE = new RegExp(
  String.raw`(?<![\w-])(?:${PALETTE_UTILS})-(?:${PALETTE_HUES})(?:-\d{2,3})?(?:\/\d+)?(?![\w-])`,
  "g",
);
const COLOR_LITERAL_RE = /(?<![\w-])(?:#[0-9a-fA-F]{3,8}\b|(?:rgba?|hsla?|color-mix)\()/g;
/** Default motion utilities are checked on component code only: `src/ui/` is the library
 *  that wraps Radix (its own classes are ours) and never uses a default step either. */
const RAW_CONTROL_RE = /(?<![\w-])<(?:button|input|textarea|dialog|details)\b|\bwindow\.confirm\s*\(/g;

const problems = [];
const counts = new Map();
const bump = (key) => counts.set(key, (counts.get(key) ?? 0) + 1);

// R4 — the reset must stay.
if (!/--radius-\*:\s*initial\s*;/.test(tokensCss)) {
  problems.push(
    "src/styles/theme.css: missing `--radius-*: initial;` — Tailwind's default radius steps are live again (see docs/design-tokens.md)",
  );
}

const files = walk(srcDir).filter((f) => /\.(ts|tsx|css)$/.test(f) && !f.endsWith(".d.ts"));

for (const file of files) {
  const isCss = file.endsWith(".css");
  const rel = relative(root, file);
  const raw = readFileSync(file, "utf8");
  const text = stripComments(raw);

  if (isCss) {
    // R5 — literals are only allowed inside tokens.css, and only as scale values.
    const declRe = /(?<![-\w])border(?:-[a-z]+)*-radius\s*:\s*(?<value>[^;]+);/g;
    for (const m of text.matchAll(declRe)) {
      const value = m.groups.value.trim();
      bump(`css:${value}`);
      if (rel.endsWith("styles/theme.css")) continue; // the scale lives here
      if (/^var\(--radius-[a-z0-9-]+\)$/.test(value) || value === "0" || value === "inherit") continue;
      // `full` is a shape, not a scale step — Tailwind's own rounded-full is
      // calc(infinity * 1px); accept the two spellings in hand-written CSS.
      if (value === "9999px" || value === "calc(infinity * 1px)") continue;
      const line = text.slice(0, m.index).split("\n").length;
      problems.push(`${rel}:${line}: literal border-radius \`${value}\` — use var(--radius-<alias>) (R5)`);
    }

    // R8 — the padding side of plain CSS.
    const padDeclRe = /(?<![-\w])padding(?:-(?:top|right|bottom|left|inline|block)(?:-(?:start|end))?)?\s*:\s*(?<value>[^;]+);/g;
    for (const m of text.matchAll(padDeclRe)) {
      const value = m.groups.value.trim().replace(/\s+/g, " ");
      bump(`css-padding:${value}`);
      if (value === "0" || value === "inherit") continue;
      if (PADDING_CSS_LITERALS.has(value)) continue;
      if (/^var\(--padding-[a-z0-9-]+\)$/.test(value)) {
        if (!paddingAliases.has(value.slice("var(--padding-".length, -1))) {
          const line = text.slice(0, m.index).split("\n").length;
          problems.push(`${rel}:${line}: unknown padding token \`${value}\` (R8)`);
        }
        continue;
      }
      const parts = value.split(/\s+(?![^(]*\))/);
      const ok =
        parts.length > 0 &&
        parts.every((part) => {
          if (part === "0") return true;
          const calc = /^calc\(var\(--spacing\) \* (?<n>[0-9.]+)\)$/.exec(part);
          return calc !== null && PADDING_SCALE.has(calc.groups.n);
        });
      if (ok) continue;
      const line = text.slice(0, m.index).split("\n").length;
      problems.push(
        `${rel}:${line}: literal padding \`${value}\` — use var(--padding-<alias>) or calc(var(--spacing) * N) on the scale (R8)`,
      );
    }
    continue;
  }

  // Class-name side (R1/R2/R3).
  for (const m of text.matchAll(CLASS_RE)) {
    const rest = m.groups.rest ?? "";
    const rawCls = rest === "" ? undefined : rest.slice(1).replace(cornerPrefix, "");
    bump(`class:${rawCls ?? "(bare)"}`);
    const line = text.slice(0, m.index).split("\n").length;
    if (rawCls === undefined) {
      problems.push(`${rel}:${line}: bare \`rounded\` — pick an alias: ${[...aliases].join(" / ")} (R1)`);
      continue;
    }
    if (rawCls.startsWith("[")) {
      problems.push(`${rel}:${line}: arbitrary \`rounded-${rawCls}\` — pick an alias: ${[...aliases].join(" / ")} (R1)`);
      continue;
    }
    if (SHAPES.has(rawCls)) continue;
    if (rawCls.startsWith("scale-")) {
      problems.push(`${rel}:${line}: \`rounded-${rawCls}\` reaches past the alias layer — name a semantic alias instead (R3)`);
      continue;
    }
    if (!aliases.has(rawCls)) {
      problems.push(
        `${rel}:${line}: unknown radius \`rounded-${rawCls}\` — allowed: ${[...aliases].join(" / ")} (or full / none) (R2)`,
      );
    }
  }

  // Class-name side of padding (R6/R7).
  for (const m of text.matchAll(PADDING_CLASS_RE)) {
    const val = m.groups.val;
    bump(`padding:${m.groups.axis || "all"}:${val}`);
    const line = text.slice(0, m.index).split("\n").length;
    if (val.startsWith("[")) {
      problems.push(`${rel}:${line}: arbitrary padding \`p${m.groups.axis}-${val}\` — name a token in theme.css (R7)`);
      continue;
    }
    if (PADDING_SCALE.has(val) || paddingAliases.has(val)) continue;
    const folded = PADDING_FOLDED[val];
    problems.push(
      folded
        ? `${rel}:${line}: off-scale padding \`p${m.groups.axis}-${val}\` (${Number(val) * 4}px) is folded — use ${folded} or an alias (R6)`
        : `${rel}:${line}: unknown padding \`p${m.groups.axis}-${val}\` — scale: ${[...PADDING_SCALE].join(" ")} · alias: ${[...paddingAliases].join(" / ")} (R6)`,
    );
  }


  // ---- R9..R13: type / shadow / motion / colour literals / raw controls ----

  // R9 — type sizes come from the `--text-*` alias layer.
  for (const m of text.matchAll(TEXT_CLASS_RE)) {
    const val = m.groups.val;
    bump(`text:${val}`);
    if (!DEFAULT_TYPE_STEPS.has(val)) continue; // a colour / alias / arbitrary value
    const line = text.slice(0, m.index).split("\n").length;
    problems.push(
      `${rel}:${line}: Tailwind default type step \`text-${val}\` — name a --text-* alias: ${[...textAliases].join(" / ")} (R9)`,
    );
  }

  // R10 — shadows come from `--shadow-*` (or `shadow-none`).
  for (const m of text.matchAll(SHADOW_CLASS_RE)) {
    const val = m.groups.val;
    bump(`shadow:${val}`);
    if (!DEFAULT_SHADOWS.has(val)) continue;
    const line = text.slice(0, m.index).split("\n").length;
    problems.push(
      `${rel}:${line}: Tailwind default shadow \`shadow-${val}\` — name a --shadow-* alias: ${[...shadowAliases].join(" / ")} (or shadow-none) (R10)`,
    );
  }

  // R11 — motion names a role, never a millisecond value or a default animation.
  for (const m of text.matchAll(DURATION_CLASS_RE)) {
    const val = m.groups.val;
    bump(`duration:${val}`);
    if (durationAliases.has(val)) continue;
    const line = text.slice(0, m.index).split("\n").length;
    problems.push(
      `${rel}:${line}: raw \`duration-${val}\` — name a role: ${[...durationAliases].join(" / ")} (R11)`,
    );
  }
  for (const m of text.matchAll(ANIMATE_CLASS_RE)) {
    const val = m.groups.val;
    bump(`animate:${val}`);
    if (!DEFAULT_ANIMATIONS.has(val)) continue; // one of our `--animate-*` tokens
    const line = text.slice(0, m.index).split("\n").length;
    problems.push(
      `${rel}:${line}: Tailwind default \`animate-${val}\` — name an --animate-* token: ${[...animateAliases].join(" / ")} (R11)`,
    );
  }

  // R12 — no colour literals, no Tailwind palette classes.
  for (const m of text.matchAll(PALETTE_CLASS_RE)) {
    bump(`palette:${m[0]}`);
    const line = text.slice(0, m.index).split("\n").length;
    problems.push(`${rel}:${line}: Tailwind palette class \`${m[0]}\` — use a --color-* token (R12)`);
  }
  for (const m of text.matchAll(COLOR_LITERAL_RE)) {
    bump(`color-literal:${m[0].startsWith("#") ? "hex" : "fn"}`);
    const line = text.slice(0, m.index).split("\n").length;
    problems.push(`${rel}:${line}: colour literal \`${m[0]}\` — colours live in theme.css only (R12)`);
  }

  // R13 — native controls only inside the design-system library (`src/ui/`).
  if (!rel.startsWith("src/ui/")) {
    for (const m of text.matchAll(RAW_CONTROL_RE)) {
      bump(`raw-control:${m[0]}`);
      const line = text.slice(0, m.index).split("\n").length;
      problems.push(
        `${rel}:${line}: raw \`${m[0].trim()}\` outside the design system — use the ui/ primitive (R13)`,
      );
    }
  }
}

/** CLI stdout writer: keeps `no-console` for the browser-side sources, not this node script. */
const out = (line) => process.stdout.write(`${line}\n`);

const summarize = (prefix) =>
  [...counts.entries()]
    .filter(([k]) => k.startsWith(prefix))
    .toSorted((a, b) => b[1] - a[1])
    .map(([k, v]) => `${k.slice(prefix.length)} ${v}`)
    .join(" · ");

out(`radius scale:  ${[...scales].join(" ")}`);
out(`radius alias:  ${[...aliases].join(" ")}`);
out(`usages:        ${summarize("class:")}`);
out(`css literal:   ${summarize("css:") || "(none)"}`);
out(`padding scale: ${[...PADDING_SCALE].join(" ")}`);
out(`padding alias: ${[...paddingAliases].join(" ")}`);
out(`padding usage: ${summarize("padding:")}`);
out(`css padding:   ${summarize("css-padding:") || "(none)"}`);
out(`type alias:    ${[...textAliases].join(" ")}`);
out(`shadow alias:  ${[...shadowAliases].join(" ")}`);
out(`duration role: ${[...durationAliases].join(" ")}`);
out(`animate tok:   ${[...animateAliases].join(" ")}`);
out(`type usage:    ${summarize("text:")}`);
out(`shadow usage:  ${summarize("shadow:")}`);
out(`motion usage:  ${summarize("duration:")} · ${summarize("animate:")}`);
out(`raw controls:  ${summarize("raw-control:") || "(none)"}`);

if (problems.length > 0) {
  console.error(`\n✗ ${problems.length} design-token drift problem(s):`);
  for (const p of problems) console.error(`  ${p}`);
  process.exit(1);
}
out("\n✓ design tokens clean (radius · padding · type · shadow · motion · colour · raw controls)");
