/**
 * Theme preference shared by the unified Settings dialog, the sidebar toggle and the app
 * shell.
 *
 * Two states on `<html data-theme="light|dark">`; the palette for both lives in
 * `src/styles/theme.css` (light is the `@theme` default, dark is the override block). No
 * component branches on the theme — this module only picks which token set is active.
 *
 * Persisted as `reinsman.desktop.theme`; "system" is represented by the absence of a stored
 * value so the inline boot script in `index.html` can keep following the OS. Changes are
 * broadcast through `reinsman-theme-change` so every entry point (settings dialog, sidebar
 * button) stays in sync without a reload.
 */
export type ThemeMode = "system" | "light" | "dark";

const THEME_KEY = "reinsman.desktop.theme";
export const THEME_CHANGE_EVENT = "reinsman-theme-change";

export function getThemeMode(): ThemeMode {
  try {
    const value = window.localStorage.getItem(THEME_KEY);
    return value === "light" || value === "dark" ? value : "system";
  } catch {
    return "system";
  }
}

export function resolveTheme(mode: ThemeMode): "light" | "dark" {
  if (mode === "light" || mode === "dark") return mode;
  try {
    return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  } catch {
    return "light";
  }
}

/** Native window / webview background must match the canvas token, or resizing shows an edge. */
function syncNativeCanvas(theme: "light" | "dark") {
  if (typeof window === "undefined") return;
  if (!("__TAURI_INTERNALS__" in (window as unknown as Record<string, unknown>))) return;
  void import("@tauri-apps/api/core")
    .then(({ invoke }) => invoke("agent_set_theme", { theme }))
    .catch(() => {
      // A failed chrome repaint is cosmetic only; the webview itself is already themed.
    });
}

export function applyTheme(mode: ThemeMode) {
  const resolved = resolveTheme(mode);
  document.documentElement.dataset.theme = resolved;
  syncNativeCanvas(resolved);
}

export function setThemeMode(mode: ThemeMode) {
  try {
    if (mode === "system") window.localStorage.removeItem(THEME_KEY);
    else window.localStorage.setItem(THEME_KEY, mode);
  } catch {
    // Private mode / disabled storage: the change still applies for this session.
  }
  applyTheme(mode);
  window.dispatchEvent(new CustomEvent<ThemeMode>(THEME_CHANGE_EVENT, { detail: mode }));
}

/**
 * Apply the stored preference at startup and keep following the OS while the mode is
 * "system" (the boot script in index.html only resolves the first frame).
 */
export function initTheme() {
  applyTheme(getThemeMode());
  try {
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    media.addEventListener("change", () => {
      if (getThemeMode() !== "system") return;
      applyTheme("system");
      window.dispatchEvent(new CustomEvent<ThemeMode>(THEME_CHANGE_EVENT, { detail: "system" }));
    });
  } catch {
    // No matchMedia (very old webview): the explicit preference still works.
  }
}
