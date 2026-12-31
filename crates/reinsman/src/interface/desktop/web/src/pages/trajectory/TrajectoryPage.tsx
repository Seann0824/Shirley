import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type UIEvent,
} from "react";
import { PanelLeft, RefreshCw } from "lucide-react";
import { TextDisclosure } from "@/components/ai/TextDisclosure";
import { Button } from "@/ui/button";
import { List, ListItem } from "@/ui/list";
import { ScrollArea } from "@/ui/scroll-area";
import { Tag } from "@/ui/tag";
import { cn } from "@/ui/utils";
import { agentBridge } from "@/lib/bridge";
import type { TrajectoryEntryWire, TrajectoryToolCallWire } from "@/types/wire";
import {
  CLIP_LIMIT,
  appendEntries,
  clip,
  firstLine,
  groupTurns,
  prependEntries,
  roleLabel,
  toolCallNames,
  type TrajectoryTurn,
} from "./trajectory-model";

/** Lines fetched per page — the largest real log is ~2000 lines, so 200 keeps a round-trip small. */
const PAGE_COUNT = 200;

/**
 * How often to ask for new lines while a turn is running. The backend only deserializes the
 * window it returns (a 200-line tail read is ~10 ms even in a debug build), so a poll is cheap;
 * the cadence is about how quickly the view should feel live, not about load.
 */
const POLL_MS = 1000;

/** "At the bottom" slack in px — a sub-pixel remainder or a scrollbar step should still count. */
const FOLLOW_SLACK = 24;

/** Stable empty list so the memos below do not re-run on every render while loading. */
const EMPTY_ENTRIES: TrajectoryEntryWire[] = [];

type LoadState =
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | {
      kind: "ready";
      /** Total line count of the log (not of the loaded window). */
      total: number;
      /** Log index of `entries[0]`. */
      from: number;
      /** User messages before `from` — keeps turn numbering exact in a partial window. */
      turnsBefore: number;
      entries: TrajectoryEntryWire[];
    };

/**
 * The session trajectory page — a read-only view of the **raw** session log.
 *
 * Unlike the chat transcript (`ItemWire`, already projected for display and rewritten by
 * compaction), the trajectory reads the append-only JSONL on disk through
 * `agent_load_trajectory`: every recorded line in file order — user / assistant (with its
 * reasoning content and tool calls) / tool results / context summaries. Line order is the only
 * time axis; the log carries no timestamps.
 *
 * Layout follows the recommendation in `docs/session-trajectory.html`: L1 single-column
 * timeline as the main axis, L2 a collapsible turn index rail on the left, L3 one header per
 * turn (a user message plus everything up to the next user message).
 *
 * While a turn is running (`live`) the page **tails the log**: it polls for the lines after the
 * last one it holds and appends them. Polling rather than an event stream, because the source of
 * truth is the file on disk -- which the running session writes through its own handle, outside
 * anything the frontend can subscribe to.
 */
