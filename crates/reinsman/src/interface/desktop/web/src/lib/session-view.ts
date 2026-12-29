import type { AiTranscriptMessage } from "@/components/ai/AiConversationTranscript";
import type { FileReference } from "@/lib/file-mentions/types";
import type { AiSegment } from "@/types/ai";
import type { TaskViewWire, UsageWire } from "@/types/wire";

/**
 * UI mode: Chat (no associated project) / Work (switchable associated project). **Derived
 * from the foreground project**; not persisted separately.
 */
export type AppMode = "chat" | "work";

/**
 * A "pending" message: submitted early by the user while a turn is running, queued to
 * send automatically once the previous turn ends.
 *
 * Corresponds one-to-one with `dispatchTurn`'s params (`display` for echo, `text` sent
 * to the model, `refs` / `sendPaths` for `@` references). Stored per session in
 * `SessionView.pending`; not lost when switching away and back.
 */
export type PendingTurn = {
  id: string;
  project: string;
  session: string;
  text: string;
  display: string;
  refs: FileReference[];
  sendPaths: string[];
  /** Pasted images as `data:` URLs (routed to `agent_send`'s `images` channel). */
  images: string[];
};

/**
 * View state for a single session (transcript + per-turn segments + busy / error).
 *
 * Multi-project multi-session: events are tagged with `project` + `session`; each
 * session holds its own view; the current session renders while background sessions keep
 * accumulating (context is not lost when switching away). Switching sessions = changing
 * which view renders + which event stream is subscribed. The view key is
 * `project::session` — session names are unique only within a project, so they collide
 * across projects.
 */
export type SessionView = {
  messages: AiTranscriptMessage[];
  turnSegments: Record<string, AiSegment[]>;
  busy: boolean;
  retryStatus: string | null;
  error: string;
  /** History snapshot not yet arrived: render optimistically, showing a skeleton. */
  loading: boolean;
  /** Task-ledger snapshot (`null` = empty ledger / no ledger). Drives the task card and status line. */
  todo: TaskViewWire | null;
  /** Compressing context (`compression_started` -> `compression_finished`). */
  compressing: boolean;
  /** Context usage (used / limit tokens), from the `context_usage` event. */
  contextUsage: { used: number; limit: number } | null;
  /** Most recently reported usage, from the `usage` event. */
  usage: UsageWire | null;
  /** Pending queue: messages the user submitted early while busy, sent automatically in order once the previous turn ends. */
  pending: PendingTurn[];
};

export function emptyView(): SessionView {
  return {
    messages: [],
    turnSegments: {},
    busy: false,
    retryStatus: null,
    error: "",
    loading: false,
    todo: null,
    compressing: false,
    contextUsage: null,
    usage: null,
    pending: [],
  };
}

/** View key: unique across projects. */
export const viewKey = (project: string, session: string) => `${project}::${session}`;
