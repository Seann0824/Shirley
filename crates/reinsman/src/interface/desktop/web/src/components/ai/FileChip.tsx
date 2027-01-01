/**
 * A workspace file named inside the model's answer (`docs/file-preview-sidebar.html` §9.3 B).
 *
 * The answer only shows the **file name** — the path travels as the tooltip and the sidebar key.
 * Clicking opens the file in the right-hand preview sidebar. A link that does not resolve (missing
 * file, outside the workspace, or no `FileLinkProvider` above) still shows the name, but it is not
 * a dead click target.
 *
 * A file reference reads as a **hyperlink**, not as a UI control: it wears the same class as an
 * ordinary markdown web link (`MARKDOWN_LINK_CLASS`), with no border, no icon and no boxed
 * background, so a list of paths inside an answer still reads as prose.
 */
import { usePreviewPanel } from "@/lib/preview-panel";
import { useFileLinkTarget, useInlineFileTarget } from "@/lib/file-links";
import { MARKDOWN_LINK_CLASS } from "@/components/ai/markdown-link";
import { Button } from "@/ui/button";
import { cn } from "@/ui/utils";

/**
 * The button primitive contributes chrome an inline link must not have (a 32px hit box, horizontal
 * padding, a caption font size and a gap for an icon). Neutralise those and keep only the shared
 * link look, so the line height of the surrounding prose is untouched.
 */
const INLINE_LINK = cn(
  MARKDOWN_LINK_CLASS,
  "inline h-auto min-h-0 max-w-full gap-0 whitespace-normal break-words p-0 text-body-sm hover:bg-transparent active:scale-100",
);

/** The click target itself: only the file name shows, the workspace path is the tooltip. */
function FileChipLink({ path, label }: { path: string; label: string }) {
  const preview = usePreviewPanel();
  return (
    <Button
      type="button"
      variant="ghost"
      size="xs"
      title={path}
      onClick={() => preview.open({ key: path, name: label, mime: null, bytes: null, path })}
      className={INLINE_LINK}
    >
      {label}
    </Button>
  );
}

export function FileChip({ href }: { href: string | undefined }) {
  const target = useFileLinkTarget(href);
  const path = target.path;
  const label = target.name || "file";

  if (!path) {
    return (
      <span className="font-medium text-muted" title={target.error ?? href}>
        {label}
      </span>
    );
  }

  return <FileChipLink path={path} label={label} />;
}

/**
 * Inline code that may name a workspace file (`docs/file-preview-sidebar.html` §9.3 channel C).
 *
 * The model points at files with plain backticks just as often as with a link, so a path-shaped
 * span is resolved through the same seam as a link: confirmed by Rust, it becomes the clickable
 * file link; anything else (a missing file, a directory, ordinary code) stays exactly the inline
 * code streamdown would have rendered.
 */
export function InlineFileChip({ text, className }: { text: string; className?: string }) {
  const target = useInlineFileTarget(text);
  if (!target.path) {
    return (
      <code className={cn("font-mono", className)} data-streamdown="inline-code">
        {text}
      </code>
    );
  }
  return <FileChipLink path={target.path} label={target.name || "file"} />;
}
