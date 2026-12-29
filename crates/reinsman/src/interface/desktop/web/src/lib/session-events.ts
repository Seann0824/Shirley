/**
 * Session-list change signal.
 *
 * The sidebar used to poll `agent_list_sessions` for every project every 1500 ms, which kept the
 * backend rescanning every session directory (and writing `index.json` / `projects.json`) even
 * when nothing had changed. The list is now pushed: whoever mutates the session set (new / rename
 * / delete / move / turn finished) broadcasts this event, and the sidebar reloads once.
 */
export const SESSIONS_CHANGED_EVENT = "reinsman-sessions-changed";

/** Broadcast "the session list changed" (idempotent: a coalesced reload happens in the sidebar). */
export function notifySessionsChanged(detail?: { project?: string }) {
  window.dispatchEvent(new CustomEvent(SESSIONS_CHANGED_EVENT, { detail: detail ?? {} }));
}

/**
 * Project-list change signal.
 *
 * The project list is not a one-shot read taken before the first paint: the Rust side can
 * change it in the background (a project added / renamed / archived / restored), so whoever
 * observes such a change announces it here and `App` re-reads `listProjects` once.
 */
export const PROJECTS_CHANGED_EVENT = "reinsman-projects-changed";

/** Broadcast "the project list may have changed". */
export function notifyProjectsChanged() {
  window.dispatchEvent(new CustomEvent(PROJECTS_CHANGED_EVENT));
}
