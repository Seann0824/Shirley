import { useMemo } from "react";
import { Search } from "lucide-react";
import { Button } from "@/ui/button";
import { Checkbox } from "@/ui/checkbox";
import { Input } from "@/ui/input";
import { List, ListItem } from "@/ui/list";
import { ScrollArea } from "@/ui/scroll-area";
import { Tag } from "@/ui/tag";
import { cn } from "@/ui/utils";
import type { MemoryEntry } from "@/lib/bridge";
import {
  formatMemoryDate,
  excerpt,
  MEMORY_TYPES,
  TYPE_LABEL,
  type MemoryFilter,
  type MemoryTypeFilter,
} from "./memory-model";

/**
 * The left column of the memory page: filter controls over a plain list.
 *
 * Rows carry no borders and no reserved action space — the selected row is the
 * `bg-selected` step, hover is `bg-quiet`; the column sits on `bg-surface` while the
 * detail pane stays on `bg-canvas`, so the seam is the colour step alone.
 */
export function MemoryList({
  entries,
  filter,
  selectedId,
  onFilterChange,
  onSelect,
}: {
  entries: MemoryEntry[];
  filter: MemoryFilter;
  selectedId: string | null;
  onFilterChange: (next: MemoryFilter) => void;
  onSelect: (id: string) => void;
}) {
  const typeOptions = useMemo<{ value: MemoryTypeFilter; label: string }[]>(
    () => [
      { value: "all", label: "全部" },
      ...MEMORY_TYPES.map((type) => ({ value: type, label: TYPE_LABEL[type] })),
    ],
    [],
  );

  return (
    <aside aria-label="Memory entries" className="flex w-80 min-w-0 shrink-0 flex-col bg-surface">
      <div className="flex shrink-0 flex-col gap-2 px-3 pb-2 pt-1">
        <div className="relative flex items-center">
          <Search className="pointer-events-none absolute left-3 size-4 text-muted" />
          <Input
            value={filter.query}
            onChange={(event) => onFilterChange({ ...filter, query: event.target.value })}
            placeholder="搜索记忆"
            aria-label="搜索记忆"
            className="pl-8"
          />
        </div>
        <div className="flex flex-wrap items-center gap-1">
          {typeOptions.map((option) => {
            const active = filter.type === option.value;
            return (
              <Button
                key={option.value}
                variant="ghost"
                size="xs"
                type="button"
                aria-pressed={active}
                onClick={() => onFilterChange({ ...filter, type: option.value })}
                className={cn(active && "bg-selected text-ink")}
              >
                {option.label}
              </Button>
            );
          })}
        </div>
        <div className="flex items-center justify-between gap-2">
          <Checkbox
            checked={filter.showSuperseded}
            onChange={(next) => onFilterChange({ ...filter, showSuperseded: next })}
          >
            含已替代
          </Checkbox>
          <span className="text-caption text-muted">{entries.length} 条</span>
        </div>
      </div>
      <ScrollArea className="min-h-0 flex-1">
        <List className="px-2 pb-4">
          {entries.map((entry) => (
            <MemoryRow
              key={entry.id}
              entry={entry}
              active={entry.id === selectedId}
              onSelect={onSelect}
            />
          ))}
        </List>
      </ScrollArea>
    </aside>
  );
}

function MemoryRow({
  entry,
  active,
  onSelect,
}: {
  entry: MemoryEntry;
  active: boolean;
  onSelect: (id: string) => void;
}) {
  const dimmed = entry.status === "superseded";
  return (
    <ListItem
      selected={active}
      onSelect={() => onSelect(entry.id)}
      className={cn(
        "flex-col items-start justify-start gap-1 whitespace-normal font-normal",
        dimmed && "opacity-45",
      )}
    >
      <span className="line-clamp-2 text-body-sm text-ink">{entry.subject}</span>
      <span className="line-clamp-2 text-caption text-muted">{excerpt(entry.body)}</span>
      <span className="flex flex-wrap items-center gap-1">
        <Tag>{TYPE_LABEL[entry.entry_type]}</Tag>
        {dimmed && <Tag variant="muted">已替代</Tag>}
        <span className="text-meta text-muted">{formatMemoryDate(entry.created_at)}</span>
      </span>
    </ListItem>
  );
}
