import { AlertCircle, File, Folder, Loader2, RefreshCw, Search } from "lucide-react";
import { useEffect, useRef } from "react";
import { ScrollArea } from "@/ui/scroll-area";
import { cn } from "@/ui/utils";
import type { FileReference } from "./types";
import { Button } from "@/ui/button";
import { Input } from "@/ui/input";

/**
 * `@` reference candidate popover. Migrated from shiwen's EntityMentionPopover, stripping
 * shiwen-specific logic such as OCR / deleting material / grouping
 * (article/space/document...), keeping only "a search box + a column of file/dir results +
 * keyboard selection".
 */
export function FileMentionPopover({
  open,
  query,
  results,
  loading,
  error,
  selectedIndex,
  onSelect,
  onQueryChange,
  onKeyDown,
  onRetry,
  showSearch = true,
}: {
  open: boolean;
  query: string;
  results: FileReference[];
  loading: boolean;
  error: string | null;
  selectedIndex: number;
  onSelect: (result: FileReference) => void;
  onQueryChange?: (query: string) => void;
  onKeyDown?: (event: React.KeyboardEvent<HTMLInputElement>) => boolean;
  onRetry: () => void;
  /** Whether to render the built-in search box. For inline references in the rich input, the query is carried by the editor, so pass false here. */
  showSearch?: boolean;
}) {
  const viewportRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open || results.length === 0 || selectedIndex < 0) return;
    const viewport = viewportRef.current;
    const selected = viewport?.querySelector<HTMLElement>('[aria-selected="true"]');
    if (!viewport || !selected) return;
    const viewportRect = viewport.getBoundingClientRect();
    const selectedRect = selected.getBoundingClientRect();
    if (selectedRect.top < viewportRect.top) {
      viewport.scrollTop += selectedRect.top - viewportRect.top;
    } else if (selectedRect.bottom > viewportRect.bottom) {
      viewport.scrollTop += selectedRect.bottom - viewportRect.bottom;
    }
  }, [open, results, selectedIndex]);

  if (!open) return null;

  const showEmpty = !loading && !error && results.length === 0;

  return (
    <div
      role="listbox"
      aria-label="Reference workspace files"
      className="z-50 w-full min-w-0 overflow-hidden rounded-card border border-line bg-surface shadow-overlay"
      data-file-mention-popover
    >
      {showSearch && (
        <div className="flex items-center gap-2 border-b border-line px-3 py-2">
          <Search className="size-3.5 shrink-0 text-muted" />
          <Input
            value={query}
            onChange={(event) => onQueryChange?.(event.target.value)}
            placeholder="Search workspace files..."
            className="h-6 w-full border-transparent bg-transparent px-0 shadow-none"
            aria-label="Search files to reference"
            onKeyDown={(event) => {
              if (event.key === "Enter") event.preventDefault();
              event.stopPropagation();
              onKeyDown?.(event);
            }}
          />
        </div>
      )}
      <ScrollArea
        type="scroll"
        viewportRef={viewportRef}
        viewportClassName="max-h-[min(16rem,45dvh)] overscroll-contain"
      >
        <div className="py-1">
          {loading && (
            <div className="flex items-center gap-2 px-3 py-2 text-body-sm text-muted">
              <Loader2 className="size-3.5 animate-spin-soft" />
              Searching...
            </div>
          )}
          {error && (
            <div className="flex flex-col gap-2 px-3 py-2">
              <div className="flex items-center gap-1.5 text-body-sm text-danger-ink">
                <AlertCircle className="size-3.5" />
                {error}
              </div>
              <Button variant="ghost" size="xs" type="button"
                onClick={onRetry}
                className="flex w-fit items-center gap-1 rounded-micro bg-quiet px-2 py-1 text-label text-ink hover:bg-overlay">
                <RefreshCw className="size-3" />
                Click to retry
              </Button>
            </div>
          )}
          {showEmpty && (
            <div className="px-3 py-2 text-body-sm text-muted">No matching files found</div>
          )}
          {!loading &&
            !error &&
            results.map((item, index) => {
              const isSelected = index === selectedIndex;
              const Icon = item.kind === "dir" ? Folder : File;
              return (
                <Button variant="ghost" size="xs"  key={item.path}
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => onSelect(item)}
                  title={item.path}
                  className={cn("h-auto min-h-0 justify-start whitespace-normal active:scale-100", 
                    "flex w-full min-w-0 items-center gap-2 px-row-x py-row-y text-left text-body-sm transition-colors",
                    isSelected ? "bg-selected text-ink" : "text-ink hover:bg-quiet",
                  )}>
                  <Icon className="size-3.5 shrink-0 text-muted" data-icon="inline-start" />
                  <span className="min-w-0 flex-1 truncate">{item.name}</span>
                  <span className="min-w-0 max-w-[55%] shrink-0 truncate text-caption text-muted">
                    {item.path}
                  </span>
                </Button>
              );
            })}
        </div>
      </ScrollArea>
    </div>
  );
}
