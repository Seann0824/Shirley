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
const tokensFile = join(srcDir, "styles", "tokens.css");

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

const problems = [];
const counts = new Map();
const bump = (key) => counts.set(key, (counts.get(key) ?? 0) + 1);

// R4 — the reset must stay.
if (!/--radius-\*:\s*initial\s*;/.test(tokensCss)) {
  problems.push(
    "src/styles/tokens.css: missing `--radius-*: initial;` — Tailwind's default radius steps are live again (see docs/design-tokens.md)",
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
      if (rel.endsWith("styles/tokens.css")) continue; // the scale lives here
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
    const raw_ = rest === "" ? undefined : rest.slice(1).replace(cornerPrefix, "");
    bump(`class:${raw_ ?? "(bare)"}`);
    const line = text.slice(0, m.index).split("\n").length;
    if (raw_ === undefined) {
      problems.push(`${rel}:${line}: bare \`rounded\` — pick an alias: ${[...aliases].join(" / ")} (R1)`);
      continue;
    }
    if (/^\[/.test(raw_)) {
      problems.push(`${rel}:${line}: arbitrary \`rounded-${raw_}\` — pick an alias: ${[...aliases].join(" / ")} (R1)`);
      continue;
    }
    if (SHAPES.has(raw_)) continue;
    if (raw_.startsWith("scale-")) {
      problems.push(`${rel}:${line}: \`rounded-${raw_}\` reaches past the alias layer — name a semantic alias instead (R3)`);
      continue;
    }
    if (!aliases.has(raw_)) {
      problems.push(
        `${rel}:${line}: unknown radius \`rounded-${raw_}\` — allowed: ${[...aliases].join(" / ")} (or full / none) (R2)`,
      );
    }
  }

  // Class-name side of padding (R6/R7).
  for (const m of text.matchAll(PADDING_CLASS_RE)) {
    const val = m.groups.val;
    bump(`padding:${m.groups.axis || "all"}:${val}`);
    const line = text.slice(0, m.index).split("\n").length;
    if (val.startsWith("[")) {
      problems.push(`${rel}:${line}: arbitrary padding \`p${m.groups.axis}-${val}\` — name a token in tokens.css (R7)`);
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
}

const summarize = (prefix) =>
  [...counts.entries()]
    .filter(([k]) => k.startsWith(prefix))
    .sort((a, b) => b[1] - a[1])
    .map(([k, v]) => `${k.slice(prefix.length)} ${v}`)
    .join(" · ");

console.log(`radius scale:  ${[...scales].join(" ")}`);
console.log(`radius alias:  ${[...aliases].join(" ")}`);
console.log(`usages:        ${summarize("class:")}`);
console.log(`css literal:   ${summarize("css:") || "(none)"}`);
console.log(`padding scale: ${[...PADDING_SCALE].join(" ")}`);
console.log(`padding alias: ${[...paddingAliases].join(" ")}`);
console.log(`padding usage: ${summarize("padding:")}`);
console.log(`css padding:   ${summarize("css-padding:") || "(none)"}`);

if (problems.length > 0) {
  console.error(`\n✗ ${problems.length} design-token drift problem(s):`);
  for (const p of problems) console.error(`  ${p}`);
  process.exit(1);
}
console.log("\n✓ design tokens clean (radius + padding)");
