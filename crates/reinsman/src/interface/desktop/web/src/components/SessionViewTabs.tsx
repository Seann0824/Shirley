import { Tabs, TabItem, TabsList } from "@/ui/tabs";

/**
 * The in-session view switch: the conversation and the read-only trajectory of the **same**
 * session.
 *
 * Trajectory observation is a session-level concern, so it is a tab next to the conversation
 * rather than a destination of its own — no sidebar entry, and the sidebar stays exactly what
 * it was. The switch lives in the page's own name bar (and in the shell's floating row while
 * the sidebar is collapsed, so the two views remain reachable either way).
 */
export type SessionTab = "chat" | "trajectory";

export function SessionViewTabs({
  value,
  onChange,
}: {
  /** The view currently on screen. */
  value: SessionTab;
  onChange: (value: SessionTab) => void;
}) {
  return (
    // `Tabs` is the reusable view switcher; here only its list is used (the panels are swapped
    // by `App.tsx`), so the column/`flex-1` layout defaults are overridden.
    <Tabs
      value={value}
      onValueChange={(next) => {
        onChange(next === "trajectory" ? "trajectory" : "chat");
      }}
      className="flex-none flex-row items-center"
    >
      <TabsList aria-label="会话视图">
        <TabItem value="chat">对话</TabItem>
        <TabItem value="trajectory">轨迹</TabItem>
      </TabsList>
    </Tabs>
  );
}
