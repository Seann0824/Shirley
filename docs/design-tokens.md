# Design tokens

The desktop frontend (`crates/reinsman/src/interface/desktop/web`) declares every design token
in **one file — `src/styles/theme.css`** (Tailwind v4 `@theme`). It is the single source of
truth for the whole system: role colors, line tints, radius, padding, typography (family /
size / tracking / leading), shadows, motion (duration / easing / keyframes), plus the pieces
generated *from* those tokens (the `duration-*` / `transition-interactive` utilities, the dark
variant binding, the base layer and the global reduced-motion switch). Both themes live in that
same file — light in `@theme` (the default), dark in the `:root[data-theme="dark"]` override
block below it — so a color family change is never two files. `src/styles/index.css`
holds only the component / markdown layer and must not spell a raw color or a one-off size.

This document is the contract for those tokens: what the scale is, which alias a component is
allowed to name, and how the rule is enforced so it cannot silently drift back.

**Scope of this document: two families are closed — radius and padding.** Radius was the first,
padding the second; both went end-to-end (inventory, scale, aliases, gate, migration). Color /
typography / shadow / motion, and the rest of spacing (gap, margin, width/height) follow the same
method, one family at a time (see "The next families" at the end) — nothing in those is decided
here. What the color family *does* already guarantee is narrower and mechanical: every color the
app paints is a `--color-*` token in `theme.css`. No component carries a hex, an `rgb()`, or a
Tailwind palette class (`bg-black/40`, `bg-white`, `text-white`); when a new surface appeared
(the flight map, modal scrims, the white iframe "paper", the scrollbar thumb) the value was
promoted into the theme rather than left at the call site.

---

## 1. The decision

Two layers, both present, with a one-way dependency:

```
scale (numbers — the only place a px value is written)
  └─ alias (semantics — the only thing a component may name)
        └─ component (`rounded-control`, `rounded-field`, …)
```

* **Layer 1 — scale.** Five steps: `4 / 8 / 12 / 16 / 24 px`. This is the entire vocabulary of
  corner sizes. Nothing else is a radius.
* **Layer 2 — alias.** A named intent pointing at a scale step. A component writes an alias,
  never a number, never a Tailwind default step.

Why not aliases alone (the previous state)? Because a size that exists but has no name gets
invented at the call site — that is exactly how `rounded-[1.5rem]` (24px) appeared in
`ui/field.ts` while the largest alias topped out at 16px. Why not a pure numeric scale with no
aliases? Because then every component re-decides "is a card 3 or 4?", and the answer drifts
per component. The two layers cost one screen of CSS and remove both failure modes.

This is also what the systems we compared do (Tailwind v4, Radix Themes, Polaris, Material 3):
all four ship a numeric ramp *and* component-intent aliases on top of it.

### The values

| Scale | Value | Alias | Intent | Count in `src/` |
| --- | --- | --- | --- | --- |
| `--radius-scale-1` | 4px | `micro` | inside a control: tags, chips, segmented-tab thumbs, thumbnail images, inline code | 7 |
| `--radius-scale-2` | 8px | `control` | every button (round ones included) / input row / list row / sidebar nav button / menu item | 85 |
| `--radius-scale-3` | 12px | `card` | cards, panels, inline status boxes, user bubble | 24 |
| `--radius-scale-3` | 12px | `field` | the chat composer shell (`FIELD_SHELL`) | 1 |
| `--radius-scale-3` | 12px | `overlay` | floating overlay surfaces (minimap) | 1 |
| `--radius-scale-4` | 16px | `sheet` | the biggest surfaces: dialogs, sheets | 3 |
| `--radius-scale-5` | 24px | — | **reserved, no alias** | 0 |

`scale-5` (24px) exists because the ramp should not stop at the largest value currently in use —
but it has deliberately no alias, so no component can reach it by accident. Adding an alias for
it later is a two-line change, not a scale change.

**The ceiling is 16px** (`sheet`, dialogs only). The composer shell used to be 24px
(`rounded-[1.5rem]`), then 16px, and is now `field`/12px — the same step as a card, because a
text field is not a dialog. Anything that feels like it wants more than 16px is a layout problem,
not a radius problem.

