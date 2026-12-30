import { ArrowLeft, ArrowRight } from "lucide-react";
import { AiMarkdown } from "@/components/ai/AiMarkdown";
import { Button } from "@/ui/button";
import { List, ListItem } from "@/ui/list";
import { ScrollArea } from "@/ui/scroll-area";
import { Tag } from "@/ui/tag";
import type { MemoryEntry } from "@/lib/bridge";
import {
  CONFIDENCE_LABEL,
  DOMAIN_LABEL,
  formatMemoryDate,
  STATUS_LABEL,
  STATUS_TAG_VARIANT,
  TYPE_LABEL,
  type MemoryIndex,
} from "./memory-model";

/**
 * The right column of the memory page: one entry in full, on the canvas surface.
 *
 * Read-only by design (P0): the body is rendered as markdown, the metadata is a plain
 * two-column definition list, and the only interactive affordance is jumping along the
 * version chain (`supersedes` backwards, `supersededBy` forwards).
 */
export function MemoryDetail({
  entry,
  index,
  onJump,
}: {
  entry: MemoryEntry;
  index: MemoryIndex;
  onJump: (id: string) => void;
}) {
  const previous = entry.supersedes ? index.byId.get(entry.supersedes) : undefined;
  const nextIds = index.supersededBy.get(entry.id) ?? [];
  const hasChain = Boolean(previous) || nextIds.length > 0;
  const statusVariant = STATUS_TAG_VARIANT[entry.status];

  return (
    <ScrollArea className="min-h-0 flex-1">
      <article className="mx-auto flex w-full max-w-190 flex-col gap-4 px-6 py-4">
        <header className="flex flex-col gap-2">
          <div className="flex flex-wrap items-center gap-1">
            <Tag>{TYPE_LABEL[entry.entry_type]}</Tag>
            <Tag variant={statusVariant}>{STATUS_LABEL[entry.status]}</Tag>
            <Tag>{CONFIDENCE_LABEL[entry.confidence]}</Tag>
            <Tag variant="muted">{DOMAIN_LABEL[entry.domain]}</Tag>
          </div>
          <h2 className="text-body font-medium text-ink">{entry.subject}</h2>
        </header>

        {hasChain && (
          <div className="flex flex-col gap-1">
            <span className="text-label text-muted">版本链</span>
            <div className="flex flex-wrap items-center gap-1">
              {previous && (
                <Button
                  variant="ghost"
                  size="xs"
                  type="button"
                  onClick={() => onJump(previous.id)}
                  className="max-w-full justify-start gap-1 text-muted hover:text-ink"
                >
                  <ArrowLeft className="size-3.5 shrink-0" />
                  <span className="truncate">替代了 {previous.id}</span>
                </Button>
              )}
              {nextIds.map((id) => (
                <Button
                  key={id}
                  variant="ghost"
                  size="xs"
                  type="button"
                  onClick={() => onJump(id)}
                  className="max-w-full justify-start gap-1 text-muted hover:text-ink"
                >
                  <span className="truncate">被 {id} 替代</span>
                  <ArrowRight className="size-3.5 shrink-0" />
                </Button>
              ))}
            </div>
          </div>
        )}

        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-caption">
          <MetaRow label="ID" value={entry.id} mono />
          <MetaRow label="创建" value={formatMemoryDate(entry.created_at)} />
          {entry.valid_from && <MetaRow label="生效" value={formatMemoryDate(entry.valid_from)} />}
          {entry.scope && <MetaRow label="范围" value={entry.scope} />}
          {entry.usage_count !== null && <MetaRow label="使用" value={`${entry.usage_count} 次`} />}
          <MetaRow label="路径" value={entry.path} mono />
        </dl>

        <div className="text-body-sm text-ink">
          <AiMarkdown content={entry.body} streaming={false} />
        </div>

        {entry.source.length > 0 && (
          <div className="flex flex-col gap-1">
            <span className="text-label text-muted">来源</span>
            <List>
              {entry.source.map((source) => (
                <ListItem key={source} className="break-all font-utility text-caption text-muted">
                  {source}
                </ListItem>
              ))}
            </List>
          </div>
        )}
      </article>
    </ScrollArea>
  );
}

function MetaRow({ label, value, mono = false }: { label: string; value: string; mono?: boolean }) {
  return (
    <>
      <dt className="text-muted">{label}</dt>
      <dd className={mono ? "break-all font-utility text-muted" : "text-ink"}>{value}</dd>
    </>
  );
}
