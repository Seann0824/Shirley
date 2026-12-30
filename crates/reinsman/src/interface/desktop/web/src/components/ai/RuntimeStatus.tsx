import { Clock, X } from "lucide-react";
import { cn } from "@/ui/utils";
import { stripTokens } from "@/lib/file-mentions/editor-dom";
import type { PendingTurn } from "@/lib/session-view";
import type { StateSnapshotWire } from "@/types/wire";
import { Button } from "@/ui/button";

/**
 * Content-free runtime-status pill (P2): derived purely from the `status://event` stream.
 *
 * Unlike the render stream (which only fires on an `AgentEvent`), the status channel ticks
 * every second even while the model is streaming or a tool is running — so it can tell
 * "long generation" apart from "actually stuck". It carries no prompt / output / tool args.
 *
 * `Worked for Ns` is derived from the backend's `seconds_since_turn_start`; the stall hint
 * from `seconds_since_progress` (last *real* progress: a completed model or tool call).
 */
/** Tone for the status pill: stale / unreachable reads as danger, a stall as warning. */
function statusTone(status: StateSnapshotWire | null, stalled: boolean): string {
  if (!status) return "text-muted";
  if (status.stale || status.liveness === "unreachable") return "text-danger-ink";
  if (stalled) return "text-warn-ink";
  return "text-muted";
}

/** Human label for the pill; `null` when there is nothing live to report. */
function statusLabel(status: StateSnapshotWire | null): string | null {
  if (!status || status.liveness === "idle") return null;
  if (status.stale) return "stale · last known state";
  if (status.liveness === "unreachable") return "connection lost";
  if (status.liveness === "stalled") {
    return `stalled · no progress for ${status.seconds_since_progress ?? 0}s`;
  }
  if (status.health === "compacting") return "compacting context";
  if (status.health === "retrying") return "retrying";
  if (status.health === "slow_tool") {
    return `slow tool${status.health_detail ? ` · ${status.health_detail}` : ""}`;
  }
  if (status.activity === "tool_call") return "running tool";
  if (status.activity === "model_call") return "thinking";
  return "working";
}

export function StatusPill({
  status,
  compressing,
  contextUsage,
}: {
  status: StateSnapshotWire | null;
  compressing: boolean;
  contextUsage: { used: number; limit: number } | null;
}) {
  const percent =
    contextUsage && contextUsage.limit > 0
      ? Math.round((contextUsage.used / contextUsage.limit) * 100)
      : null;
  const idle = !status || status.liveness === "idle";
  // Nothing to show at all: no live status, no compression, no context usage.
  if (idle && !compressing && percent === null) return null;

  const seconds = status?.seconds_since_turn_start ?? null;
  const stalled = status ? status.liveness === "stalled" || status.liveness === "unreachable" : false;
  const tone = statusTone(status, stalled);
  const label = statusLabel(status);
  return (
    <div className={cn("mx-6 mb-1 flex items-center gap-2 text-caption", tone)} role="status" aria-live="polite">
      {label && <span>{label}</span>}
      {percent !== null && (
        <span className="font-utility">Context {percent}%</span>
      )}
      {/* The elapsed counter belongs to a live turn: the backend clears the turn clock on
          finish / error, and this guard keeps it from surviving on a stale snapshot. A
          just-started turn has nothing to report yet, so 0s is skipped rather than shown. */}
      {seconds !== null && seconds > 0 && !stalled && !idle && (
        <span className="font-utility">· worked for {seconds}s</span>
      )}
    </div>
  );
}

/**
 * Pending queue: messages the user submitted early while a turn was running, queued to
 * send automatically once the previous turn ends.
 *
 * Only appears when the foreground session has queued items; shows each body (with chip
 * placeholders stripped) and allows removal. Send order = enqueue order (first
 * submitted, first sent).
 */
export function PendingQueue({ turns, onRemove }: { turns: PendingTurn[]; onRemove: (id: string) => void }) {
  if (turns.length === 0) return null;
  return (
    <div className="mx-3 mb-1 rounded-card border border-line bg-surface px-3 py-2 shadow-card">
      <div className="mb-1 flex items-center gap-1.5 text-caption text-muted">
        <Clock className="size-3.5" aria-hidden="true" />
        Pending · {turns.length}
      </div>
      <ul className="flex flex-col gap-1">
        {turns.map((turn) => (
          <li key={turn.id} className="flex items-start gap-2 text-body-sm text-ink">
            <span className="min-w-0 flex-1 truncate">{stripTokens(turn.display)}</span>
            <Button variant="ghost" size="xs" type="button"
              aria-label="Remove this pending message"
              className="mt-0.5 shrink-0 rounded-control p-0.5 text-muted transition-colors hover:bg-selected hover:text-ink"
              onClick={() => onRemove(turn.id)}>
              <X className="size-3.5" />
            </Button>
          </li>
        ))}
      </ul>
    </div>
  );
}
