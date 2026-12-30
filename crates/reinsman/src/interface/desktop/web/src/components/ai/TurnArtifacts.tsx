/**
 * The files this turn produced, listed at the **end** of the turn.
 *
 * The same products already render inline next to the tool call that made them
 * ({@link ToolArtifacts}), but they are buried in the process disclosure and scattered across
 * segments. Once a turn ends, the deliverables are what the human wants to see first, so this
 * appends one compact list after the answer -- purely additive, it takes no space until the turn
 * actually produced something and the turn has ended.
 *
 * Clicking a row opens {@link FilePreviewDialog}: the preview happens **inside** the harness, so
 * "look at the report" never means "download and switch to another app".
 */
import { useState } from "react";
import { FileText, Image as ImageIcon } from "lucide-react";
import { FilePreviewDialog, type PreviewFile } from "@/components/ai/FilePreview";
import { formatBytes } from "@/components/ai/RenderParts";
import { Button } from "@/ui/button";
import type { AiSegment } from "@/types/ai";
import type { RenderPartWire } from "@/types/wire";

/** Only products make the list: files and pictures, never prose (`text` parts). */
type ProductPart = Extract<RenderPartWire, { kind: "file" } | { kind: "image" }>;

function isProduct(part: RenderPartWire): part is ProductPart {
  return part.kind === "file" || part.kind === "image";
}

/** Identity of a product across tool calls: the artifact handle, else the name + size. */
function productKey(part: ProductPart): string {
  const source = part.source;
  if (source?.kind === "artifact") return `a:${source.id}`;
  if (source?.kind === "url") return `u:${source.url}`;
  return `n:${productName(part)}:${part.kind === "file" ? (part.bytes ?? "") : ""}`;
}

function productName(part: ProductPart): string {
  return part.kind === "file" ? part.name : part.alt || part.mime || "image";
}

function productPreview(part: ProductPart): PreviewFile {
  return {
    name: productName(part),
    mime: part.mime,
    bytes: part.kind === "file" ? part.bytes : null,
    source: part.source,
  };
}

/** Dedupe in order: the same file written twice is still one deliverable. */
function collectProducts(segments: AiSegment[]): ProductPart[] {
  const seen = new Set<string>();
  const products: ProductPart[] = [];
  for (const segment of segments) {
    if (segment.kind !== "tools") continue;
    for (const execution of segment.executions) {
      for (const part of execution.parts ?? []) {
        if (!isProduct(part)) continue;
        const key = productKey(part);
        if (seen.has(key)) continue;
        seen.add(key);
        products.push(part);
      }
    }
  }
  return products;
}

export function TurnArtifacts({ segments, streaming }: { segments: AiSegment[]; streaming: boolean }) {
  const [picked, setPicked] = useState<PreviewFile | null>(null);
  // Mid-turn the list would shift on every tool call; the end of the turn is the stable moment.
  if (streaming) return null;
  const products = collectProducts(segments);
  if (products.length === 0) return null;
  return (
    <div data-turn-artifacts className="flex min-w-0 flex-col gap-1 border-t border-line pt-3">
      <p className="text-caption text-muted">本轮产出 {products.length} 个文件</p>
      <div className="flex min-w-0 flex-col gap-1">
        {products.map((part) => {
          const file = productPreview(part);
          const meta = [part.mime, part.kind === "file" && part.bytes !== null ? formatBytes(part.bytes) : null]
            .filter(Boolean)
            .join(" · ");
          return (
            <Button
              key={productKey(part)}
              variant="ghost"
              size="xs"
              type="button"
              onClick={() => setPicked(file)}
              className="h-auto min-h-0 w-full justify-start gap-2 rounded-control px-2 py-1 whitespace-normal active:scale-100"
            >
              {part.kind === "image" ? (
                <ImageIcon size={12} className="shrink-0 text-muted" aria-hidden="true" />
              ) : (
                <FileText size={12} className="shrink-0 text-muted" aria-hidden="true" />
              )}
              <span className="min-w-0 flex-1 truncate font-utility text-caption text-ink">{file.name}</span>
              {meta && <span className="shrink-0 text-caption text-muted">{meta}</span>}
            </Button>
          );
        })}
      </div>
      <FilePreviewDialog file={picked} open={picked !== null} onClose={() => setPicked(null)} />
    </div>
  );
}