export function TrajectoryPage({
  project,
  session,
  sessionTitle,
  sidebarCollapsed,
  live,
  viewTabs,
}: {
  /** Project id the session belongs to. */
  project: string;
  /** Session name (null before the first session is opened). */
  session: string | null;
  /** The session name shown in the title bar — same string as the chat page's, so the bar does not swap. */
  sessionTitle: string;
  /** The shell's floating row owns the top strip while collapsed, same as `ChatPage`. */
  sidebarCollapsed: boolean;
  /** True while the session has a turn in flight — the page then tails the log by polling. */
  live: boolean;
  /** The chat / trajectory switch, owned by `App.tsx` and rendered right after the session name. */
  viewTabs: ReactNode;
}) {
  const [state, setState] = useState<LoadState>({ kind: "loading" });
  const [railOpen, setRailOpen] = useState(true);
  const [activeTurn, setActiveTurn] = useState<number | null>(null);
  const [olderLoading, setOlderLoading] = useState(false);
  // The latest request wins: bumping the sequence invalidates any in-flight read (on unmount
  // too), so a slow fetch never overwrites a newer one.
  const requestRef = useRef(0);
  // Reads the load state from inside the polling loop, which lives outside the render.
  const stateRef = useRef<LoadState>(state);
  const viewportRef = useRef<HTMLDivElement>(null);
  // Follow the tail: true while the timeline is pinned to the newest line.
  const followRef = useRef(false);
  // Set by a prepend (not an append): that changes the entry count too, and must not jump down.
  const skipFollowRef = useRef(false);

  useEffect(() => {
    stateRef.current = state;
  }, [state]);

  const load = useCallback(() => {
    const request = requestRef.current + 1;
    requestRef.current = request;
    // The async IIFE keeps every setState off the synchronous effect path (the same shape as
    // `MemoryPage`), so a mount read never triggers a cascading render.
    void (async () => {
      if (session === null) {
        setState({ kind: "ready", total: 0, from: 0, turnsBefore: 0, entries: EMPTY_ENTRIES });
        return;
      }
      setState({ kind: "loading" });
      try {
        const bridge = await agentBridge();
        const window = await bridge.loadTrajectory(project, session, null, PAGE_COUNT);
        if (requestRef.current !== request) return;
        setState({
          kind: "ready",
          total: window.total,
          from: window.from_index,
          turnsBefore: window.turns_before,
          entries: window.entries,
        });
      } catch (error: unknown) {
        if (requestRef.current !== request) return;
        setState({ kind: "error", message: error instanceof Error ? error.message : String(error) });
      }
    })();
  }, [project, session]);

  useEffect(() => {
    load();
    return () => {
      requestRef.current += 1;
    };
  }, [load]);

  const loadOlder = useCallback(() => {
    if (session === null || state.kind !== "ready" || state.from <= 0 || olderLoading) return;
    const request = requestRef.current;
    setOlderLoading(true);
    void (async () => {
      try {
        const bridge = await agentBridge();
        const page = await bridge.loadTrajectory(project, session, Math.max(0, state.from - PAGE_COUNT), PAGE_COUNT);
        if (requestRef.current !== request) return;
        // Prepending older lines grows the entry count too; keep the viewport where the user is
        // reading instead of jumping to the newest line.
        skipFollowRef.current = true;
        setState((prev) =>
          prev.kind === "ready"
            ? {
                kind: "ready",
                total: page.total,
                from: page.from_index,
                turnsBefore: page.turns_before,
                entries: prependEntries(page.entries, prev.entries),
              }
            : prev,
        );
      } catch (error: unknown) {
        if (requestRef.current !== request) return;
        setState({ kind: "error", message: error instanceof Error ? error.message : String(error) });
      } finally {
        setOlderLoading(false);
      }
    })();
  }, [olderLoading, project, session, state]);

  // Tail the log while a turn is running: ask for the lines after the last one held, then append.
  // A poll never replaces the view — a failed or stale read just leaves the current state alone.
  useEffect(() => {
    if (!live || session === null) return undefined;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const poll = async () => {
      const current = stateRef.current;
      if (current.kind === "ready") {
        const request = requestRef.current;
        const next = current.from + current.entries.length;
        try {
          const bridge = await agentBridge();
          const page = await bridge.loadTrajectory(project, session, next, PAGE_COUNT);
          if (cancelled) return;
          // A manual refresh / rewind bumped the sequence: drop this stale page, keep polling.
          if (requestRef.current === request) {
            if (page.total < next) {
              // The log shrank under us (a rewind rewrote it): start over from the tail.
              load();
            } else if (page.entries.length > 0) {
              setState((prev) =>
                prev.kind === "ready"
                  ? { ...prev, total: page.total, entries: appendEntries(prev.entries, page.entries) }
                  : prev,
              );
            } else if (page.total !== current.total) {
              setState((prev) => (prev.kind === "ready" ? { ...prev, total: page.total } : prev));
            }
          }
        } catch {
          // Best effort: keep the view we already have; the next poll tries again.
        }
      }
      if (cancelled) return;
      timer = setTimeout(() => {
        void poll();
      }, POLL_MS);
    };

    timer = setTimeout(() => {
      void poll();
    }, POLL_MS);
    return () => {
      cancelled = true;
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [live, load, project, session]);

  const handleViewportScroll = useCallback((event: UIEvent<HTMLDivElement>) => {
    const viewport = event.currentTarget;
    const slack = viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight;
    followRef.current = slack <= FOLLOW_SLACK;
  }, []);

  // Starting to tail a running turn means the newest line is the interesting one.
  useEffect(() => {
    if (!live) return;
    followRef.current = true;
    const viewport = viewportRef.current;
    if (viewport !== null) {
      viewport.scrollTop = viewport.scrollHeight;
    }
  }, [live]);

  const entryCount = state.kind === "ready" ? state.entries.length : 0;
  // Lines arrived (or the first page landed): stay pinned to the bottom unless the user scrolled
  // up. Runs after the commit, so the viewport already has the new scroll height.
  useEffect(() => {
    if (skipFollowRef.current) {
      skipFollowRef.current = false;
      return;
    }
    if (!followRef.current || entryCount === 0) return;
    const viewport = viewportRef.current;
    if (viewport === null) return;
    viewport.scrollTop = viewport.scrollHeight;
  }, [entryCount]);

  const entries = state.kind === "ready" ? state.entries : EMPTY_ENTRIES;
  const turns = useMemo(
    () => (state.kind === "ready" ? groupTurns(state.entries, state.turnsBefore) : []),
    [state],
  );
  const names = useMemo(() => toolCallNames(entries), [entries]);

  const jumpTo = useCallback((key: number) => {
    setActiveTurn(key);
    document.getElementById(`trajectory-turn-${key}`)?.scrollIntoView({ block: "start", behavior: "smooth" });
  }, []);

  let body: ReactNode;
  if (session === null) {
    body = <TrajectoryNotice>还没有会话 — 先在对话页发一条消息。</TrajectoryNotice>;
  } else if (state.kind === "loading") {
    body = <TrajectoryNotice>正在读取会话日志…</TrajectoryNotice>;
  } else if (state.kind === "error") {
    body = (
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 px-6">
        <p role="alert" className="max-w-100 text-body-sm text-danger-ink">
          {state.message}
        </p>
        <Button variant="secondary" size="sm" onClick={load}>
          重试
        </Button>
      </div>
    );
  } else if (state.entries.length === 0) {
    body = <TrajectoryNotice>这个会话还没有写入任何日志行。</TrajectoryNotice>;
  } else {
    body = (
      <div className="flex min-h-0 flex-1">
        {railOpen && (
          <aside aria-label="轮次索引" className="flex w-56 shrink-0 flex-col bg-surface">
            <ScrollArea className="min-h-0 flex-1" viewportClassName="px-1 py-2">
              <List>
                {turns.map((turn) => (
                  <ListItem
                    key={turn.key}
                    selected={activeTurn === turn.key}
                    onSelect={() => jumpTo(turn.key)}
                    className="gap-2 px-2 py-1"
                  >
                    <span className="shrink-0 font-utility text-meta text-accent">
                      {turn.ordinal > 0 ? `T${turn.ordinal}` : "开场"}
                    </span>
                    <span className="min-w-0 flex-1 truncate text-caption text-muted">
                      {turn.preview || "…"}
                    </span>
                    <span className="shrink-0 font-utility text-meta text-muted">{turn.entries.length}</span>
                  </ListItem>
                ))}
              </List>
            </ScrollArea>
          </aside>
        )}
        <section className="flex min-h-0 min-w-0 flex-1 flex-col">
          <ScrollArea
            className="min-h-0 flex-1"
            viewportClassName="py-2"
            viewportRef={viewportRef}
            viewportProps={{ onScroll: handleViewportScroll }}
          >
            <div className="mx-auto flex w-full max-w-190 flex-col">
              {state.from > 0 && (
                <div className="px-3 pb-2">
                  <Button variant="secondary" size="xs" onClick={loadOlder} disabled={olderLoading}>
                    {olderLoading ? "读取中…" : `加载更早（前面还有 ${state.from} 行）`}
                  </Button>
                </div>
              )}
              {turns.map((turn) => (
                <TurnBlock key={turn.key} turn={turn} names={names} />
              ))}
            </div>
          </ScrollArea>
        </section>
      </div>
    );
  }

  return (
    <main aria-label="会话轨迹" className="relative flex min-h-0 min-w-0 flex-1 flex-col">
      <header data-tauri-drag-region className="flex h-12 shrink-0 items-center select-none">
        {!sidebarCollapsed && (
          <div data-tauri-drag-region className="flex w-full min-w-0 items-center gap-3 px-3">
            <span data-tauri-drag-region className="min-w-0 truncate text-body-sm text-ink">
              {sessionTitle}
            </span>
            {viewTabs}
            {live && <Tag variant="accent">实时</Tag>}
            <span data-tauri-drag-region className="ml-auto shrink-0 truncate text-caption text-muted">
              {state.kind === "ready" && entries.length > 0
                ? `${state.total} 行 · 已加载 ${entries.length}`
                : null}
            </span>
            <Button
              variant="ghost"
              size="icon-xs"
              title="轮次索引栏"
              aria-label="轮次索引栏"
              aria-pressed={railOpen}
              onClick={() => setRailOpen((open) => !open)}
            >
              <PanelLeft size={14} aria-hidden="true" />
            </Button>
            <Button variant="ghost" size="icon-xs" title="重新读取" aria-label="重新读取" onClick={load}>
              <RefreshCw size={14} aria-hidden="true" />
            </Button>
          </div>
        )}
      </header>
      {body}
    </main>
  );
}

/** One turn: the group header plus its rows, anchored so the index rail can jump to it. */
function TurnBlock({ turn, names }: { turn: TrajectoryTurn; names: Map<string, string> }) {
  return (
    <section id={`trajectory-turn-${turn.key}`} className="flex scroll-mt-2 flex-col">
      <div className="flex min-w-0 items-baseline gap-2 px-3 pt-4 pb-1">
        <span className="shrink-0 font-utility text-meta text-accent">
          {turn.ordinal > 0 ? `TURN ${turn.ordinal}` : "开场"}
        </span>
        {turn.userId !== null && (
          <span className="shrink-0 font-utility text-meta text-muted">#{turn.userId}</span>
        )}
        <span className="min-w-0 truncate text-caption text-muted">{turn.preview}</span>
      </div>
      {turn.entries.map((entry) => (
        <TrajectoryRow key={entry.index} entry={entry} names={names} />
      ))}
    </section>
  );
}

/** One raw log line: index column, timeline axis, role tag and the entry's own content. */
function TrajectoryRow({ entry, names }: { entry: TrajectoryEntryWire; names: Map<string, string> }) {
  return (
    <article className="flex gap-3 px-3 py-1">
      <span className="w-10 shrink-0 pt-0.5 text-right font-utility text-meta text-muted">
        {entry.index}
      </span>
      <span aria-hidden="true" className="w-px shrink-0 self-stretch bg-line" />
      <div className="flex min-w-0 flex-1 flex-col gap-1 pt-0.5">
        <div className="flex min-w-0 items-center gap-2">
          <Tag variant={tagVariant(entry)}>{roleLabel(entry)}</Tag>
          {entry.role === "tool" && (
            <span className="min-w-0 truncate font-utility text-meta text-muted">
              {names.get(entry.tool_call_id) ?? entry.tool_call_id}
            </span>
          )}
          {entry.role === "assistant" && entry.tool_calls.length > 0 && (
            <span className="shrink-0 font-utility text-meta text-muted">
              {entry.tool_calls.length} 个 tool call
            </span>
          )}
        </div>
        <EntryBody entry={entry} />
      </div>
    </article>
  );
}

function tagVariant(entry: TrajectoryEntryWire): "default" | "muted" | "accent" {
  switch (entry.role) {
    case "user":
      return "accent";
    case "assistant":
      return "default";
    default:
      return "muted";
  }
}

/** The content of one line, per role — reasoning folds, everything else clips at `CLIP_LIMIT`. */
function EntryBody({ entry }: { entry: TrajectoryEntryWire }) {
  switch (entry.role) {
    case "assistant":
      return (
        <>
          {entry.reasoning !== null && entry.reasoning.length > 0 && (
            <ReasoningBlock text={entry.reasoning} />
          )}
          {entry.content !== null && entry.content.length > 0 && (
            <FoldText text={entry.content} className="text-body-sm text-ink" />
          )}
          {entry.tool_calls.map((call) => (
            <ToolCallBlock key={call.id} call={call} />
          ))}
        </>
      );
    case "user":
      return (
        <>
          {entry.content.length > 0 && <FoldText text={entry.content} className="text-body-sm text-ink" />}
          <ImageNote images={entry.images} />
        </>
      );
    case "tool":
      return (
        <>
          {entry.content.length > 0 && (
            <FoldText text={entry.content} className="font-utility text-meta text-muted" />
          )}
          <ImageNote images={entry.images} />
        </>
      );
    case "context_summary":
      return <FoldText text={entry.content} className="text-body-sm text-muted" />;
    default:
      return <FoldText text={entry.content} className="text-body-sm text-muted" />;
  }
}

function ImageNote({ images }: { images: number }) {
  if (images === 0) return null;
  return <span className="font-utility text-meta text-muted">[图片 ×{images}]</span>;
}

/** Reasoning content — collapsed to one line by default (a single block can be 50k chars). */
function ReasoningBlock({ text }: { text: string }) {
  const chars = Array.from(text).length;
  return (
    <TextDisclosure
      label={`reasoning · ${chars} 字`}
      trailing={
        <span className="min-w-0 truncate text-caption text-muted">{clip(firstLine(text), 48)}</span>
      }
      triggerClassName="max-w-full"
      contentClassName="mt-1"
    >
      <FoldText text={text} className="pl-3 text-caption text-muted" />
    </TextDisclosure>
  );
}

/** One tool call recorded on an assistant line: the name plus its raw JSON arguments. */
function ToolCallBlock({ call }: { call: TrajectoryToolCallWire }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <span className="font-utility text-meta text-accent">↳ {call.name}</span>
      {call.arguments.length > 0 && (
        <FoldText text={call.arguments} className="font-utility text-meta text-muted" />
      )}
    </div>
  );
}

/**
 * Plain text that clips at `CLIP_LIMIT` characters and offers「展开全部」. The full text only
 * enters the DOM once the user asks for it — that is what keeps a 50k-char reasoning block or a
 * 1MB tool result from stalling the page.
 */
function FoldText({ text, className }: { text: string; className?: string }) {
  const [open, setOpen] = useState(false);
  const chars = Array.from(text).length;
  const long = chars > CLIP_LIMIT;
  const shown = long && !open ? clip(text, CLIP_LIMIT) : text;
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <p className={cn("whitespace-pre-wrap break-words", className)}>{shown}</p>
      {long && (
        <div>
          <Button
            variant="ghost"
            size="xs"
            onClick={() => setOpen((value) => !value)}
            className="text-caption text-muted"
          >
            {open ? "收起" : `展开全部（${chars} 字）`}
          </Button>
        </div>
      )}
    </div>
  );
}

function TrajectoryNotice({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-0 flex-1 items-center justify-center px-6">
      <p className="max-w-100 text-body-sm text-muted">{children}</p>
    </div>
  );
}
