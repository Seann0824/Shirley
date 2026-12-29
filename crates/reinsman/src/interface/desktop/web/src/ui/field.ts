/**
 * The product's input shell, defined once.
 *
 * `FIELD_SHELL` is the prominent field — the same one the chat composer uses: white surface,
 * the field radius, a hairline border, and the horizontal padding that puts the text 12px in
 * from the edge (`px-field`). Anything the user types into as a primary control (search,
 * composer, a select trigger) uses this, so a search box and the composer cannot
 * drift apart. Callers add their own vertical padding; they should not re-add the horizontal
 * one.
 *
 * State model — one edge at a time, and the edge never doubles:
 *   rest      1px `line-strong` hairline
 *   hover     1px `line-focus` (one step darker, no ring)
 *   focus     1px **transparent** + a 2px `line-focus` ring in box-shadow
 * The border is kept as `border-transparent` rather than removed so the 1px of layout does
 * not collapse when the ring takes over.
 */
export const FIELD_SHELL =
  "px-field rounded-field border border-line-strong bg-surface shadow-snapshot transition-[border-color,box-shadow] duration-150 ease-product hover:border-line-focus focus-within:border-transparent focus-within:ring-2 focus-within:ring-line-focus";
