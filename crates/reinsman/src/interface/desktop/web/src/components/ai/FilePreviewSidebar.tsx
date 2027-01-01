/**
 * The right-hand **file preview sidebar** (`docs/file-preview-sidebar.html`).
 *
 * The chat names a file; clicking the name opens it here, beside the conversation, instead of in a
 * modal that covers the answer. The panel is **per session** (one tab set each, so switching
 * sessions switches the preview with it), a file can be closed on its own tab, and closing the last
 * one folds the panel away -- there is no separate "show/hide the panel" switch to keep in sync.
 *
 * Two channels reach the bytes, and the target says which:
 * - `path` — a workspace file, read through `agent_file_text` / `agent_file_url`, with the same
 *   boundary as the `read` tool (roots-constrained, secrets refused, payload capped);
 * - `source` — a produced artifact, through the existing out-of-band handle (`useAssetText` /
 *   `useAssetUrl`), so nothing about the artifact contract changes.
 *
 * Which *viewer* renders it is not decided here: that is `file-viewers.tsx`'s scored registry.
 */
import { useEffect, useState } from "react";
import { X } from "lucide-react";
import { formatBytes, useAssetText, useAssetUrl } from "@/components/ai/RenderParts";
import { normalizeMime, pickViewer, type ViewerFile } from "@/components/ai/file-viewers";
import { usePreviewPanel, type PreviewTarget } from "@/lib/preview-panel";
import { agentBridge } from "@/lib/bridge";
import { Button } from "@/ui/button";
import { ResizeHandle, useResizablePanel } from "@/ui/resize-handle";


const WIDTH_KEY = "reinsman.desktop.preview.width";
const DEFAULT_WIDTH = 420;
const MIN_WIDTH = 320;
const MAX_WIDTH = 900;

/** Below this the panel would squeeze the conversation into a column of single words. */
const NARROW_QUERY = "(max-width: 1000px)";

/** Whether the window is too narrow to sit the panel beside the chat (`docs/file-preview-sidebar.html` §3). */
function useNarrowViewport(): boolean {
  const [narrow, setNarrow] = useState(() => window.matchMedia(NARROW_QUERY).matches);
  useEffect(() => {
    const media = window.matchMedia(NARROW_QUERY);
    const onChange = () => setNarrow(media.matches);
    onChange();
    media.addEventListener("change", onChange);
    return () => media.removeEventListener("change", onChange);
  }, []);
  return narrow;
}

/** Media that travels as bytes (`agent_file_url`), as opposed to a document read as text. */
const BYTES_EXTENSIONS = /\.(png|jpe?g|gif|webp|bmp|ico|avif|pdf|mp4|webm|mov|m4v|mp3|wav|ogg|m4a|flac)$/i;

function wantsBytes(target: PreviewTarget): boolean {
  const mime = normalizeMime(target.mime);
  if (mime.startsWith("image/") || mime.startsWith("video/") || mime.startsWith("audio/")) return true;
  if (mime === "application/pdf") return true;
  if (mime.startsWith("text/") || mime === "application/json") return false;
  return BYTES_EXTENSIONS.test(target.name);
}

type Payload = {
  text: string | null;
  url: string | null;
  mime: string;
  truncated: boolean;
  totalLines: number | null;
  /** Lines already on screen (the text channel only) — feeds the "已显示 X / Y 行" bar. */
  loadedLines: number;
  /** More lines exist behind the bridge and can be pulled with `loadMore`. */
  hasMore: boolean;
  loadingMore: boolean;
  loading: boolean;
  error: string | null;
  loadMore: () => void;
};

type WorkspacePayload = {
  key: string;
  text: string | null;
  url: string | null;
  mime: string;
  truncated: boolean;
  totalLines: number | null;
  /** 1-based first line not fetched yet; 0 once the document is complete. */
  nextLine: number;
  loadedLines: number;
  error: string | null;
};

/** Lines in a `fileText` window (an empty window is zero lines, not one). */
function windowLines(text: string): number {
  if (text.length === 0) return 0;
  return text.split("\n").length;
}

/**
 * One payload cache for the whole panel (docs/file-preview-sidebar.html §3): a payload is a
 * snapshot of a file, and reopening a tab or remounting the panel must not re-invoke
 * `agent_file_text` for bytes the UI already showed. Keyed by project + target key, so switching
 * projects cannot show one workspace's file under another's path.
 */
const MAX_CACHED_PAYLOADS = 24;
const payloadCache = new Map<string, WorkspacePayload>();

function payloadCacheKey(project: string, key: string): string {
  return `${project}\u0000${key}`;
}

function rememberPayload(cacheKey: string, payload: WorkspacePayload): void {
  payloadCache.delete(cacheKey);
  payloadCache.set(cacheKey, payload);
  while (payloadCache.size > MAX_CACHED_PAYLOADS) {
    const oldest = payloadCache.keys().next().value;
    if (oldest === undefined) break;
    payloadCache.delete(oldest);
  }
}

