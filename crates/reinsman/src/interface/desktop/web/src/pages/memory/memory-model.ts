import type { MemoryEntry } from "@/lib/bridge";

/** The curator's four memory sections, in list-filter order. */
export const MEMORY_TYPES: readonly MemoryEntry["entry_type"][] = [
  "preference",
  "fact",
  "event",
  "procedure",
];

export type MemoryTypeFilter = "all" | MemoryEntry["entry_type"];

export const TYPE_LABEL: Record<MemoryEntry["entry_type"], string> = {
  preference: "偏好",
  fact: "事实",
  event: "事件",
  procedure: "流程",
};

export const STATUS_LABEL: Record<MemoryEntry["status"], string> = {
  active: "生效",
  superseded: "已替代",
  unconfirmed: "未确认",
};

/** Tag variant per status: active is the live accent step, superseded recedes, unconfirmed warns. */
export const STATUS_TAG_VARIANT: Record<
  MemoryEntry["status"],
  "accent" | "muted" | "danger"
> = {
  active: "accent",
  superseded: "muted",
  unconfirmed: "danger",
};

export const CONFIDENCE_LABEL: Record<MemoryEntry["confidence"], string> = {
  high: "高置信",
  medium: "中置信",
  low: "低置信",
};

export const DOMAIN_LABEL: Record<MemoryEntry["domain"], string> = {
  personal: "个人",
  project: "项目",
};

export type MemoryFilter = {
  query: string;
  type: MemoryTypeFilter;
  /** Superseded entries are hidden by default; they only show when this is on. */
  showSuperseded: boolean;
};

export const EMPTY_FILTER: MemoryFilter = {
  query: "",
  type: "all",
  showSuperseded: false,
};

/** ISO timestamp → local `YYYY-MM-DD` (the raw string is kept when unparseable). */
export function formatMemoryDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

/** One-line excerpt of a markdown body for the list row. */
export function excerpt(body: string, max = 120): string {
  const flat = body
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/[#>*`_-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return flat.length > max ? `${flat.slice(0, max)}…` : flat;
}

function haystack(entry: MemoryEntry): string {
  return [
    entry.id,
    entry.subject,
    entry.body,
    entry.scope ?? "",
    entry.source.join(" "),
    entry.path,
  ]
    .join("\n")
    .toLowerCase();
}

/** Filter (type / superseded / full-text) then newest first. */
export function filterMemoryEntries(
  entries: MemoryEntry[],
  filter: MemoryFilter,
): MemoryEntry[] {
  const query = filter.query.trim().toLowerCase();
  const rows = entries.filter((entry) => {
    if (!filter.showSuperseded && entry.status === "superseded") return false;
    if (filter.type !== "all" && entry.entry_type !== filter.type) return false;
    if (!query) return true;
    return haystack(entry).includes(query);
  });
  return rows.toSorted((a, b) => {
    if (a.created_at !== b.created_at) return a.created_at < b.created_at ? 1 : -1;
    return a.id < b.id ? 1 : -1;
  });
}

export type MemoryIndex = {
  byId: Map<string, MemoryEntry>;
  /** New entry id → the older ids that supersede it (`entry.supersedes`). */
  supersededBy: Map<string, string[]>;
};

/** Build lookup tables for direct selection and the version chain links. */
export function indexMemoryEntries(entries: MemoryEntry[]): MemoryIndex {
  const byId = new Map<string, MemoryEntry>();
  const supersededBy = new Map<string, string[]>();
  for (const entry of entries) {
    byId.set(entry.id, entry);
    const target = entry.supersedes;
    if (target) {
      const list = supersededBy.get(target) ?? [];
      list.push(entry.id);
      supersededBy.set(target, list);
    }
  }
  return { byId, supersededBy };
}
