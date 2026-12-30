import { cn } from "@/ui/utils";

/**
 * Conversation-history loading skeleton.
 *
 * When switching / opening a session, the history snapshot needs one `agent_subscribe`
 * round-trip; rather than letting the UI "stick on the old session" or "flash blank"
 * during that time, render a screen of placeholder skeleton first — the user immediately
 * sees the feedback that "the session I clicked is already loading" (respond to the
 * interaction first, fill in content after).
 *
 * The shape deliberately mirrors a real conversation: one right-aligned user bubble + two
 * left-aligned assistant replies (several text lines), to avoid a big layout jump
 * once loading completes. There is no avatar placeholder: the transcript renders no avatar.
 */
const SKELETON_LINES = ["78%", "92%", "60%", "84%"];
const SKELETON_ROWS = [
  { key: "skeleton-row-0", lines: SKELETON_LINES },
  { key: "skeleton-row-1", lines: SKELETON_LINES },
];

export function AiConversationSkeleton({ className }: { className?: string }) {
  return (
    <div
      className={cn("flex flex-col gap-6 px-6 py-6", className)}
      aria-busy="true"
      aria-label="Loading message history"
    >
      {/* User message (right-aligned bubble) */}
      <div className="flex justify-end">
        <div className="h-9 w-2/5 animate-pulse-soft rounded-card bg-shimmer" />
      </div>
      {/* Assistant reply (left-aligned: multi-line text) */}
      {SKELETON_ROWS.map((row) => (
        <div key={row.key} className="flex flex-col gap-3">
          <div className="flex flex-col gap-2.5">
            {row.lines.map((width) => (
              <div
                key={width}
                className="h-3.5 animate-pulse-soft rounded-full bg-shimmer"
                style={{ width }}
              />
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}
