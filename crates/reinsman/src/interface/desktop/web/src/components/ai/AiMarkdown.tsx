import { useMemo } from "react";
import type { ReactNode } from "react";
import {
  Streamdown,
  defaultRehypePlugins,
  defaultRemarkPlugins,
  type Components,
  type StreamdownProps,
  type StreamdownTranslations,
} from "streamdown";
import "streamdown/styles.css";
import { code } from "@streamdown/code";
import { math } from "@streamdown/math";
import { mermaid } from "@streamdown/mermaid";
import { cjk } from "@streamdown/cjk";
import "katex/dist/katex.min.css";
import { cn } from "@/ui/utils";
import { ImageBlock } from "@/components/ai/ImageBlock";
import { FileChip, InlineFileChip } from "@/components/ai/FileChip";
import { MARKDOWN_LINK_CLASS } from "@/components/ai/markdown-link";
import { rewriteFileLinks } from "@/components/ai/markdown-file-links";
import { fileLinkPath, unwrapFileLinkHref } from "@/lib/file-links";

/** Text of an inline code span, or `null` when the children are not plain text. */
function inlineCodeText(children: ReactNode): string | null {
  if (typeof children === "string") return children;
  if (Array.isArray(children) && children.every((part) => typeof part === "string")) {
    return children.join("");
  }
  return null;
}

const BASE_REMARK_PLUGINS = Object.values(defaultRemarkPlugins);
const SAFE_REHYPE_PLUGINS = Object.entries(defaultRehypePlugins)
  .filter(([name]) => name !== "raw")
  .map(([, plugin]) => plugin);

// Streamdown's built-in link safety shows a confirmation modal. The product
// opens external links in a new tab with `rel="noreferrer"` instead, so the
// modal is disabled and links render through the shared component below.
const DISABLED_LINK_SAFETY = { enabled: false } as const;

const AI_MARKDOWN_TRANSLATIONS = {
  copied: "Copied",
  copyCode: "Copy code",
  copyTable: "Copy table",
  copyTableAsCsv: "Copy as CSV",
  copyTableAsMarkdown: "Copy as Markdown",
  copyTableAsTsv: "Copy as TSV",
  downloadFile: "Download file",
  downloadTable: "Download table",
  downloadTableAsCsv: "Download as CSV",
  downloadTableAsMarkdown: "Download as Markdown",
  downloadDiagram: "Download diagram",
  downloadDiagramAsMmd: "Download as Mermaid",
  downloadDiagramAsPng: "Download as PNG",
  downloadDiagramAsSvg: "Download as SVG",
  mermaidFormatMmd: "Mermaid source",
  mermaidFormatPng: "PNG",
  mermaidFormatSvg: "SVG",
  viewFullscreen: "View fullscreen",
  exitFullscreen: "Exit fullscreen",
} satisfies Partial<StreamdownTranslations>;

export function aiMarkdownExternalLinkProps(className: string | undefined) {
  return {
    className: cn(MARKDOWN_LINK_CLASS, className),
    rel: "noreferrer",
    target: "_blank",
  };
}

// Code highlighting (Shiki), math (KaTeX), diagrams (Mermaid) and CJK-aware
// emphasis parsing are shipped as separate Streamdown plugin packages. They are
// wired here through Streamdown's public `plugins` extension point; none of them
// touch the Message / event protocol — a fenced block is still just a code block
// in the body markdown flowing through the existing text pipeline.
//
const MARKDOWN_PLUGINS: StreamdownProps["plugins"] = {
  code,
  math,
  mermaid,
  cjk,
};

