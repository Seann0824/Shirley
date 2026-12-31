import { useEffect, useId, useMemo, useState, type ReactNode } from "react";
import { Info, Search, Settings2, Sparkles, X } from "lucide-react";
import { cn } from "@/ui/utils";
import { Button } from "@/ui/button";
import { Dialog } from "@/ui/dialog";
import { Input } from "@/ui/input";
import { ScrollArea } from "@/ui/scroll-area";
import { SettingsRow, SettingsSection, SettingsSelect } from "@/components/settings/controls";
import { ProviderSettingsPanel } from "@/components/settings/ProviderSettingsPanel";
import { getThemeMode, setThemeMode, THEME_CHANGE_EVENT, type ThemeMode } from "@/lib/theme";

export type SettingsPage = "general" | "models" | "about";
const OPEN_EVENT = "reinsman-open-settings";

/** Open the unified Settings dialog from anywhere (buttons / menus / model selector). */
export function openSettings(page: SettingsPage = "general") {
  window.dispatchEvent(new CustomEvent<SettingsPage>(OPEN_EVENT, { detail: page }));
}

type NavItem = { id: SettingsPage; label: string; icon: ReactNode; group: string; keywords: string };
const NAV: NavItem[] = [
  { id: "general", label: "General", icon: <Settings2 className="size-4" />, group: "Personal", keywords: "general appearance theme dark light interface" },
  { id: "models", label: "Model Providers", icon: <Sparkles className="size-4" />, group: "Models", keywords: "models provider api key endpoint context" },
  { id: "about", label: "About", icon: <Info className="size-4" />, group: "Other", keywords: "about version info" },
];

function GeneralPage() {
  const [mode, setMode] = useState<ThemeMode>(() => getThemeMode());
  useEffect(() => {
    const sync = () => setMode(getThemeMode());
    window.addEventListener(THEME_CHANGE_EVENT, sync);
    return () => window.removeEventListener(THEME_CHANGE_EVENT, sync);
  }, []);
  const change = (next: ThemeMode) => {
    setMode(next);
    setThemeMode(next);
  };
  return (
    <>
      <SettingsSection title="Appearance">
        <SettingsRow title="Theme" description="Follow the system, or pin light / dark.">
          <SettingsSelect<ThemeMode>
            label="Theme"
            value={mode}
            onChange={change}
            options={[
              { value: "system", label: "System" },
              { value: "light", label: "Light" },
              { value: "dark", label: "Dark" },
            ]}
          />
        </SettingsRow>
      </SettingsSection>
      <SettingsSection title="Chat">
        <SettingsRow title="Model selection" description="Switch anytime from the model selector next to the input; manage providers and model catalogs here." />
      </SettingsSection>
    </>
  );
}

function AboutPage() {
  return (
    <SettingsSection title="About Reinsman">
      <SettingsRow title="Reinsman" description="A coding agent desktop built on Englife-1.0." />
      <SettingsRow title="Workspace" description="Each project maps to one workspace directory; sessions and config are isolated per workspace." />
    </SettingsSection>
  );
}

/**
 * Unified Settings dialog.
 *
 * One layout + one entry for every configuration surface: a searchable left rail
 * (grouped nav) and a centered content column, matching the reference design. The provider
 * UI is an embedded page rather than a nested modal, shortening the path from "open
 * settings" to "edit a value".
 */
export function SettingsDialog() {
  const titleId = useId();
  const [page, setPage] = useState<SettingsPage>("general");
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const onOpen = (event: Event) => {
      const next = (event as CustomEvent<SettingsPage>).detail;
      if (next) setPage(next);
      setQuery("");
      setOpen(true);
    };
    // Legacy entry point used by the composer's model selector: route to the Models page.
    const openModels = () => onOpen(new CustomEvent<SettingsPage>(OPEN_EVENT, { detail: "models" }));
    window.addEventListener(OPEN_EVENT, onOpen);
    window.addEventListener("open-model-providers", openModels);
    return () => {
      window.removeEventListener(OPEN_EVENT, onOpen);
      window.removeEventListener("open-model-providers", openModels);
    };
  }, []);

  // Esc closes (native dialog behaviour); Dialog reports it back through onClose.
  const close = () => setOpen(false);

  const results = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return NAV;
    return NAV.filter((item) => `${item.label} ${item.keywords}`.toLowerCase().includes(needle));
  }, [query]);

  const active = NAV.find((item) => item.id === page) ?? NAV[0];
  const groups = useMemo(() => {
    const map = new Map<string, NavItem[]>();
    for (const item of results) {
      const list = map.get(item.group) ?? [];
      list.push(item);
      map.set(item.group, list);
    }
    return [...map.entries()];
  }, [results]);

  return (
    <Dialog
      open={open}
      onClose={() => { setOpen(false); setQuery(""); }}
      labelledBy={titleId}
      className="h-[min(56rem,92dvh)] w-[min(72rem,calc(100vw-1.5rem))]"
    >
      <div className="flex h-full min-h-0">
        {/* Left rail: search + grouped navigation. */}
        <aside className="flex w-60 shrink-0 flex-col border-r border-line bg-surface">
          <div className="flex items-center justify-between px-4 pt-4 pb-2">
            <h2 id={titleId} className="text-body font-medium">Settings</h2>
          </div>
          <div className="px-3 pb-2">
            <div className="relative">
              <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted" />
              <Input
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Search settings"
                aria-label="Search settings"
                className="h-8 pl-8"
              />
            </div>
          </div>
          <ScrollArea
            role="navigation"
            aria-label="Settings navigation"
            className="min-h-0 flex-1"
            viewportClassName="px-2 pb-4 overscroll-contain"
          >
            {groups.length === 0 && <p className="px-3 py-4 text-caption text-muted">No matching settings.</p>}
            {groups.map(([group, items]) => (
              <div key={group} className="mt-3">
                <p className="px-3 pb-1 text-caption font-medium text-muted">{group}</p>
                {items.map((item) => (
                  <Button
                    key={item.id}
                    variant="ghost"
                    size="xs"
                    aria-current={item.id === page ? "page" : undefined}
                    onClick={() => { setPage(item.id); setQuery(""); }}
                    className={cn(
                      "w-full justify-start gap-2.5 px-row-x py-row-y text-body-sm",
                      item.id === page ? "bg-selected text-ink" : "text-muted hover:bg-quiet hover:text-ink",
                    )}
                  >
                    {item.icon}
                    <span className="truncate">{item.label}</span>
                  </Button>
                ))}
              </div>
            ))}
          </ScrollArea>
        </aside>

        {/* Right content: fixed reading width, page title + sections. */}
        <div className="flex min-w-0 flex-1 flex-col">
          <div className="flex h-12 shrink-0 items-center justify-end px-4">
            <Button size="icon-sm" variant="ghost" aria-label="Close settings" onClick={close}><X className="size-4" /></Button>
          </div>
          <ScrollArea className="min-h-0 flex-1" viewportClassName="px-sheet pb-sheet overscroll-contain">
            <div className="mx-auto w-full max-w-2xl">
              <h1 className="text-title-sm font-medium text-ink">{active.label}</h1>
              <div className="mt-2">
                {page === "general" && <GeneralPage />}
                {page === "models" && <ProviderSettingsPanel />}
                {page === "about" && <AboutPage />}
              </div>
            </div>
          </ScrollArea>
        </div>
      </div>
    </Dialog>
  );
}
