import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Brain, RefreshCw } from "lucide-react";
import { AiMarkdown } from "@/components/ai/AiMarkdown";
import { Button } from "@/ui/button";
import { ScrollArea } from "@/ui/scroll-area";
import { TabItem, Tabs, TabsList, TabsPanel } from "@/ui/tabs";
import { cn } from "@/ui/utils";
import { agentBridge, type MemoryEntry } from "@/lib/bridge";
import { MemoryList } from "./MemoryList";
import { MemoryDetail } from "./MemoryDetail";
import {
  EMPTY_FILTER,
  filterMemoryEntries,
  indexMemoryEntries,
  type MemoryFilter,
} from "./memory-model";

type MemoryView = "entries" | "core";

type LoadState =
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | { kind: "ready"; entries: MemoryEntry[]; core: string | null };

/**
 * The memory page (P0: read-only browse).
 *
 * `App.tsx` swaps this in for `ChatPage` when the sidebar's memory button is active. The page
 * loads the full entry list and the `core.md` layer once per project (the application layer
 * reads both memory roots in ~140ms on 944 entries, so filtering and search stay local and
 * there is no server-side query). Layout: a filter/list column on `bg-surface`, the entry
 * detail on `bg-canvas`; the `core.md` layer replaces the two columns with one reading column.
 */
export function MemoryPage({
  project,
  sidebarCollapsed,
}: {
  /** Project id whose workspace memory root joins the global root (`__chat__` for chat). */
  project: string;
  /** The shell's floating row owns the top strip while collapsed, same as `ChatPage`. */
  sidebarCollapsed: boolean;
}) {
  const [state, setState] = useState<LoadState>({ kind: "loading" });
  const [view, setView] = useState<MemoryView>("entries");
  const [filter, setFilter] = useState<MemoryFilter>(EMPTY_FILTER);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  // The latest request wins: bumping the sequence invalidates any in-flight read (on unmount
  // too), so a slow fetch never overwrites a newer one.
  const requestRef = useRef(0);

  const load = useCallback(() => {
    const request = requestRef.current + 1;
    requestRef.current = request;
    void (async () => {
      try {
        const bridge = await agentBridge();
        const [entries, core] = await Promise.all([
          bridge.listMemory(project),
          bridge.memoryCore(project),
        ]);
        if (requestRef.current !== request) return;
        setState({ kind: "ready", entries, core });
      } catch (error: unknown) {
        if (requestRef.current !== request) return;
        setState({
          kind: "error",
          message: error instanceof Error ? error.message : String(error),
        });
      }
    })();
  }, [project]);

  useEffect(() => {
    load();
    return () => {
      requestRef.current += 1;
    };
  }, [load]);

  const entries = state.kind === "ready" ? state.entries : null;
  const index = useMemo(
    () => indexMemoryEntries(entries ?? []),
    [entries],
  );
  const visible = useMemo(
    () => filterMemoryEntries(entries ?? [], filter),
    [entries, filter],
  );
  const selected: MemoryEntry | null =
    (selectedId ? index.byId.get(selectedId) : undefined) ?? visible[0] ?? null;

  // Jumping along the version chain must make the target visible: clear the search / type
  // filter and reveal superseded entries when that is where the target lives.
  const revealEntry = useCallback(
    (id: string) => {
      const target = index.byId.get(id);
      if (!target) return;
      if (target.status === "superseded") {
        setFilter((previous) => ({ ...previous, query: "", type: "all", showSuperseded: true }));
      } else {
        setFilter((previous) => ({ ...previous, query: "", type: "all" }));
      }
      setSelectedId(id);
    },
    [index],
  );

  const retry = useCallback(() => {
    setState({ kind: "loading" });
    load();
  }, [load]);

  const changeView = useCallback((next: string) => {
    if (next === "entries" || next === "core") setView(next);
  }, []);

  return (
    <main aria-label="Memory" className="relative flex min-h-0 min-w-0 flex-1 flex-col">
      {/* Page name bar: same h-12 drag surface as ChatPage. While collapsed the shell's
          floating row carries the page name, so this row stays empty. */}
      <header data-tauri-drag-region className="flex h-12 shrink-0 items-center select-none">
        {!sidebarCollapsed && (
          <div data-tauri-drag-region className="flex w-full min-w-0 items-center gap-3 px-3">
            <span data-tauri-drag-region className="flex items-center gap-2 text-body-sm text-ink">
              <Brain className="size-4" />
              记忆
            </span>
            {entries && (
              <span data-tauri-drag-region className="text-caption text-muted">
                {entries.length} 条 · 已替代 {entries.filter((entry) => entry.status === "superseded").length}
              </span>
            )}
          </div>
        )}
      </header>

      <Tabs value={view} onValueChange={changeView}>
        <div className="flex shrink-0 items-center gap-1 px-3 pb-2">
          <TabsList aria-label="记忆视图">
            <TabItem value="entries">条目</TabItem>
            <TabItem value="core">常驻层</TabItem>
          </TabsList>
          <Button
            variant="ghost"
            size="icon-xs"
            type="button"
            title="刷新"
            aria-label="刷新记忆"
            onClick={retry}
            className="ml-auto text-muted hover:text-ink"
          >
            <RefreshCw className={cn("size-4", state.kind === "loading" && "animate-spin-soft")} />
          </Button>
        </div>

        {state.kind === "loading" && <MemoryNotice text="正在读取记忆…" />}
        {state.kind === "error" && <MemoryError message={state.message} onRetry={retry} />}
        {state.kind === "ready" && (
          <>
            <TabsPanel value="entries">
              <div className="flex min-h-0 flex-1">
                <MemoryList
                  entries={visible}
                  filter={filter}
                  selectedId={selected?.id ?? null}
                  onFilterChange={setFilter}
                  onSelect={setSelectedId}
                />
                <section aria-label="Memory entry" className="flex min-h-0 min-w-0 flex-1 flex-col bg-canvas">
                  {selected ? (
                    <MemoryDetail entry={selected} index={index} onJump={revealEntry} />
                  ) : (
                    <MemoryNotice
                      text={
                        entries && entries.length === 0
                          ? "还没有保存的记忆。聊天结束后 curator 会把值得记住的内容写到这里。"
                          : "没有符合条件的记忆。"
                      }
                    />
                  )}
                </section>
              </div>
            </TabsPanel>
            <TabsPanel value="core">
              <MemoryCore core={state.core} />
            </TabsPanel>
          </>
        )}
      </Tabs>
    </main>
  );
}

function MemoryCore({ core }: { core: string | null }) {
  if (!core) {
    return <MemoryNotice text="尚未生成常驻层（core.md）。" />;
  }
  return (
    <ScrollArea className="min-h-0 flex-1">
      <div className="mx-auto flex w-full max-w-190 flex-col gap-3 px-6 py-4">
        <p className="text-caption text-muted">
          常驻层是模型每轮都会看到的记忆摘要，由 curator 从条目里提炼。
        </p>
        <div className="text-body-sm text-ink">
          <AiMarkdown content={core} streaming={false} />
        </div>
      </div>
    </ScrollArea>
  );
}

function MemoryNotice({ text }: { text: string }) {
  return (
    <div className="flex min-h-0 flex-1 items-center justify-center px-6">
      <p className="max-w-100 text-body-sm text-muted">{text}</p>
    </div>
  );
}

function MemoryError({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 px-6">
      <p className="max-w-100 text-body-sm text-danger-ink" role="alert">
        读取记忆失败：{message}
      </p>
      <Button variant="secondary" size="sm" type="button" onClick={onRetry}>
        重试
      </Button>
    </div>
  );
}