const BASE_COMPONENTS: Components = {
  // A link the model points at a workspace file with (`reinsman-file:` / `file://`) is not a web
  // link: it opens the file in the preview sidebar, showing only the file name
  // (`docs/file-preview-sidebar.html` §9.3 B). Everything else stays an ordinary external link.
  //
  // The destination arrives as an `https` stand-in: `rehype-harden` strips any other protocol
  // before this component runs, so the markdown is rewritten on the way in
  // (`markdown-file-links.ts`) and restored here. See §2.4.
  a: ({ href, children, className, title }) => {
    const destination = unwrapFileLinkHref(href) ?? href;
    if (fileLinkPath(destination)) return <FileChip href={destination} />;
    const link = aiMarkdownExternalLinkProps(className);
    return (
      <a href={href} title={title} className={link.className} rel={link.rel} target={link.target}>
        {children}
      </a>
    );
  },
  // Inline code that names a workspace file is the other half of the same idea
  // (`docs/file-preview-sidebar.html` §9.3 channel C): the model writes `` `docs/architecture.md` ``
  // as often as it writes a link, so a path-shaped span resolves through the bridge too -- confirmed
  // by Rust it becomes the clickable file chip, anything else stays ordinary inline code.
  inlineCode: ({ children, className }) => {
    const text = inlineCodeText(children);
    if (text === null) {
      return (
        <code className={cn("font-mono", className)} data-streamdown="inline-code">
          {children}
        </code>
      );
    }
    return <InlineFileChip text={text} className={className} />;
  },
  h1: ({ children, className }) => (
    <h3 className={cn("m-0 font-display text-title-sm font-normal", className)}>{children}</h3>
  ),
  h2: ({ children, className }) => (
    <h3 className={cn("m-0 font-display text-body font-normal", className)}>{children}</h3>
  ),
  h3: ({ children, className }) => (
    <h3 className={cn("m-0 font-display text-body font-normal", className)}>{children}</h3>
  ),
  // A picture in the model's answer is a **block**, not a run of text: rounded, height-capped,
  // and clickable for the full-size view (the same `ImageBlock` the render parts use). It used
  // to be dropped outright by `disallowedElements`, so an `![shot](...)` simply vanished.
  img: ({ src, alt }) => (src ? <ImageBlock src={src} alt={alt ?? ""} /> : null),
};

export function AiMarkdown({
  content,
  streaming,
  className,
  components,
  remarkPlugins,
  codeBlockMaxHeight,
}: {
  content: string;
  streaming: boolean;
  className?: string;
  components?: Components;
  remarkPlugins?: StreamdownProps["remarkPlugins"];
  /** The chat keeps Streamdown's 400px cap; a file preview passes `"none"` so the
   *  viewer's own ScrollArea scrolls a full-height block instead of a boxed 18 lines. */
  codeBlockMaxHeight?: StreamdownProps["codeBlockMaxHeight"];
}) {
  const mergedPlugins = useMemo(
    () => [...BASE_REMARK_PLUGINS, ...(remarkPlugins ?? [])],
    [remarkPlugins],
  );
  const mergedComponents = useMemo(
    () => (components ? { ...BASE_COMPONENTS, ...components } : BASE_COMPONENTS),
    [components],
  );
  // File references wear an `https` stand-in on the way into Streamdown: `rehype-harden` blocks
  // every other link protocol, so the destination is rewritten and restored in the `a` component
  // above (`markdown-file-links.ts`). Nothing the reader sees changes.
  const body = useMemo(() => rewriteFileLinks(content), [content]);

  // Keep direction on the host: Streamdown's per-block auto-direction wrappers
  // use display: contents, which breaks the sibling spacing during streaming.
  return (
    <div className="min-w-0 max-w-full [overflow-wrap:anywhere]" dir="auto" data-ai-markdown>
      <Streamdown
        className={cn("min-w-0 max-w-full text-body-sm leading-relaxed text-ink", className)}
        codeBlockMaxHeight={codeBlockMaxHeight}
        components={mergedComponents}
        isAnimating={streaming}
        linkSafety={DISABLED_LINK_SAFETY}
        mode="streaming"
        parseIncompleteMarkdown={streaming}
        plugins={MARKDOWN_PLUGINS}
        rehypePlugins={SAFE_REHYPE_PLUGINS}
        remarkPlugins={mergedPlugins}
        tableMaxHeight="none"
        translations={AI_MARKDOWN_TRANSLATIONS}
        unwrapDisallowed
      >
        {body}
      </Streamdown>
    </div>
  );
}