### Shapes are not a scale step

`rounded-full` (a circle / pill) and `rounded-none` (a reset) are Tailwind **static** utilities:
they carry no number and survive `--radius-*: initial`. They stay as-is:

* `rounded-full` — 9 uses, all *non-interactive* shapes: the switch track + its knob, the
  scrollbar thumb, badges, the skeleton shimmer bar, the sidebar
  drag handle, the error-card icon disc, the minimap dot. A pill is a *shape*, not a corner
  size; folding it into the ramp would be a category error.
* `rounded-none` — 3 uses, all resets (the transcript viewport, the disclosure trigger, the
  composer textarea that must inherit the shell's own radius).

**Buttons are not shapes.** Every `rounded-full` that sat on a clickable control (9 uses
across `ComposerAddMenu`, `ImageBlock`'s close button, `ChatAttachments`'
remove button and `FileChips`' remove button) is now `rounded-control` — **8px**, the same corner
as every other button. They were briefly given a 12px `pill` alias and pulled back: at 8px the
intent is not distinct, and a second alias for the `control` step would be exactly the drift
rule 5 exists to prevent. Only decoration keeps a circle.

One shape rule from the earlier pass: **the send/stop button is no longer a circle.** It sat inside a
16px shell as a full circle — the only circle in the composer, and the thing Sean flagged as
"round send button next to a very round input". It now inherits `rounded-control` from `Button`.
The setting button was already `rounded-control` (32px square, 8px corner) — nothing to change;
a same-size control now reads the same corner everywhere.

---

## 2. Why `--radius-*: initial` is mandatory

Tailwind v4 ships eight radius steps of its own (`xs 2 / sm 4 / md 6 / lg 8 / xl 12 / 2xl 16 /
3xl 24 / 4xl 32 px`, and bare `rounded` = 4px). They generate classes whether or not we declare
our own, so a semantic token alone never gave us one vocabulary — the audit found **three**
running side by side: our aliases (94 uses), Tailwind's steps (13), arbitrary values (6), plus
two bare `border-radius` literals in `index.css`.

`theme.css` therefore opens the radius block with:

```css
--radius-*: initial;
```

`initial` drops Tailwind's whole radius namespace in one line — verified against
`node_modules/tailwindcss/dist/lib.mjs`, and verified in the built output: after this change
`dist/assets/index-*.css` contains `.rounded-control` / `.rounded-field` / … and **no**
`.rounded-lg`, `.rounded-xl`, `.rounded-2xl`, `.rounded-md`, `.rounded-3xl`.

If this line is ever deleted, the old names come back and the second vocabulary is live again —
which is why the gate below treats its absence as an error, not a warning.

---

## 3. Rules a component must follow

1. A component names a semantic alias, or `rounded-full` / `rounded-none`, and nothing else.
   No arbitrary `rounded-[7px]`, no Tailwind default step, no bare `rounded`.
2. The numeric scale is used **only** inside `theme.css`. `rounded-scale-3` in a component is a
   violation even though it compiles: the alias layer is the whole point.
3. Hand-written CSS (`border-radius:`) goes through `var(--radius-<alias>)`. The only accepted
   literals are `0`, `inherit`, and the `full` shape (`9999px` / `calc(infinity * 1px)`) — the
   scrollbar thumb in `index.css` is the single such case.
4. **Concentric nesting**: when a control sits inside a larger surface, the inner radius is the
   outer radius minus the padding. In practice: a control inside the 16px composer shell is
   8px (`control`), a chip inside an 8px tab is 4px (`micro`). Do not put a bigger radius inside
   a smaller one.
5. **Same size, same corner.** Two controls of the same size do not get different radii. A 32px
   icon button is `rounded-control` whether it sends a message or opens settings.
6. Adding a step to the scale is a design decision, not a component decision — see below.

### When to add something

* **Need a new corner size?** First check whether an existing alias fits; if it does not, add a
  *scale* step and an alias in `theme.css`, and record why here. Do not reach for arbitrary
  values, and do not add a second alias for an existing step without a distinct intent.
* **Need a new intent on an existing step?** Add the alias (`--radius-x: var(--radius-scale-N)`),
  document it in the table above, and use it everywhere that intent appears.

---

## 4. What changed in this pass

`theme.css`:

| Before | After |
| --- | --- |
| `--radius-control: 0.5rem` | `--radius-control: var(--radius-scale-2)` (8px) |
| `--radius-card: 0.75rem` | `--radius-card: var(--radius-scale-3)` (12px) |
| `--radius-overlay: 0.75rem` | `--radius-overlay: var(--radius-scale-3)` (12px) |
| `--radius-sheet: 1rem` | `--radius-sheet: var(--radius-scale-4)` (16px) |
| `--radius-hero: 1rem` (dead, 0 uses) | deleted |
| `--radius-profile: 1rem` (dead, 0 uses) | deleted |
| — | `--radius-*: initial`, `scale-1..5`, `micro`, `field` |

Component migration (15 files; the whole `rounded` surface of `src/`):

| Was | Now | Where |
| --- | --- | --- |
| `rounded-[1.5rem]` (24px) | `rounded-field` (16px) | `ui/field.ts` `FIELD_SHELL` — the composer shell |
| `rounded-[6px]` ×2 | `rounded-micro` (4px) | `App.tsx` send-via tabs, `NewChatControls.tsx` chat/work tabs (chips inside an 8px track) |
| `rounded-[4px]`, `rounded-[3px]` ×3 | `rounded-micro` | `Sidebar.tsx` tag, `FileChips.tsx` ×2 |
| bare `rounded` ×2 | `rounded-micro` | `SkillSlashPopover.tsx`, `FileMentionPopover.tsx` |
| `rounded-md` (6px) ×2 | `rounded-control` (8px) | `AiConversationTranscript.tsx`, `MessageCopyButton.tsx` |
| `rounded-2xl` (16px) | `rounded-card` (12px) | `AiConversationSkeleton.tsx` user bubble skeleton |
| `className="rounded-full"` on a `Button` ×2 | removed → `rounded-control` | `AiChatComposer.tsx` send + stop |
| `border-radius: 0.3rem` | `var(--radius-micro)` | `styles/index.css` inline-code |

Resulting state: 133 radius class usages, all either an alias or a shape — `control 85`
(76 + the 10 round buttons folded in), `card 24`, `micro 7`, `none 3`, `sheet 3`, `overlay 1`,
`field 1` (now 12px, same step as `card`), with `full` reduced to the 9 decorative shapes; one
CSS literal, the scrollbar thumb's `9999px` (the `full` shape).

Verified: `npx tsc --noEmit` and `npm run build` both pass; the built stylesheet emits the alias
utilities and none of Tailwind's eight steps.

---

## 5. Padding — the second family

Same two layers as radius, with one difference that decides the whole design: **the reset cannot
be copied.** Radius could say `--radius-*: initial` because Tailwind's eight radius steps drive
`rounded` and nothing else. `--spacing` is the single base for padding *and* gap / margin / width /
height / size / inset (`theme.css:325 --spacing: 0.25rem`), so resetting it takes the whole layout
vocabulary with it.

Measured, not assumed: with `--spacing: initial` in the theme block, the built stylesheet emitted
**zero** `p-*` / `px-*` / `gap-*` / `m-*` / `h-*` / `size-*` utilities (class selectors 877 → 689),
and 592 non-padding usages in `src/` depend on that one variable.

So the numeric steps stay — they *are* the scale — and the alias layer moved into a namespace that
drives padding and nothing else. Probed in the real build: `--padding-<name>` emits `.p-<name>` /
`.px-<name>` / `.py-<name>` / `.pt-<name>` / … and **no** `gap-<name>` / `mt-<name>`, while
`--spacing-<name>` leaks into gap / width / size.

### The values

| Layer | Steps |
| --- | --- |
| scale (Tailwind steps, 4px grid) | `0` `1`(4) `2`(8) `3`(12) `4`(16) `5`(20) `6`(24) `8`(32) `10`(40) `12`(48) `16`(64) |
| kept on purpose (micro) | `0.5`(2px) · `1.5`(6px) — hairlines and dense chrome, ~30 usages |
| **folded away** | `2.5`(10px) · `3.5`(14px) — the only two off-grid steps that had spread (15 usages) |

Aliases, all in `src/styles/theme.css`:

| Alias | Value | Intent |
| --- | --- | --- |
| `row-x` / `row-y` | 12px / 8px | one selectable item in a menu or list |
| `field` | 12px | text inset of a field (x, or all sides when the field is a box) |
| `card` | 20px | card gutter, four sides |
| `sheet` | 48px | dialog reading column |
| `page` | 40px | page gutter |
| `traffic-inset` | 88px | macOS traffic lights — titlebar lead |
| `rail-indent` | 26px | row text under a sidebar icon |

The last two are not scale steps at all, and that is the point: one follows a piece of OS chrome, the
other follows an icon rail. They were the only arbitrary values left in the family — `pl-[88px]` ×2
and `pl-[26px]` ×2 — and are now named rather than spelled.

`field` / `card` / `sheet` / `page` are single tokens used with whichever direction the call site
needs (`px-field`, `py-card`, `px-sheet pb-sheet`, `px-page`). A direction-suffixed pair
(`--padding-card-x` / `-y`) would double the vocabulary for the same 20px. `row` is the exception: it
is always both axes together, so the pair is worth keeping.

### What changed in this pass

Folding the two off-grid steps (15 sites):

| Was | Now | Where |
| --- | --- | --- |
| `px-2.5` (10px) | `px-2` (8px) | `ui/button.tsx` `xs`, `NewChatControls.tsx` tabs |
| `px-2.5` (10px) | `px-field` (12px) | `ui/select.tsx` trigger, `SettingsDialog.tsx` search, `ProviderSettingsPanel.tsx` field, `NewChatControls.tsx` project chip |
| `py-2.5` / `p-2.5` | `py-2` / `p-2` | `ui/chat.tsx` Marker / Attachment |
| `p-3.5` (14px) | `p-field` (12px) | `ui/textarea.tsx` |
| `py-3.5` (14px) ×3 | `py-3` (12px) | `ConnectionSettingsPanel.tsx` ×2, `settings/controls.tsx` |
| CSS `padding-left: 0.875rem` | `calc(var(--spacing) * 3)` | `styles/index.css` blockquote artifact |

Menu rows: one intent, three paddings before — now one name (`px-row-x py-row-y`, 12/8px), 11 sites:

| Was | Sites | Change |
| --- | --- | --- |
| `px-2 py-1.5` (8/6) | `ui/select.tsx`, `ui/context-menu.tsx`, `NewChatControls.tsx` ×2, `SubagentSection.tsx` | +4px x, +2px y |
| `px-3 py-1.5` (12/6) | `FileMentionPopover.tsx`, `SkillSlashPopover.tsx` | +2px y |
| `px-3 py-2` (12/8) | `SettingsDialog.tsx`, `ComposerAddMenu.tsx`, `ModelSelector.tsx` ×2 | unchanged visually, now named |

Left numeric on purpose: the "Add folder" action button in `EditProjectDialog.tsx` (`px-2 py-1.5` —
a button, not a selectable row) and the empty-state captions inside menus (`px-2 py-1.5` ×3).

`FIELD_SHELL` now owns the field's horizontal inset, and `FIELD_INSET` was deleted (it had no call
site at all). The composer passes `py-2` and lets the shell supply x, so its text inset went 8px →
12px; `ui/textarea.tsx` went 14px → 12px, i.e. the composer's inner box moved 22px → 24px in total.

Cards name `px-card` / `py-card` (`ui/card.tsx` root, header, content, footer, and
`AggregatedToolErrorCard.tsx` ×2). The dialog reading column is `px-sheet pb-sheet`
(`SettingsDialog.tsx`).

Plain CSS (`styles/index.css`) — the three that were off the scale, plus the ones that were merely
spelled out:

| Line | Was | Now |
| --- | --- | --- |
| 214 | `padding-left: 1.25rem` | `calc(var(--spacing) * 5)` |
| 217 / 218 | `padding-top/bottom: 0.125rem` | `calc(var(--spacing) * 0.5)` |
| 226 | `padding-left: 0.875rem` (14px) | `calc(var(--spacing) * 3)` (12px) |
| 316 | `padding: 0.25rem 0` | `calc(var(--spacing) * 1) 0` |
| 301 | `padding: 0` | unchanged — `0` is allowed |
| 203 | `padding: 0.1em 0.35em` | unchanged — em-based, proportional to the text, not a scale step |

Resulting state: 297 padding class usages, 44 of them an alias (`row-x` 11, `row-y` 11, `card` 8,
`field` 6, `page` 2, `sheet` 2, `traffic-inset` 2, `rail-indent` 2); the rest are scale steps. No
`2.5` / `3.5` step and no arbitrary value remains. Verified: `npm run typecheck`, `npm run build`
and the gate all pass; the built stylesheet emits `.px-row-x` / `.py-row-y` / `.px-field` /
`.py-card` / `.px-sheet` / `.pb-sheet` / `.px-page` / `.pl-traffic-inset` / `.pl-rail-indent` and
no folded step.

---

## 6. The gate

```sh
npm --prefix crates/reinsman/src/interface/desktop/web run lint:tokens
```

`scripts/check-design-tokens.mjs` (no dependencies; a plain walk of `src/`, same as the bundler
would see) enforces:

| Rule | Catches |
| --- | --- |
| R1 | arbitrary `rounded-[…]`, Tailwind default steps, bare `rounded` |
| R2 | an unknown radius name (typo, or a step that was never declared) |
| R3 | `rounded-scale-*` used in a component instead of an alias |
| R4 | `--radius-*: initial` missing from `theme.css` |
| R5 | a literal `border-radius:` in hand-written CSS |
| R6 | a padding class that is neither a scale step nor a `--padding-*` alias — `2.5` / `3.5` fail with the fold target named |
| R7 | an arbitrary padding value (`p-[13px]`) |
| R8 | a literal `padding…:` in hand-written CSS (allowed: `0`, `var(--padding-*)`, `calc(var(--spacing) * N)` on the scale, and the em-based inline-code inset) |
| R9 | a Tailwind default type size (`text-xs` / `text-sm` / `text-base` / `text-lg` …) or an arbitrary `text-[…rem]` — must use a `--text-*` alias (`text-body`, `text-caption`, …) |
| R10 | a Tailwind default shadow (`shadow-sm` / `shadow-lg` / `shadow-2xl` …) — must use a `--shadow-*` alias (`shadow-card`, `shadow-overlay`, …) |
| R11 | an untokenized duration (`duration-150`) or a Tailwind default animation (`animate-spin`, `animate-pulse`) — must use `duration-{instant,quick,base,slow,slower}` / `animate-{pulse-soft,spin-soft,…}` |
| R12 | a colour literal in a component (`#hex`, `rgb(`, `color-mix`) or a Tailwind palette class (`bg-white`, `text-red-600`, …) |
| R13 | a raw native control (`<button>`, `<input>`, `<textarea>`, `<dialog>`) outside `src/ui/` — use the ui primitive |

It prints the declared scale, the declared aliases, the usage histogram, and exits non-zero with
`file:line` for every violation. Comments are stripped first, so prose about "a rounded pill" is
never read as a class name.

**Why no `--text-*: initial` / `--shadow-*: initial` / `--animate-*: initial` resets:** Tailwind's
`@source` scans `node_modules/streamdown`, whose markdown classes (`text-sm`, `shadow-lg`,
`animate-spin`, …) rely on the default scales. Resetting them would break the third-party markdown
rendering, so these three families are closed by the gate (R9–R11) instead — the same
"enforce, don't remove" choice as padding.

### The JS/TS lint gate: oxlint

```sh
npm --prefix crates/reinsman/src/interface/desktop/web run lint
npm --prefix crates/reinsman/src/interface/desktop/web run lint:all   # lint + lint:tokens + typecheck
```

`web/.oxlintrc.json` configures oxlint (Rust-based, ~150ms for the whole frontend) with the
airbnb-style rule set: plugins `react` / `jsx-a11y` / `import` / `unicorn` / `typescript` /
`promise` / `oxc`, `categories` (`correctness: error`, `suspicious` / `perf`: warn) plus 85
explicit rules. Rule exclusions are technical-stack decisions, not skipped errors:

| Rule off | Why it does not apply |
| --- | --- |
| `react/react-in-jsx-scope` | `tsconfig.json` uses `"jsx": "react-jsx"` — the automatic runtime injects `React`. |
| `react-perf` plugin | Not part of airbnb's rule set; its 166 reports are style preferences, not defects. |
| `jsx-a11y/prefer-tag-over-role` | Not in airbnb; conflicts with the Radix-based `src/ui/` primitives, which intentionally use ARIA roles. |
| `import/no-unassigned-import` | Side-effect CSS imports (`import "./index.css"`) are the standard Vite/Tailwind pattern. |

**Wired into CI.** `.github/workflows/ci.yml` has a `web-lint` job that runs `npm ci` +
`npm run lint:all` in `web/`; `lint:all` is the local equivalent. No `eslint-disable` /
`oxlint-disable` / `@ts-ignore` comments exist in the frontend — fix the code instead.

The token gate does not reset `--text-*` / `--shadow-*` / `--animate-*`; see R9–R11 above.

---

## 7. The next families

Same method, one family at a time — inventory, pull the numbers out of components, name the
scale, alias the intents, close the gate, document it here:

| Family | Known state going in |
| --- | --- |
| **Color** | **Literals are gone (§7a).** What remains open is the *scale* pass: 30+ tokens plus a shadcn alias layer, and a decision on whether those aliases stay as a compatibility layer. |
| **Typography** | 11 font-size steps, 6 tracking, 3 leading, 3 families; arbitrary sizes (`text-[0.875rem]` ×3) are the drift. |
| **Spacing (rest)** | **Padding is closed (§5).** Gap / margin / width & height are still Tailwind's default ramp with no project tokens (`gap-*` 155, `m-*` 110, `size-*` 142 usages); arbitrary layout values remain (`max-w-[92%]` ×3, `max-w-[220px]`, `max-w-[80rem]`). |
| **Shadow** | 6 tokens already; needs the "elevation has intent" pass. |
| **Motion** | 5 durations / 3 easing tokens, but `duration-150` appears 13 times untokenized, plus `duration-150 ease-product` inside shared classes (`FIELD_SHELL`, `button.tsx`). |

---

## 7a. Color: the literals pass (done)

The narrow half of the color family is closed: **no component paints a color that is not a
`--color-*` token in `theme.css`.** A `grep` for `#[0-9a-fA-F]{3,8}`, `rgb(`, and the Tailwind
palette classes (`bg-black`, `bg-white`, `text-white`, …) over `web/src` returns nothing; the
scan gate (`npm run lint:tokens`) covers radius/padding in components, and the color side is
currently held by review plus this note.

What the pass did, in the order the drift showed up:

| Where the value lived | What it became |
| --- | --- |
| `styles/tokens.css` + `styles/index.css` base layer / motion utilities | **`styles/theme.css`** — one file: `@theme`, the dark variant binding, the `duration-*` / `transition-interactive` utilities, the base layer, the global reduced-motion switch and the keyframes. `index.css` keeps only the component / markdown layer. |
| `FlightMap.tsx` — 12 hex + 4 rgba, and a light/dark branch that duplicated every one of them | `--color-map-land` / `-land-emphasis` / `-border` / `-arc`, read once through `getComputedStyle`; the light branch deleted (a theme branch in a component is the drift, not the fix — the palette is where two themes belong). **The component was then deleted, and the four `--color-map-*` tokens with it** — no consumer left. |
| `bg-black/40` · `/50` · `/70` · `/90` modal backdrops | `--color-scrim` (40%) / `--color-scrim-strong` (70%) / `--color-scrim-max` (90%). |
| `bg-white` on iframe / HTML artifact previews | `--color-paper` — the artifact renders its own white document; this is content, not a theme surface. |
| `bg-white` switch knob, `text-white` / `bg-white/20` / `outline-white` on image chrome | `bg-ink` / `text-ink` / `bg-ink/20` / `outline-ink` — the foreground role, not a second white. (An element that sits on a **scrim** instead of the page uses `--color-on-scrim`, which does not flip with the theme; `ink` would turn dark on a black backdrop in light mode.) |
| `bg-ink/20 hover:bg-ink/35` (`ScrollArea`) vs `color-mix(… ink 22% …)` (`index.css` fallback) | `--color-scrollbar-thumb` / `--color-scrollbar-thumb-hover` — the two implementations had already drifted (20 vs 22%); one token now feeds both. |
| streamdown's `bg-red-50` / `bg-red-100` / `text-red-600` · `700` · `800` (third-party error UI, pulled in by `@source`) | Re-pointed at `--color-danger-soft` / `--color-danger` / `--color-danger-ink` in a bridge block in `theme.css`, so the compiled CSS resolves those classes to our values instead of Tailwind's palette. |

Two deliberate non-tokens, both commented at the site so a later `grep` does not "fix" them:

* `mask-image: linear-gradient(…#000 …)` in `index.css` — `#000` is an **alpha mask channel**
  (only its opacity is read), not a palette color.
* `bg-black/10` — streamdown's image-hover overlay; an alpha tint inside a dependency we do not
  fork. The only palette class left reachable from the app.

## 8. Known limits / open

* `--radius-scale-5` (24px) is declared but unreachable — intentional (see §1), not dead weight
  to be deleted.
* Round buttons have no alias of their own — they use `control` (8px). A 12px `pill` alias was
  tried and removed: it duplicated `control`'s step with no distinct intent. Decorative circles
  stay `rounded-full` and carry no token — if they ever need theming, that is a separate
  decision from corner size.
* `docs/` covers radius (§1–§4), padding (§5) and the color *literals* pass (§7a); the color
  scale, typography, the rest of spacing, shadow and motion are listed above as work not yet
  done.
* Padding cannot use the `--…-*: initial` reset (§5), so Tailwind's numeric steps are still
  reachable from any component. The scale is therefore enforced by the gate (R6) rather than by
  the type system of the theme block — a step we never want (`2.5`, `3.5`) has to be refused, not
  removed.
* `--padding-traffic-inset` (88px) and `--padding-rail-indent` (26px) are geometry, not rhythm:
  they follow the macOS window buttons and the sidebar icon rail. If either chrome changes, the
  token value changes and nothing else does — which is the point of naming them.
* The gate reads the padding *class* surface only. Padding computed in JS for a chart layout is not a
  UI token and is deliberately out of scope.
* The gate reads `.ts/.tsx/.css` only. If a radius ever moves into a `.json` theme or a Rust-side
  HTML string, the gate will not see it.

---

## 9. Field edge states — focus is a shadow, not a second border

A field draws **one** edge per state. The edge never doubles.

| State | Edge | Classes |
| --- | --- | --- |
| rest | 1px hairline, `--color-line-strong` (16% ink) | `border border-line-strong` |
| hover | 1px `--color-line-focus` (25% ink) | `hover:border-line-focus` |
| focus / active | 1px **transparent** + 2px ring | `focus-within:border-transparent focus-within:ring-2 focus-within:ring-line-focus` |
| invalid | 1px `--color-danger`, ring goes to danger when focused | `aria-invalid:border-danger aria-invalid:focus:ring-danger` |

`--color-line-focus: rgb(23 23 21 / 25%)` is a third step on the existing line ramp
(`line` 9% → `line-strong` 16% → `line-focus` 25%): it is the edge a control wears when it is
being touched, in both the hover and the focus state.

Why the ring and not a darker border: Tailwind's `ring-*` compiles to `box-shadow`, so the focus
ring composes with an elevation shadow (`shadow-snapshot`) in one property instead of fighting it,
and it can sit outside the 1px border box. The border itself stays as `border-transparent` on
focus rather than being removed — dropping it would collapse 1px of layout and make the field
jump the moment it is focused.

The same recipe is used by every text field (the composer shell `FIELD_SHELL`,
`ui/textarea.tsx`, the settings inputs) and by the select trigger, whose open
state is the same ring. A focused field that keeps a visible border **and** a ring is a
regression — pick one, and it is the ring.
