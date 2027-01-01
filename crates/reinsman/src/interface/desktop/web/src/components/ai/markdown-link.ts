/**
 * The look of a link inside the model's answer.
 *
 * A markdown web link and a workspace file reference are the same thing to the reader — a
 * hyperlink in the prose, not a UI control — so both name this class. A file reference that does
 * not resolve, or inline code that only looks like a path, stays plain text / inline code (see
 * `FileChip.tsx`): only something that really opens gets the link affordance.
 */
export const MARKDOWN_LINK_CLASS =
  "font-medium text-ink underline decoration-line underline-offset-4 outline-none transition-colors hover:decoration-ink focus-visible:ring-2 focus-visible:ring-ink/35";