/**
 * Resolve the payload for one target.
 *
 * A workspace target asks the Rust side (text for documents, a URL for media); an artifact target
 * goes through the existing handle channel. Only successful workspace payloads are cached, so a
 * transient bridge failure is retried the next time the file is opened.
 */
function usePayload(project: string | null, target: PreviewTarget): Payload {
  const assetUrl = useAssetUrl(target.source ?? null);
  const assetText = useAssetText(target.source ?? null);
  const bytes = wantsBytes(target);
  const path = target.path ?? null;
  const cacheKey = project && path ? payloadCacheKey(project, target.key) : null;
  const [loaded, setLoaded] = useState<WorkspacePayload | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const cached = cacheKey ? (payloadCache.get(cacheKey) ?? null) : null;
  const ready = loaded?.key === target.key ? loaded : cached;

  useEffect(() => {
    if (!project || !path) return;
    if (payloadCache.has(payloadCacheKey(project, target.key))) return;
    let cancelled = false;
    const run = async () => {
      const mime = normalizeMime(target.mime);
      try {
        const bridge = await agentBridge();
        if (bytes) {
          const url = await bridge.fileUrl(project, path);
          if (cancelled) return;
          const payload: WorkspacePayload = {
            key: target.key,
            text: null,
            url,
            mime,
            truncated: false,
            totalLines: null,
            nextLine: 0,
            loadedLines: 0,
            error: null,
          };
          rememberPayload(payloadCacheKey(project, target.key), payload);
          setLoaded(payload);
          return;
        }
        const doc = await bridge.fileText(project, path);
        if (cancelled) return;
        const lines = windowLines(doc.text);
        const next = doc.start_line + lines;
        const hasMore = next <= doc.total_lines;
        const payload: WorkspacePayload = {
          key: target.key,
          text: doc.text,
          url: null,
          mime: normalizeMime(doc.mime) || mime,
          // Only a byte cap still truncates once the line cap is the only thing left out.
          truncated: doc.truncated && !hasMore,
          totalLines: doc.total_lines,
          nextLine: hasMore ? next : 0,
          loadedLines: lines,
          error: null,
        };
        rememberPayload(payloadCacheKey(project, target.key), payload);
        setLoaded(payload);
      } catch (error) {
        if (cancelled) return;
        setLoaded({
          key: target.key,
          text: null,
          url: null,
          mime,
          truncated: false,
          totalLines: null,
          nextLine: 0,
          loadedLines: 0,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    };
    void run();
    return () => {
      cancelled = true;
    };
  }, [project, path, bytes, target.key, target.mime]);

  /** Append the next window (`start_line`) to what the viewer already shows. */
  function appendPage(): void {
    if (!project || !path || loadingMore) return;
    if (!ready || ready.nextLine === 0) return;
    const from = ready.nextLine;
    const base = ready;
    const key = payloadCacheKey(project, target.key);
    setLoadingMore(true);
    const run = async () => {
      try {
        const bridge = await agentBridge();
        const doc = await bridge.fileText(project, path, from);
        const lines = windowLines(doc.text);
        const nextLine = doc.start_line + lines;
        const hasMore = nextLine <= doc.total_lines;
        const merged: WorkspacePayload = {
          ...base,
          text: doc.text.length === 0 ? base.text : `${base.text ?? ""}\n${doc.text}`,
          mime: normalizeMime(doc.mime) || base.mime,
          truncated: doc.truncated && !hasMore,
          totalLines: doc.total_lines,
          nextLine: hasMore ? nextLine : 0,
          loadedLines: base.loadedLines + lines,
        };
        rememberPayload(key, merged);
        setLoaded(merged);
      } catch {
        // Keep the page we already have: the button stays there, so a retry is one click away.
      } finally {
        setLoadingMore(false);
      }
    };
    void run();
  }

  if (path) {
    return {
      text: ready?.text ?? null,
      url: ready?.url ?? null,
      mime: ready?.mime ?? normalizeMime(target.mime),
      truncated: ready?.truncated ?? false,
      totalLines: ready?.totalLines ?? null,
      loadedLines: ready?.loadedLines ?? 0,
      hasMore: ready !== null && ready.nextLine !== 0,
      loadingMore,
      loading: ready === null,
      error: ready?.error ?? null,
      loadMore: appendPage,
    };
  }
  return {
    text: assetText,
    url: assetUrl,
    mime: normalizeMime(target.mime),
    truncated: false,
    totalLines: null,
    loadedLines: 0,
    hasMore: false,
    loadingMore: false,
    loading: false,
    error: null,
    loadMore: appendPage,
  };
}

function PreviewBody({ payload, target }: { payload: Payload; target: PreviewTarget }) {
  if (payload.error) {
    return (
      <p className="p-4 text-caption text-danger-ink" role="alert">
        {payload.error}
      </p>
    );
  }
  if (payload.loading) {
    return <p className="p-4 text-caption text-muted">预览加载中…</p>;
  }
  const file: ViewerFile = {
    name: target.name,
    mime: payload.mime,
    url: payload.url,
    text: payload.text,
    truncated: payload.truncated,
    totalLines: payload.totalLines,
  };
  const Viewer = pickViewer(file).component;
  return <Viewer file={file} />;
}

/** One open file: the viewer plus the footer that carries the filename, the byte size and paging. */
function PreviewPane({ project, target }: { project: string | null; target: PreviewTarget }) {
  const payload = usePayload(project, target);
  return (
    <>
      <div className="flex min-h-0 flex-1 flex-col">
        <PreviewBody payload={payload} target={target} />
      </div>
      <footer className="flex shrink-0 items-center gap-2 border-t border-line px-3 py-1">
        <span className="min-w-0 flex-1 truncate text-caption text-muted" title={target.path ?? target.name}>
          {target.path ?? target.name}
        </span>
        {payload.hasMore && (
          <>
            <span className="shrink-0 text-caption text-muted">
              已显示 {payload.loadedLines} / {payload.totalLines ?? payload.loadedLines} 行
            </span>
            <Button
              variant="ghost"
              size="xs"
              type="button"
              disabled={payload.loadingMore}
              onClick={payload.loadMore}
              className="h-auto min-h-0 shrink-0 px-1.5 py-1 active:scale-100"
            >
              {payload.loadingMore ? "加载中…" : "加载更多"}
            </Button>
          </>
        )}
        {target.bytes !== null && <span className="shrink-0 text-caption text-muted">{formatBytes(target.bytes)}</span>}
      </footer>
    </>
  );
}

/** The panel itself: a tab strip over the active file's viewer. */
export function FilePreviewSidebar({ project }: { project: string | null }) {
  const { panel, close, activate } = usePreviewPanel();
  const narrow = useNarrowViewport();
  // Resizable width, with the **same interaction as the left sidebar** (`@/ui/resize-handle`):
  // pointer capture, keyboard arrows, a pill that lights up on hover / drag / focus, and the width
  // persisted in localStorage. `edge="left"` because this panel is docked on the right: dragging
  // the seam left widens it.
  const { width, resizing, handleProps } = useResizablePanel({
    storageKey: WIDTH_KEY,
    defaultWidth: DEFAULT_WIDTH,
    minWidth: MIN_WIDTH,
    maxWidth: MAX_WIDTH,
    edge: "left",
  });
  const active = panel ? (panel.tabs.find((tab) => tab.key === panel.activeKey) ?? panel.tabs[0]) : undefined;
  const activeKey = active?.key ?? null;

  useEffect(() => {
    if (!narrow || activeKey === null) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      close(activeKey);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [narrow, activeKey, close]);

  if (!panel || panel.tabs.length === 0 || !active) return null;

  return (
    <aside
      aria-label="文件预览"
      className={
        narrow
          ? "absolute inset-y-0 right-0 z-20 flex min-h-0 flex-col border-l border-line bg-surface shadow-sheet"
          : "relative flex min-h-0 shrink-0 flex-col border-l border-line bg-surface"
      }
      style={{ width: narrow ? `min(100%, ${width}px)` : width }}
    >
      {/* Drag handle: the only way to resize (no native splitters in this shell), and the same
          seam the left sidebar uses (`@/ui/resize-handle`). Hidden in narrow mode, where the
          panel is an overlay pinned to the right edge instead of a column. */}
      {!narrow && (
        <ResizeHandle
          label="调整预览宽度"
          edge="left"
          resizing={resizing}
          handleProps={handleProps}
        />
      )}
      <header className="flex shrink-0 items-center gap-1 overflow-hidden border-b border-line px-2 py-1">
        {panel.tabs.map((tab) => {
          const selected = tab.key === active.key;
          return (
            <div
              key={tab.key}
              className={
                selected
                  ? "flex min-w-0 items-center gap-0.5 rounded-control bg-ink/10 pr-0.5"
                  : "flex min-w-0 items-center gap-0.5 pr-0.5"
              }
            >
              <Button
                variant="ghost"
                size="xs"
                type="button"
                title={tab.path ?? tab.name}
                aria-pressed={selected}
                onClick={() => activate(tab.key)}
                className="h-auto min-h-0 min-w-0 gap-1 px-1.5 py-1 active:scale-100"
              >
                <span className={selected ? "truncate font-utility text-caption text-ink" : "truncate font-utility text-caption text-muted"}>
                  {tab.name}
                </span>
              </Button>
              <Button
                variant="ghost"
                size="xs"
                type="button"
                aria-label={`关闭 ${tab.name}`}
                onClick={() => close(tab.key)}
                className="h-auto min-h-0 shrink-0 px-1 py-1 active:scale-100"
              >
                <X size={12} aria-hidden="true" />
              </Button>
            </div>
          );
        })}
      </header>
      <PreviewPane project={project} target={active} />
    </aside>
  );
}
