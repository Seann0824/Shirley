import type { ReactNode, RefObject } from "react";
import { ScrollArea } from "@/ui/scroll-area";
import { AiConversationTranscript, type AiTranscriptMessage } from "@/components/ai/AiConversationTranscript";
import { AiConversationSkeleton } from "@/components/ai/AiConversationSkeleton";
import { AiConversationMinimap } from "@/components/ai/AiConversationMinimap";
import { AssistantMessage } from "@/components/AssistantMessage";
import { AssetUrlProvider } from "@/components/ai/RenderParts";
import { FilePreviewSidebar } from "@/components/ai/FilePreviewSidebar";
import { PreviewPanelProvider } from "@/lib/preview-panel";
import { FileLinkProvider } from "@/lib/file-links";
import { TaskCard } from "@/components/ai/TaskCard";
import { NewChatControls } from "@/components/ai/NewChatControls";
import { SubagentSection } from "@/components/ai/SubagentSection";
import { UserMessageAttachments } from "@/components/ai/ChatAttachments";
import { PendingQueue, StatusPill } from "@/components/ai/RuntimeStatus";
import { InlineReferences } from "@/lib/file-mentions/FileChips";
import { viewKey, type SessionView } from "@/lib/session-view";
import type { ProjectEntry } from "@/lib/bridge";
import type { StateSnapshotWire } from "@/types/wire";

/**
 * The chat page: the session transcript surface (the default content-area destination).
 *
 * Owns no data — `App.tsx` keeps the state and passes the foreground session's view in, so
 * switching sessions or pages never remounts any logic. The page is purely the geometry of
 * the conversation column (fixed `max-w-190` reading width, bottom stack pinned under the
 * scroll viewport, minimap in the left gutter) plus the render wiring for transcript rows.
 *
 * `hero` / `composer` stay composed by `App.tsx`: both read a dozen pieces of app-level
 * state (editor DOM, slash search, uploads), so passing them as slots keeps this
 * page a pure layout instead of forwarding that whole state bag twice.
 */
