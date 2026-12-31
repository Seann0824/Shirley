import type { TrajectoryEntryWire } from "@/types/wire";

/**
 * Pure view-model helpers for the session trajectory page.
 *
 * The raw log has no timestamps — line order (`index`) is the only time axis — so everything
 * here is built on the ordered entry list: turn grouping (one user message plus everything up
 * to the next one), one-line previews for the index rail, and the clipping used to keep a
 * 50k-char reasoning block out of the DOM until the user asks for it.
 */

/** How much text a collapsed row shows before offering「展开全部」. */
export const CLIP_LIMIT = 1200;

/** One turn: a user message plus everything up to the next user message. */
export type TrajectoryTurn = {
  /** Anchor key — the index of the turn's first entry (unique within a log). */
  key: number;
  /** 1-based turn number across the whole log; 0 for lines before the first user message. */
  ordinal: number;
  /** Log index of the turn's user message (`null` for the leading block). */
  userId: number | null;
  /** One-line preview shown in the index rail and the turn header. */
  preview: string;
  entries: TrajectoryEntryWire[];
};

/** First non-empty line, trimmed — the "one-line summary" everywhere. */
export function firstLine(text: string): string {
  const line = text.split("\n").find((part) => part.trim().length > 0);
  return (line ?? "").trim();
}

/** Clip `text` to `limit` characters, on a code-point boundary (never splits an emoji). */
export function clip(text: string, limit: number): string {
  const chars = Array.from(text);
  if (chars.length <= limit) return text;
  return `${chars.slice(0, limit).join("")}…`;
}

/** A short human label for a role — used by tags and the index rail. */
export function roleLabel(entry: TrajectoryEntryWire): string {
  switch (entry.role) {
    case "context_summary":
      return "summary";
    default:
      return entry.role;
  }
}

/** Content text of an entry regardless of role (empty for a tool-call-only assistant line). */
export function entryText(entry: TrajectoryEntryWire): string {
  switch (entry.role) {
    case "assistant": {
      if (entry.content) return entry.content;
      if (entry.reasoning) return entry.reasoning;
      return entry.tool_calls.map((call) => call.name).join(", ");
    }
    default:
      return entry.content;
  }
}

/** One-line preview of an entry for the turn header / rail. */
export function entryPreview(entry: TrajectoryEntryWire): string {
  const text = firstLine(entryText(entry));
  if (text.length > 0) return clip(text, 60);
  if (entry.role === "user" || entry.role === "tool") {
    return entry.images > 0 ? `[图片 ×${entry.images}]` : "";
  }
  return "";
}

/** tool_call_id -> tool name, so a `tool` result line can name the call it answers. */
export function toolCallNames(entries: TrajectoryEntryWire[]): Map<string, string> {
  const names = new Map<string, string>();
  for (const entry of entries) {
    if (entry.role !== "assistant") continue;
    for (const call of entry.tool_calls) names.set(call.id, call.name);
  }
  return names;
}

/**
 * Group an ordered window of entries into turns. `turnsBefore` is the number of user messages
 * before the window (from `TrajectoryWindowWire.turns_before`) so the ordinal stays exact even
 * when only a tail window has been paged in.
 */
export function groupTurns(entries: TrajectoryEntryWire[], turnsBefore: number): TrajectoryTurn[] {
  const turns: TrajectoryTurn[] = [];
  let ordinal = turnsBefore;
  for (const entry of entries) {
    const last = turns.at(-1);
    const startsTurn = entry.role === "user" || last === undefined;
    if (!startsTurn) {
      last.entries.push(entry);
      continue;
    }
    if (entry.role === "user") ordinal += 1;
    turns.push({
      key: entry.index,
      ordinal: entry.role === "user" ? ordinal : Math.max(ordinal, 0),
      userId: entry.role === "user" ? entry.index : null,
      preview: entryPreview(entry),
      entries: [entry],
    });
  }
  return turns;
}

/** Merge a freshly tailed window onto the entries already held, deduped by index. */
export function appendEntries(
  current: TrajectoryEntryWire[],
  incoming: TrajectoryEntryWire[],
): TrajectoryEntryWire[] {
  const seen = new Set(current.map((entry) => entry.index));
  return [...current, ...incoming.filter((entry) => !seen.has(entry.index))];
}

/** Merge a newly paged-in older window in front of the entries already held, deduped by index. */
export function prependEntries(
  older: TrajectoryEntryWire[],
  current: TrajectoryEntryWire[],
): TrajectoryEntryWire[] {
  const seen = new Set(older.map((entry) => entry.index));
  return [...older, ...current.filter((entry) => !seen.has(entry.index))];
}
