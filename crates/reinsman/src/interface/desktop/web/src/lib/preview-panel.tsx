/**
 * The per-session **preview panel state** (`docs/file-preview-sidebar.html`).
 *
 * Split out of `FilePreviewSidebar.tsx` on purpose: the chat's file chip only needs "open this file
 * in the panel", and importing the panel component would drag `RenderParts` (and through it
 * `AiMarkdown`) into the chip — an import cycle. The state has no rendering dependencies, so it
 * lives here and both sides import it.
 */
import { createContext, useCallback, useContext, useMemo, useState } from "react";
import type { ReactNode } from "react";
import type { AssetSourceWire, RenderPartWire } from "@/types/wire";

/** One file the panel can show. `key` is the tab identity inside a session. */
export type PreviewTarget = {
  key: string;
  /** File name only -- what the tab and the chat chip show. */
  name: string;
  mime: string | null;
  bytes: number | null;
  /** Produced-artifact channel (an opaque handle, never a path). */
  source?: AssetSourceWire;
  /** Workspace channel: the path **relative to the workspace root**. */
  path?: string;
};

type PreviewPanelState = { tabs: PreviewTarget[]; activeKey: string | null };

const EMPTY_PANEL: PreviewPanelState = { tabs: [], activeKey: null };

type PreviewPanelApi = {
  /** The foreground session's panel, or `null` when nothing is open. */
  panel: PreviewPanelState | null;
  open: (target: PreviewTarget) => void;
  close: (key: string) => void;
  activate: (key: string) => void;
};

const NO_PANEL: PreviewPanelApi = { panel: null, open: () => {}, close: () => {}, activate: () => {} };

const PreviewPanelContext = createContext<PreviewPanelApi>(NO_PANEL);

/** The open file, as a clickable product's own metadata describes it. */
export function targetFromPart(
  part: Extract<RenderPartWire, { kind: "file" } | { kind: "image" }>,
): PreviewTarget {
  const name = part.kind === "file" ? part.name : part.alt || part.mime || "image";
  const path = part.kind === "file" ? part.path : undefined;
  const source = part.source;
  let key = `name:${name}`;
  if (path) {
    key = path;
  } else if (source?.kind === "artifact") {
    key = `artifact:${source.id}`;
  } else if (source?.kind === "url") {
    key = `url:${source.url}`;
  }
  return {
    key,
    name,
    mime: part.mime,
    bytes: part.kind === "file" ? part.bytes : null,
    source,
    path,
  };
}

/** Open/close API for the preview sidebar of the current session. */
export function usePreviewPanel(): PreviewPanelApi {
  return useContext(PreviewPanelContext);
}

/**
 * Holds the per-session tab sets.
 *
 * Keyed by the session's view key (the same `project::session` identity the transcript uses), so a
 * background session keeps its own preview and switching back restores it. Nothing here is
 * persisted: a preview is a view, not part of the log.
 */
export function PreviewPanelProvider({
  sessionKey,
  children,
}: {
  sessionKey: string | null;
  children: ReactNode;
}) {
  const [panels, setPanels] = useState<ReadonlyMap<string, PreviewPanelState>>(() => new Map());

  const change = useCallback((key: string, mutate: (panel: PreviewPanelState) => PreviewPanelState) => {
    setPanels((prev) => {
      const next = new Map(prev);
      const updated = mutate(next.get(key) ?? EMPTY_PANEL);
      if (updated.tabs.length === 0) next.delete(key);
      else next.set(key, updated);
      return next;
    });
  }, []);

  const api = useMemo<PreviewPanelApi>(() => {
    if (!sessionKey) return NO_PANEL;
    const key = sessionKey;
    return {
      panel: panels.get(key) ?? null,
      open: (target) =>
        change(key, (panel) => {
          const existing = panel.tabs.some((tab) => tab.key === target.key);
          const tabs = existing
            ? panel.tabs.map((tab) => (tab.key === target.key ? target : tab))
            : [...panel.tabs, target];
          return { tabs, activeKey: target.key };
        }),
      close: (tabKey) =>
        change(key, (panel) => {
          const index = panel.tabs.findIndex((tab) => tab.key === tabKey);
          if (index < 0) return panel;
          const tabs = panel.tabs.filter((tab) => tab.key !== tabKey);
          if (panel.activeKey !== tabKey) return { tabs, activeKey: panel.activeKey };
          // Closing the active tab activates its neighbour (right first, then left); closing the
          // last one empties the list and the panel folds away.
          const neighbour = tabs[index] ?? tabs[index - 1] ?? null;
          return { tabs, activeKey: neighbour?.key ?? null };
        }),
      activate: (tabKey) => change(key, (panel) => ({ ...panel, activeKey: tabKey })),
    };
  }, [sessionKey, panels, change]);

  return <PreviewPanelContext.Provider value={api}>{children}</PreviewPanelContext.Provider>;
}
