import {
  createContext,
  useContext,
  useId,
  useMemo,
  type ComponentProps,
  type KeyboardEvent,
} from "react";
import { cn } from "./utils";

/**
 * A controlled tab set: `Tabs` owns the selected value, `TabsList` + `TabItem` render the
 * segmented control, `TabsPanel` renders the body of one tab.
 *
 * The markup follows the WAI-ARIA tabs pattern (`tablist` / `tab` / `tabpanel`, roving
 * tabindex, Left/Right/Home/End move focus and activate), so the theme's base-layer
 * `[role="tab"]` cursor rule applies and keyboard users get the expected contract.
 */

type TabsContextValue = {
  value: string;
  onValueChange: (value: string) => void;
  baseId: string;
};

const TabsContext = createContext<TabsContextValue | null>(null);

function useTabs(component: string): TabsContextValue {
  const context = useContext(TabsContext);
  if (!context) {
    throw new Error(`${component} must be rendered inside <Tabs>`);
  }
  return context;
}

export function Tabs({
  value,
  onValueChange,
  className,
  children,
  ...props
}: Omit<ComponentProps<"div">, "defaultValue"> & {
  value: string;
  onValueChange: (value: string) => void;
}) {
  const baseId = useId();
  const context = useMemo(
    () => ({ value, onValueChange, baseId }),
    [value, onValueChange, baseId],
  );
  return (
    <TabsContext.Provider value={context}>
      <div data-slot="tabs" className={cn("flex min-h-0 flex-1 flex-col", className)} {...props}>
        {children}
      </div>
    </TabsContext.Provider>
  );
}

export function TabsList({
  className,
  onKeyDown,
  ...props
}: ComponentProps<"div">) {
  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    onKeyDown?.(event);
    if (event.defaultPrevented) return;
    const { key } = event;
    if (key !== "ArrowLeft" && key !== "ArrowRight" && key !== "Home" && key !== "End") {
      return;
    }
    const tabs = Array.from(
      event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]:not(:disabled)'),
    );
    if (tabs.length === 0) return;
    const focused = event.currentTarget.ownerDocument.activeElement;
    const currentIndex = tabs.findIndex((tab) => tab === focused);
    let nextIndex: number;
    if (key === "Home") {
      nextIndex = 0;
    } else if (key === "End") {
      nextIndex = tabs.length - 1;
    } else if (key === "ArrowRight") {
      nextIndex = (currentIndex + 1 + tabs.length) % tabs.length;
    } else {
      nextIndex = (currentIndex - 1 + tabs.length) % tabs.length;
    }
    const next = tabs[nextIndex];
    if (!next) return;
    event.preventDefault();
    next.focus();
    next.click();
  };

  return (
    <div
      role="tablist"
      tabIndex={-1}
      data-slot="tabs-list"
      className={cn("inline-flex items-center gap-0.5 rounded-control bg-inset p-0.5", className)}
      onKeyDown={handleKeyDown}
      {...props}
    />
  );
}

export function TabItem({
  value,
  className,
  onClick,
  ...props
}: Omit<ComponentProps<"button">, "value"> & { value: string }) {
  const tabs = useTabs("TabItem");
  const selected = tabs.value === value;
  return (
    <button
      type="button"
      role="tab"
      id={`${tabs.baseId}-tab-${value}`}
      aria-selected={selected}
      aria-controls={`${tabs.baseId}-panel-${value}`}
      tabIndex={selected ? 0 : -1}
      data-slot="tab-item"
      data-state={selected ? "active" : "inactive"}
      onClick={(event) => {
        onClick?.(event);
        if (!event.defaultPrevented) tabs.onValueChange(value);
      }}
      className={cn(
        "inline-flex min-h-8 cursor-pointer items-center justify-center gap-1 rounded-control px-2 text-caption whitespace-nowrap text-muted transition-interactive hover:text-ink focus-visible:ring-2 focus-visible:ring-ink/35 focus-visible:ring-offset-2 focus-visible:ring-offset-canvas focus-visible:outline-none disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-45",
        selected && "bg-selected text-ink",
        className,
      )}
      {...props}
    />
  );
}

export function TabsPanel({
  value,
  className,
  children,
  ...props
}: Omit<ComponentProps<"div">, "value"> & { value: string }) {
  const tabs = useTabs("TabsPanel");
  const selected = tabs.value === value;
  return (
    <div
      role="tabpanel"
      id={`${tabs.baseId}-panel-${value}`}
      aria-labelledby={`${tabs.baseId}-tab-${value}`}
      tabIndex={0}
      data-slot="tabs-panel"
      className={cn("min-h-0 min-w-0", selected ? "flex flex-1 flex-col" : "hidden", className)}
      {...props}
    >
      {children}
    </div>
  );
}
