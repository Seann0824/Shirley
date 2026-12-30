/**
 * The product's field shells, defined once.
 *
 * There are exactly two of them, and they share one edge model
 * (`docs/design-tokens.md` §9): one edge at a time, and the edge never doubles.
 *   rest      1px `line-strong` hairline
 *   hover     1px `line-focus` (one step darker, no ring)
 *   focus     1px **transparent** + a 2px `line-focus` ring in box-shadow
 * The border is kept as `border-transparent` rather than removed so the 1px of layout does
 * not collapse when the ring takes over.
 *
 *   FIELD_SHELL    a bordered container that holds its own controls (the composer box, a
 *                  search wrapper). It reacts to `focus-within`, because the focus lives on
 *                  a descendant input, and it is the prominent surface (white, `rounded-field`).
 *   FIELD_CONTROL  a single control the user types into (Input / Textarea / Select trigger).
 *                  It reacts to its own `focus`.
 *
 * A component never re-spells either one — it names the shell.
 */
export const FIELD_SHELL =
  "px-field rounded-field border border-line-strong bg-surface shadow-snapshot transition-[border-color,box-shadow] duration-quick ease-product hover:border-line-focus focus-within:border-transparent focus-within:ring-2 focus-within:ring-line-focus";

export const FIELD_CONTROL =
  "w-full px-field rounded-field border border-line-strong bg-surface text-body-sm text-ink shadow-snapshot transition-[border-color,box-shadow] duration-quick ease-product placeholder:text-muted hover:border-line-focus focus:border-transparent focus:outline-hidden focus:ring-2 focus:ring-line-focus disabled:cursor-not-allowed disabled:opacity-50";
