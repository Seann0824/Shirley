/**
 * The in-app preview of a produced file.
 *
 * A turn's products are *the* thing the human came for, so clicking one must show it **in the
 * harness** -- no external browser, no "download first and look later". Everything is looked up
 * through the same out-of-band artifact channel the chat already uses (`useAssetUrl` /
 * `useAssetText`), so no new transport and no filesystem access from the webview is introduced.
 *
 * The mime picks the viewer, exactly like `FILE_RENDERERS` does inline: pictures, interactive
 * HTML (opaque origin via `srcDoc` + `sandbox`), PDFs, clips, audio, text/markdown. Anything
 * else degrades to a card that still names the file and offers a download -- never a blank box.
 */
import { AiMarkdown } from "@/components/ai/AiMarkdown";
import { formatBytes, useAssetText, useAssetUrl } from "@/components/ai/RenderParts";
import { Button } from "@/ui/button";
import { Dialog } from "@/ui/dialog";
import { ScrollArea } from "@/ui/scroll-area";
import type { AssetSourceWire } from "@/types/wire";

/** The bare minimum a preview needs: what it is called, its mime, and where the bytes live. */
export type PreviewFile = {
  name: string;
  mime: string | null;
  bytes: number | null;
  source: AssetSourceWire | undefined;
};

function normalizeMime(mime: string | null): string {
  return mime?.split(";")[0]?.trim().toLowerCase() ?? "";
}

/** Is this a mime the app can render as text (what `agent_asset_text` will serve)? */
function isTextualMime(mime: string): boolean {
  return mime.startsWith("text/") || mime === "application/json";
}

function Unavailable() {
  return <p className="p-4 text-caption text-muted">预览加载中或不可用</p>;
}

const FRAME_CLASS = "h-full w-full border-0 bg-paper";

/** Text-ish previews, split out so the text fetch only happens for mimes that can be served. */
function TextPreview({ source, mime, name }: { source: AssetSourceWire | undefined; mime: string; name: string }) {
  const text = useAssetText(source);
  if (text === null) return <Unavailable />;
  if (mime === "text/markdown") {
    return (
      <ScrollArea className="min-h-0 flex-1" viewportClassName="overscroll-contain p-4">
        <AiMarkdown content={text} streaming={false} />
      </ScrollArea>
    );
  }
  return (
    <ScrollArea className="min-h-0 flex-1" viewportClassName="overscroll-contain p-4">
      <pre className="whitespace-pre-wrap break-words font-utility text-caption text-ink" aria-label={name}>
        {text}
      </pre>
    </ScrollArea>
  );
}

/** Interactive HTML: opaque origin (`srcDoc` + `sandbox` without `allow-same-origin`), same as inline. */
function HtmlPreview({ source, name }: { source: AssetSourceWire | undefined; name: string }) {
  const html = useAssetText(source);
  if (html === null) return <Unavailable />;
  return (
    <iframe
      srcDoc={html}
      title={name}
      sandbox="allow-scripts allow-forms allow-modals allow-popups"
      className={FRAME_CLASS}
    />
  );
}

function PreviewBody({ file, mime }: { file: PreviewFile; mime: string }) {
  const url = useAssetUrl(file.source);

  if (mime.startsWith("image/")) {
    if (!url) return <Unavailable />;
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center overflow-hidden p-3">
        <img src={url} alt={file.name} className="max-h-full max-w-full object-contain" />
      </div>
    );
  }
  if (mime === "text/html") return <HtmlPreview source={file.source} name={file.name} />;
  if (mime === "application/pdf") {
    if (!url) return <Unavailable />;
    return <iframe src={url} title={file.name} sandbox="allow-scripts" className={FRAME_CLASS} />;
  }
  if (mime.startsWith("video/")) {
    if (!url) return <Unavailable />;
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center overflow-hidden p-3">
        <video src={url} controls className="max-h-full w-full">
          <track kind="captions" />
        </video>
      </div>
    );
  }
  if (mime.startsWith("audio/")) {
    if (!url) return <Unavailable />;
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center p-4">
        <audio src={url} controls className="w-full">
          <track kind="captions" />
        </audio>
      </div>
    );
  }
  if (isTextualMime(mime)) return <TextPreview source={file.source} mime={mime} name={file.name} />;
  return (
    <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 p-6 text-center">
      <p className="text-body-sm text-ink">{file.name}</p>
      <p className="text-caption text-muted">
        {[mime || null, file.bytes === null ? null : formatBytes(file.bytes)].filter(Boolean).join(" · ")}
      </p>
      <p className="text-caption text-muted">该格式无法在站内预览{url ? "，可下载后用本地应用打开" : ""}。</p>
    </div>
  );
}

/** The modal: header (name / meta / download / close) over the mime-chosen viewer. */
export function FilePreviewDialog({
  file,
  open,
  onClose,
}: {
  file: PreviewFile | null;
  open: boolean;
  onClose: () => void;
}) {
  const url = useAssetUrl(file?.source);
  if (!file) return null;
  const mime = normalizeMime(file.mime);
  const meta = [mime || null, file.bytes === null ? null : formatBytes(file.bytes)].filter(Boolean).join(" · ");
  return (
    <Dialog
      open={open}
      onClose={onClose}
      className="h-[min(90dvh,60rem)] w-[min(90vw,72rem)] max-w-none p-0"
    >
      <div className="flex h-full min-h-0 flex-col">
        <header className="flex shrink-0 items-center justify-between gap-3 border-b border-line px-3 py-2">
          <div className="min-w-0">
            <p className="truncate font-utility text-body-sm text-ink">{file.name}</p>
            {meta && <p className="text-caption text-muted">{meta}</p>}
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {url && (
              <Button variant="ghost" size="xs" asChild>
                <a href={url} download={file.name}>
                  下载
                </a>
              </Button>
            )}
            <Button variant="ghost" size="xs" onClick={onClose}>
              关闭
            </Button>
          </div>
        </header>
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-canvas">
          <PreviewBody file={file} mime={mime} />
        </div>
      </div>
    </Dialog>
  );
}
