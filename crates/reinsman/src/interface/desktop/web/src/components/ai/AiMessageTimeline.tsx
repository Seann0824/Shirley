import { Fragment, type Key, type ReactNode } from "react";
import { AiMarkdown } from "@/components/ai/AiMarkdown";

export type AiMessageTimelineItem = {
  key: Key;
  contentOffset?: number | null;
  content: ReactNode;
};

export function findTurnUserMessage<T extends { role: "user" | "assistant" }>(
  messages: readonly T[],
  messageIndex: number,
) {
  for (let index = messageIndex - 1; index >= 0; index -= 1) {
    if (messages[index].role === "user") return messages[index];
  }
  return undefined;
}

/** Offset convention shared with the timeline: length is counted by **code point**
 *  (`Array.from` iterates code points) to avoid emoji / surrogate pairs being counted as
 *  two UTF-16 units and causing misalignment. */
export function codePointLength(content: string) {
  return Array.from(content).length;
}

export function normalizedOffset(offset: number | null | undefined, contentLength: number) {
  if (typeof offset !== "number" || !Number.isFinite(offset)) return 0;
  return Math.min(Math.max(Math.trunc(offset), 0), contentLength);
}

export function AiMessageTimeline({
  content,
  streaming,
  items,
  renderText,
}: {
  content: string;
  streaming: boolean;
  items: AiMessageTimelineItem[];
  renderText?: (content: string, streaming: boolean) => ReactNode;
}) {
  const characters = Array.from(content);
  const groups = new Map<number, AiMessageTimelineItem[]>();
  for (const item of items) {
    const offset = normalizedOffset(item.contentOffset, characters.length);
    groups.set(offset, [...(groups.get(offset) || []), item]);
  }
  const offsets = [...groups.keys()].toSorted((left, right) => left - right);
  const renderChunk =
    renderText ||
    ((chunk: string, chunkStreaming: boolean) => (
      <AiMarkdown content={chunk} streaming={chunkStreaming} />
    ));
  const segments = offsets.map((offset, index) => ({
    offset,
    chunk: characters.slice(index === 0 ? 0 : offsets[index - 1], offset).join(""),
  }));
  const consumed = offsets.length > 0 ? offsets[offsets.length - 1] : 0;

  return (
    <div className="flex min-w-0 flex-col gap-3" data-ai-message-timeline>
      {segments.map(({ offset, chunk }) => (
        <Fragment key={`offset:${offset}`}>
          {chunk && renderChunk(chunk, false)}
          {groups.get(offset)?.map((item) => (
            <Fragment key={item.key}>{item.content}</Fragment>
          ))}
        </Fragment>
      ))}
      {characters.length > consumed && renderChunk(characters.slice(consumed).join(""), streaming)}
      {!content && items.length === 0 && streaming && (
        <span className="shimmer">Working...</span>
      )}
    </div>
  );
}