export function ChatPage({
  activeProject,
  sessionName,
  sessionTitle,
  sidebarCollapsed,
  viewTabs,
  view,
  busy,
  error,
  isNewChat,
  editing,
  editingMessageId,
  onEditMessage,
  status,
  taskPanelOpen,
  onCloseTaskPanel,
  onRemovePending,
  projects,
  onSelectProject,
  onAddProject,
  hero,
  composer,
  mainRef,
  transcriptViewportRef,
  minimapFits,
}: {
  activeProject: string | null;
  sessionName: string | null;
  /** The session name shown in the title bar (the same string the OS window title carries). */
  sessionTitle: string;
  /** The shell's two floating buttons (expand + new session) own the top row while collapsed. */
  sidebarCollapsed: boolean;
  /** The chat / trajectory switch, owned by `App.tsx` and rendered right after the session name. */
  viewTabs: ReactNode;
  view: SessionView;
  busy: boolean;
  error: string;
  isNewChat: boolean;
  /** Inline edit of the last user message is active (the composer is rendered in the transcript). */
  editing: boolean;
  editingMessageId: string | null;
  onEditMessage: (message: AiTranscriptMessage) => void;
  status: StateSnapshotWire | null;
  /** The task ledger panel is open for this session. */
  taskPanelOpen: boolean;
  onCloseTaskPanel: () => void;
  onRemovePending: (id: string) => void;
  projects: ProjectEntry[];
  onSelectProject: (project: string) => void;
  onAddProject: () => void;
  hero: ReactNode;
  composer: ReactNode;
  mainRef: RefObject<HTMLElement>;
  transcriptViewportRef: RefObject<HTMLDivElement>;
  minimapFits: boolean;
}) {
  let body: ReactNode;
  if (view.loading) {
    // History snapshot not yet arrived: render a skeleton first, giving the user immediate "loading message history" feedback.
    body = (
      <div className="mx-auto w-full max-w-190 min-h-0 flex-1 overflow-hidden">
        <AiConversationSkeleton />
      </div>
    );
  } else if (isNewChat) {
    // Standalone new-chat (Codex-style empty session) flow: welcome content +
    // the linked-project selector above the input. It automatically degrades to the
    // normal session layout once the first message is sent.
    body = (
      <ScrollArea
        className="min-h-0 flex-1"
        // Radix's viewport has one `display: table` content wrapper (inline style). Turn it
        // into a full-height row that **stretches** its child, so the column below owns the
        // viewport height and distributes it itself (see the grid below).
        viewportClassName="[&>div]:!flex [&>div]:!min-h-full [&>div]:!items-stretch"
      >
        {/* The composer — not the whole stack — is the vertical anchor: its midpoint sits on
            the viewport midpoint, so the welcome hero and the project selector keep their
            spacing above it and simply ride up with it (they shift up by half their own
            height instead of the stack being centered as a block). Row 1 is `1fr` with its
            content bottom-aligned: on a short window that row grows with the content (the
            stack scrolls) instead of pushing the composer off-centre out of reach. */}
        <div className="mx-auto grid w-full max-w-190 grid-rows-[1fr_auto_1fr] justify-items-center gap-2">
          <div className="flex w-full flex-col items-center gap-2 self-end">
            {hero}
            <NewChatControls
              projects={projects}
              activeProject={activeProject}
              onSelectProject={onSelectProject}
              onAddProject={onAddProject}
            />
          </div>
          {composer}
        </div>
      </ScrollArea>
    );
  } else {
    body = (
      <AssetUrlProvider project={activeProject}>
      <AiConversationTranscript
        messages={view.messages}
        conversationKey={activeProject && sessionName ? viewKey(activeProject, sessionName) : "main"}
        viewportRef={transcriptViewportRef}
        extraContentKey={busy ? "busy" : ""}
        emptyContent={hero}
        editableMessageId={
          !busy && activeProject && sessionName
            ? (view.messages.toReversed().find((message) => message.role === "user")?.id ?? null)
            : null
        }
        onEditMessage={onEditMessage}
        editingMessageId={editingMessageId}
        // The inline editor sits inside the transcript's own 24px gutter; cancel the
        // composer shell's matching gutter so it lands at the same inset as the messages.
        renderEditContent={() => <div className="-mx-6">{composer}</div>}
        renderMessageAttachments={(message) => <UserMessageAttachments parts={message.parts} />}
        renderMessageContent={(message) =>
          message.role === "assistant" ? (
            <AssistantMessage
              content={message.content}
              streaming={message.status === "streaming"}
              segments={view.turnSegments[String(message.id)] ?? []}
              durationMs={message.durationMs}
              failed={message.status === "error"}
              stopReason={message.stopReason}
            />
          ) : (
            <InlineReferences content={message.content} references={message.references ?? []} />
          )
        }
        contentClassName="mx-auto w-full max-w-190"
      />
      </AssetUrlProvider>
    );
  }

  return (
    <PreviewPanelProvider sessionKey={activeProject && sessionName ? viewKey(activeProject, sessionName) : null}>
    {/* File links in the body (`reinsman-file:`) resolve against the same project the sidebar reads. */}
    <FileLinkProvider project={activeProject}>
    {/* Row: the conversation column takes what it can, the preview sidebar takes its width. The
        sidebar renders nothing when no file is open, so the column is unchanged until asked.
        `relative` positions the sidebar's narrow-window overlay against this row. */}
    <div className="relative flex min-h-0 min-w-0 flex-1">
    <main ref={mainRef} aria-label="Conversation" className="relative flex min-h-0 min-w-0 flex-1 flex-col">
      {/* Session name bar. The window has no OS title bar, so the only grab surface used to be the
          sidebar's top strip — this gives the conversation column its own, and keeps the session
          name visible where the eye already is. No border: it is a drag surface, not a chrome band.
          The column is `h-12` to match that strip. The name is pinned to the row's **left** end (not
          centered on the 760px reading column): the column's left edge is the one stable anchor on
          this row, so the name reads as the page's own title instead of a floating label. While the
          sidebar is collapsed the shell's floating row (AppLayout) owns this row and carries the
          name itself next to the two buttons, so the name does not disappear — the whole row stays
          a drag region either way. */}
      <header data-tauri-drag-region className="flex h-12 shrink-0 items-center select-none">
        {!sidebarCollapsed && (
          <div data-tauri-drag-region className="flex w-full min-w-0 items-center gap-3 px-3">
            <span data-tauri-drag-region className="min-w-0 truncate text-body-sm text-ink">
              {sessionTitle}
            </span>
            {viewTabs}
          </div>
        )}
      </header>
      {/* Full-width column: the scroll viewport must span the whole right area so the
          wheel works over the side gutters too. The reading column itself stays 760px
          (`max-w-190`) and centered via the per-child wrappers below. */}
      <section className="flex w-full min-h-0 flex-1 flex-col">
      {body}
      {/* Bottom stack (subagents / status / task / pending / composer): stays pinned
          under the scroll viewport, centered at the same 760px reading width. */}
      <div className="mx-auto flex w-full max-w-190 shrink-0 flex-col">
      {!isNewChat && activeProject && sessionName && (
        // Subagents dispatched in this session (docs/subagent.md decision 10): shown inline
        // in the session page (not as a separate sidebar panel). Click a row to expand the
        // child transcript; a running child can be cancelled from its row.
        <SubagentSection
          key={`${activeProject}::${sessionName}`}
          project={activeProject}
          session={sessionName}
        />
      )}
      {!isNewChat && (
        <>
          {error && (
            <p className="mx-3 mb-1 text-body-sm text-danger-ink" role="alert">
              {error}
            </p>
          )}
          {/* Task ledger: model-maintained task progress. **Not resident** — shown only
              when the user opens it via the composer's task toggle (the toggle carries a
              live progress badge so the "is it moving" signal stays visible). */}
          {view.todo && taskPanelOpen && (
            <TaskCard
              task={view.todo}
              onClose={onCloseTaskPanel}
            />
          )}
          {/* Single runtime status row: liveness / health / worked-for (status channel) +
              compressing / context usage (render channel). One row, no duplication. */}
          <StatusPill
            status={status}
            compressing={view.compressing}
            contextUsage={view.contextUsage}
          />
          {/* Pending queue: messages submitted early while running, sent automatically once the previous turn ends. */}
          <PendingQueue
            turns={view.pending}
            onRemove={onRemovePending}
          />
          {/* While editing the last user message, the composer is rendered inline at that
              message's position (see the transcript above); hide the bottom one to avoid two
              editors sharing the same state. */}
          {!editing && composer}
        </>
      )}
      </div>
      </section>
      {/* Minimap: attached to the left edge of the chat area's outermost container (main), hover to preview past user turns.
          Shown only when the left gutter fits it — hidden outright when the window cannot fit it, never overlapping the chat content. */}
      {minimapFits && view.messages.some((message) => message.role === "user") && (
        <AiConversationMinimap
          messages={view.messages}
          viewportRef={transcriptViewportRef}
          className="left-3"
        />
      )}
    </main>
    <AssetUrlProvider project={activeProject}>
      <FilePreviewSidebar project={activeProject} />
    </AssetUrlProvider>
    </div>
    </FileLinkProvider>
    </PreviewPanelProvider>
  );
}
