/**
 * Workspace file references inside the message body (`docs/file-preview-sidebar.html` §9.3 B).
 *
 * The model spells a workspace file as `[report.md](reinsman-file:docs/report.md)`: the link text is
 * the file name only, the target is the path **relative to the workspace root** -- the same spelling
 * the tools already take. The page cannot decide by itself that the file exists, so it hands the
 * candidate to Rust (`agent_resolve_paths`), which re-checks the workspace boundary and answers
 * with the path it actually found. This module is that seam: href -> relative path -> resolved
 * target, with one cache so a re-rendering transcript does not re-ask the bridge.
 */
import { createContext, useContext, useEffect, useMemo, useState } from "react";
import type { ReactNode } from "react";
import { agentBridge, type ResolvedPath } from "@/lib/bridge";

const FILE_LINK_PREFIX = "reinsman-file:";
const FILE_URL_PREFIX = "file://";

/**
 * The workspace-relative path an href points at, or `null` when it is not a file link.
 *
 * Only the two schemes we accept are read: `reinsman-file:` (what the prompt asks for) and
 * `file://` (models write it out of habit). A bare relative path in link position is **not**
 * guessed at -- the scheme is what makes the intent unambiguous.
 */
export function fileLinkPath(href: string | null | undefined): string | null {
  if (!href) return null;
  let raw: string;
  if (href.startsWith(FILE_LINK_PREFIX)) {
    raw = href.slice(FILE_LINK_PREFIX.length);
  } else if (href.startsWith(FILE_URL_PREFIX)) {
    const rest = href.slice(FILE_URL_PREFIX.length);
    // A `file://` URL is usually spelled with an authority; the path is the only part we want.
    raw = rest.startsWith("/") ? rest : rest.slice(rest.indexOf("/") + 1);
    if (raw === rest) return null;
  } else {
    return null;
  }
  raw = raw.trim();
  try {
    raw = decodeURIComponent(raw);
  } catch {
    // A stray `%` is not worth dropping the link over: keep the spelling as written.
  }
  // Leading `./` and `/` are noise: the resolver only ever takes a root-relative spelling.
  raw = raw.replace(/^(\.\/)+/, "").replace(/^\/+/, "");
  return raw.length > 0 ? raw : null;
}

/**
 * The `http(s)` stand-in a file link wears on its way through Streamdown.
 *
 * Every answer is rendered through `rehype-harden`, whose default configuration whitelists only
 * `http(s)` link protocols (`allowedLinkPrefixes: ["*"]` accepts nothing else) and whose default
 * `linkBlockPolicy` is `indicator`: a rejected link is replaced by plain text carrying a
 * ` [blocked]` suffix. A `reinsman-file:` destination is therefore gone before our `a` component
 * could ever see it (see `docs/file-preview-sidebar.html` §2.4).
 *
 * So the destination is rewritten **before** the markdown reaches Streamdown
 * (`components/ai/markdown-file-links.ts`): it becomes an ordinary https URL that carries the
 * original href in its query, and [`unwrapFileLinkHref`] restores it in the renderer. The link
 * text, the workspace path and everything the reader sees are unchanged. `.invalid` is reserved
 * (RFC 2606), so the stand-in can never be a real destination.
 */
export const FILE_LINK_PLACEHOLDER_ORIGIN = "https://reinsman-file.invalid";

/** The stand-in href for a file link (parentheses escaped: they would end a markdown destination). */
export function fileLinkPlaceholder(href: string): string {
  const encoded = encodeURIComponent(href).replace(
    /[()]/g,
    (char) => (char === "(" ? "%28" : "%29"),
  );
  return `${FILE_LINK_PLACEHOLDER_ORIGIN}/?href=${encoded}`;
}

/** The original file href behind a [`fileLinkPlaceholder`], or `null` for any other link. */
export function unwrapFileLinkHref(href: string | null | undefined): string | null {
  if (!href || !href.startsWith(FILE_LINK_PLACEHOLDER_ORIGIN)) return null;
  const at = href.indexOf("href=");
  if (at < 0) return null;
  try {
    return decodeURIComponent(href.slice(at + "href=".length));
  } catch {
    // A mangled query is not worth dropping the link over: fall back to a plain link.
    return null;
  }
}

/** File name of a workspace path -- what the chip and the tab show. */
export function fileNameOf(path: string): string {
  const trimmed = path.replace(/[\\/]+$/, "");
  const index = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
  return index < 0 ? trimmed : trimmed.slice(index + 1);
}

/**
 * Inline code that names a workspace file (channel C: `` `docs/architecture.md` ``).
 *
 * Only the shape is judged here -- whether the file exists is still Rust's call
 * (`agent_resolve_paths`), so a path-shaped code snippet that names nothing stays code. A candidate
 * has to read as a path and nothing else: no whitespace (`cargo build --all-targets` is not one), no
 * scheme (those are links, not inline code), and a file-ish ending (a separator or an extension).
 * A trailing `/` is a directory -- a preview has nothing to open.
 */
export function inlinePathCandidate(text: string): string | null {
  const raw = text.trim();
  if (raw.length === 0 || raw.length > INLINE_PATH_MAX) return null;
  if (/\s/.test(raw)) return null;
  if (raw.includes("://")) return null;
  if (raw.endsWith("/")) return null;
  if (!raw.includes("/") && !PATH_EXTENSION.test(raw)) return null;
  const normalized = raw.replace(/^(\.\/)+/, "").replace(/^\/+/, "");
  if (normalized.length === 0 || normalized.split("/").includes("..")) return null;
  return normalized;
}

