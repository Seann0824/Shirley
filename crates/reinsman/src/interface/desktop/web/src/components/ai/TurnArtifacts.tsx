/**
 * The files this turn produced, listed at the **end** of the turn.
 *
 * The same products already render inline next to the tool call that made them
 * ({@link ToolArtifacts}), but they are buried in the process disclosure and scattered across
 * segments. Once a turn ends, the deliverables are what the human wants to see first, so this
 * appends one compact list after the answer -- purely additive, it takes no space until the turn
 * actually produced something and the turn has ended.
 *
 * Clicking a row opens the file in the **preview sidebar** (`PreviewPanelProvider`): the preview
 * happens inside the harness, beside the conversation, so "look at the report" never means
 * "download and switch to another app" -- and never covers the answer that named the file.
 */
import { FileText, Image as ImageIcon } from "lucide-react";
import { targetFromPart, usePreviewPanel } from "@/lib/preview-panel";
import { formatBytes } from "@/components/ai/RenderParts";
import { Button } from "@/ui/button";
import type { AiSegment } from "@/types/ai";
import type { RenderPartWire } from "@/types/wire";

/** Only products make the list: files and pictures, never prose (`text` parts). */
type ProductPart = Extract<RenderPartWire, { kind: "file" } | { kind: "image" }>;

function isProduct(part: RenderPartWire): part is ProductPart {
  return part.kind === "file" || part.kind === "image";
}

/** Normalize a workspace-relative path so `./a/b.html`, `a//b.html` and `a/b.html` are one identity. */
function normalizePath(raw: string): string {
  return raw
    .trim()
    .replace(/\\/g, "/")
    .replace(/\/{2,}/g, "/")
    .replace(/^\.\//, "")
    .replace(/\/$/, "");
}

/**
 * Identity of a product across tool calls.
 *
 * The **workspace path first**. A file written three times yields three artifact ids (they are
 * content hashes) and three different byte counts, yet it is one deliverable; only the path is a
 * stable answer to "which file is this". Producers that know only an opaque handle fall back to
 * the artifact id, then a url, then the name.
 */
function productKey(part: ProductPart): string {
  const path = part.kind === "file" ? normalizePath(part.path ?? "") : "";
  if (path) return `p:${path}`;
  const source = part.source;
  if (source?.kind === "artifact") return `a:${source.id}`;
  if (source?.kind === "url") return `u:${source.url}`;
  return `n:${productName(part)}`;
}

function productName(part: ProductPart): string {
  return part.kind === "file" ? part.name : part.alt || part.mime || "image";
}

/**
 * Dedupe in order, **newest metadata wins**: when the same file is produced again the row keeps its
 * place and takes the later part's size, because that is what the file on disk holds now.
 */
function collectProducts(segments: AiSegment[]): ProductPart[] {
  const indexByKey = new Map<string, number>();
  const products: ProductPart[] = [];
  for (const segment of segments) {
    if (segment.kind !== "tools") continue;
    for (const execution of segment.executions) {
      for (const part of execution.parts ?? []) {
        if (!isProduct(part)) continue;
        const key = productKey(part);
        const existing = indexByKey.get(key);
        if (existing === undefined) {
          indexByKey.set(key, products.length);
          products.push(part);
        } else {
          products[existing] = part;
        }
      }
    }
  }
  return products;
}

export function TurnArtifacts({ segments, streaming }: { segments: AiSegment[]; streaming: boolean }) {
  const preview = usePreviewPanel();
  // Mid-turn the list would shift on every tool call; the end of the turn is the stable moment.
  if (streaming) return null;
  const products = collectProducts(segments);
  if (products.length === 0) return null;
  return (
    <div data-turn-artifacts className="flex min-w-0 flex-col gap-1 border-t border-line pt-3">
      <p className="text-caption text-muted">本轮产出 {products.length} 个文件</p>
      <div className="flex min-w-0 flex-col gap-1">
        {products.map((part) => {
          const name = productName(part);
          const meta = [part.mime, part.kind === "file" && part.bytes !== null ? formatBytes(part.bytes) : null]
            .filter(Boolean)
            .join(" · ");
          return (
            <Button
              key={productKey(part)}
              variant="ghost"
              size="xs"
              type="button"
              title={part.kind === "file" ? part.path || name : name}
              onClick={() => preview.open(targetFromPart(part))}
              className="h-auto min-h-0 w-full justify-start gap-2 rounded-control px-2 py-1 whitespace-normal active:scale-100"
            >
              {part.kind === "image" ? (
                <ImageIcon size={12} className="shrink-0 text-muted" aria-hidden="true" />
              ) : (
                <FileText size={12} className="shrink-0 text-muted" aria-hidden="true" />
              )}
              <span className="min-w-0 flex-1 truncate font-utility text-caption text-ink">{name}</span>
              {meta && <span className="shrink-0 text-caption text-muted">{meta}</span>}
            </Button>
          );
        })}
      </div>
    </div>
  );
}
