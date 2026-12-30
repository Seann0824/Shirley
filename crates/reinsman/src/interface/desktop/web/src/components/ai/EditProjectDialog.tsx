import { Folder, FolderPlus, Loader2, X } from "lucide-react";
import { useId, useState } from "react";
import { Button } from "@/ui/button";
import { Dialog } from "@/ui/dialog";
import { Input } from "@/ui/input";
import { focusOnMount } from "@/ui/focus-on-mount";
import { cn } from "@/ui/utils";
import type { ProjectEntry } from "@/lib/bridge";

/**
 * "Edit project" dialog: rename a project and manage its **source folders**.
 *
 * A project may span several local checkouts; exactly one of them is the **primary** folder.
 * The primary folder is the agent working dir + session-storage key, so changing it moves the
 * project's sessions (the backend rebuilds the runtime). The rest are additional roots that the
 * file tools / `@` search resolve against.
 *
 * Layout follows the reference product (name field on top, "Source folders" list with a remove
 * cross, "Add folder", and a footer with a destructive "Remove local project" on the left and
 * Cancel / Save on the right) but uses this project's own design tokens.
 */
export function EditProjectDialog({
  project,
  onCancel,
  onSave,
  onPickFolder,
  onRemove,
}: {
  project: ProjectEntry;
  onCancel: () => void;
  onSave: (changes: { name: string; primary: string; folders: string[] }) => Promise<void>;
  /** Open the native folder picker, returning the chosen absolute path (null if cancelled). */
  onPickFolder: () => Promise<string | null>;
  /** "Remove local project": archive the project (does not delete on-disk data). */
  onRemove: () => void;
}) {
  const titleId = useId();
  const [name, setName] = useState(project.name);
  const [folders, setFolders] = useState<string[]>(() => [
    project.path,
    ...(project.extra_paths ?? []),
  ]);
  const [primary, setPrimary] = useState(project.path);
  const [picking, setPicking] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const addFolder = async () => {
    setError("");
    setPicking(true);
    try {
      const picked = await onPickFolder();
      if (!picked) return;
      setFolders((prev) => (prev.includes(picked) ? prev : [...prev, picked]));
      // The first folder added to a project with no folders becomes primary automatically;
      // otherwise keep the current primary.
      setPrimary((prev) => (prev && prev.length > 0 ? prev : picked));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setPicking(false);
    }
  };

  const removeFolder = (folder: string) => {
    if (folders.length <= 1) {
      setError("A project needs at least one source folder.");
      return;
    }
    const next = folders.filter((item) => item !== folder);
    setFolders(next);
    if (primary === folder) setPrimary(next[0]);
  };

  const save = async () => {
    const trimmed = name.trim();
    if (!trimmed) {
      setError("Project name cannot be empty.");
      return;
    }
    if (!folders.includes(primary)) {
      setError("The primary folder must be one of the source folders.");
      return;
    }
    setError("");
    setSaving(true);
    try {
      await onSave({ name: trimmed, primary, folders });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setSaving(false);
    }
  };

  return (
    <Dialog
      open
      onClose={onCancel}
      labelledBy={titleId}
      className="w-[min(30rem,calc(100vw-1.5rem))]"
    >
      <div className="flex flex-col">
        <div className="flex items-center justify-between px-5 pt-4 pb-2">
          <h2 id={titleId} className="text-body font-medium">
            Edit project
          </h2>
          <Button variant="ghost" size="icon-xs" aria-label="Close" onClick={onCancel} className="text-muted">
            <X className="size-4" />
          </Button>
        </div>

        <div className="flex flex-col gap-4 px-5 pb-4">
          {/* Project name: leading folder glyph + editable input. */}
          <div className="relative">
            <Folder className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted" />
            <Input
              ref={focusOnMount}
              value={name}
              onChange={(event) => setName(event.target.value)}
              aria-label="Project name"
              placeholder="Project name"
              className="pl-8"
            />
          </div>

          {/* Source folders: one row per folder, primary marked, remove cross on the right. */}
          <div className="flex flex-col gap-1.5">
            <p className="text-caption font-medium text-muted">Source folders</p>
            <div className="flex flex-col gap-1.5">
              {folders.map((folder) => {
                const isPrimary = folder === primary;
                return (
                  <div
                    key={folder}
                    className="flex items-center gap-2 rounded-control border border-line bg-surface px-3 py-2"
                  >
                    <Folder className="size-4 shrink-0 text-muted" />
                    <Button
                      variant="ghost"
                      onClick={() => setPrimary(folder)}
                      title={isPrimary ? "Primary folder" : "Set as primary folder"}
                      className="h-auto min-w-0 flex-1 flex-col items-start justify-start gap-0 px-0 py-0 hover:bg-transparent"
                    >
                      <span className="block max-w-full truncate text-body-sm text-ink">{folder}</span>
                      <span className={cn("text-caption", isPrimary ? "text-ink" : "text-muted")}>
                        {isPrimary ? "Primary folder" : "Click to set as primary"}
                      </span>
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon-xs"
                      aria-label={`Remove ${folder}`}
                      onClick={() => removeFolder(folder)}
                      disabled={folders.length <= 1}
                      className="shrink-0 text-muted"
                    >
                      <X className="size-3.5" />
                    </Button>
                  </div>
                );
              })}
            </div>
            <Button
              variant="ghost"
              size="xs"
              onClick={() => void addFolder()}
              disabled={picking}
              className="self-start text-body-sm text-muted"
            >
              {picking ? <Loader2 className="size-3.5 animate-spin-soft" /> : <FolderPlus className="size-3.5" />}
              Add folder
            </Button>
          </div>

          {error && <p className="text-caption text-danger-ink">{error}</p>}
        </div>

        {/* Footer: destructive remove on the left, Cancel / Save on the right. */}
        <div className="flex items-center justify-between gap-2 border-t border-line px-5 py-3">
          <Button variant="danger" size="sm" onClick={onRemove}>
            Remove local project
          </Button>
          <div className="flex items-center gap-2">
            <Button variant="ghost" size="sm" onClick={onCancel}>
              Cancel
            </Button>
            <Button variant="primary" size="sm" onClick={() => void save()} disabled={saving}>
              {saving ? <Loader2 className="size-3.5 animate-spin-soft" /> : null}
              Save
            </Button>
          </div>
        </div>
      </div>
    </Dialog>
  );
}