/**
 * What one resolve attempt produced.
 *
 * `retry` is the important one: it means the bridge itself did not answer (no project yet, the
 * command errored). That is **not** an answer about the file, so it is never cached and the caller
 * may ask again -- after a restart the transcript can render before the workspace runtime is ready,
 * and pinning that moment as "the file does not exist" left every reference in the restored history
 * permanently unclickable.
 */
type FileLinkResolution =
  | { kind: "found"; resolved: ResolvedPath }
  | { kind: "missing" }
  | { kind: "retry" };

type FileLinkResolver = (path: string) => Promise<FileLinkResolution>;

const INLINE_PATH_MAX = 240;
const PATH_EXTENSION = /\.[A-Za-z0-9]{1,8}$/;

/** Bounded retries for a bridge that is not answering yet (see `FileLinkResolution`). */
const RESOLVE_RETRY_ATTEMPTS = 4;
const RESOLVE_RETRY_DELAY_MS = 400;

const FileLinkContext = createContext<FileLinkResolver | null>(null);

// One resolve per (project, spelling) per page load: the file is either there or it is not, and
// the transcript re-renders on every streamed token. A miss is cached as well -- inline code
// produces plenty of path-shaped text that is not a file, and re-asking the bridge for each of
// them on every token would be pure noise. Only real answers land here: a failed bridge call is
// not a miss (see `FileLinkResolution`).
const RESOLVED_CACHE = new Map<string, ResolvedPath | null>();
const MAX_RESOLVED_CACHE = 500;

function cacheKey(project: string, path: string): string {
  return `${project}\u0000${path}`;
}

/** Gives the markdown link component the project the workspace lives in. */
export function FileLinkProvider({
  project,
  children,
}: {
  project: string | null;
  children: ReactNode;
}) {
  const resolve = useMemo<FileLinkResolver>(
    () => async (path) => {
      if (!project || !path) return { kind: "retry" };
      const key = cacheKey(project, path);
      if (RESOLVED_CACHE.has(key)) {
        const cached = RESOLVED_CACHE.get(key);
        return cached ? { kind: "found", resolved: cached } : { kind: "missing" };
      }
      let found: ResolvedPath | null;
      try {
        const [answer] = await (await agentBridge()).resolvePaths(project, [path]);
        found = answer ?? null;
      } catch {
        return { kind: "retry" };
      }
      if (RESOLVED_CACHE.size >= MAX_RESOLVED_CACHE) RESOLVED_CACHE.clear();
      RESOLVED_CACHE.set(key, found);
      return found ? { kind: "found", resolved: found } : { kind: "missing" };
    },
    [project],
  );
  return <FileLinkContext.Provider value={resolve}>{children}</FileLinkContext.Provider>;
}

export type FileLinkTarget = {
  /** File name to show -- derived from the href, so the chip is labelled before the answer lands. */
  name: string;
  /** Workspace-relative path of the file that was found (`null` while pending or missing). */
  path: string | null;
  /** Why it cannot be opened, already phrased for a human. */
  error: string | null;
};

const NO_TARGET: FileLinkTarget = { name: "", path: null, error: null };
const MISSING = "工作区里找不到这个文件";

/** Resolve one workspace-relative path to the file the preview sidebar can open. */
function useWorkspacePathTarget(raw: string | null): FileLinkTarget {
  const resolve = useContext(FileLinkContext);
  const [settled, setSettled] = useState<{ raw: string; resolved: ResolvedPath | null } | null>(null);

  useEffect(() => {
    if (!raw || !resolve) return;
    let cancelled = false;
    let timer: number | undefined;
    const ask = async (attempt: number): Promise<void> => {
      const outcome = await resolve(raw);
      if (cancelled) return;
      if (outcome.kind === "retry") {
        // Stay pending (no misleading "not found" tooltip) and ask again a little later.
        if (attempt < RESOLVE_RETRY_ATTEMPTS) {
          timer = window.setTimeout(
            () => void ask(attempt + 1),
            RESOLVE_RETRY_DELAY_MS * (attempt + 1),
          );
        }
        return;
      }
      setSettled({ raw, resolved: outcome.kind === "found" ? outcome.resolved : null });
    };
    void ask(0);
    return () => {
      cancelled = true;
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [raw, resolve]);

  return useMemo<FileLinkTarget>(() => {
    if (!raw) return NO_TARGET;
    const name = fileNameOf(raw);
    if (!resolve) return { name, path: null, error: null };
    if (settled?.raw !== raw) return { name, path: null, error: null };
    if (!settled.resolved) return { name, path: null, error: MISSING };
    if (!settled.resolved.path) {
      return { name, path: null, error: settled.resolved.error ?? MISSING };
    }
    return { name: settled.resolved.name ?? name, path: settled.resolved.path, error: null };
  }, [raw, resolve, settled]);
}

/** Resolve one `reinsman-file:` / `file://` href to the file the sidebar can open. */
export function useFileLinkTarget(href: string | null | undefined): FileLinkTarget {
  return useWorkspacePathTarget(fileLinkPath(href));
}

/**
 * Resolve inline code that names a workspace file (channel C). Same seam, same cache: the only
 * difference from a link is how the candidate spelling is recognised.
 */
export function useInlineFileTarget(text: string): FileLinkTarget {
  return useWorkspacePathTarget(inlinePathCandidate(text));
}
