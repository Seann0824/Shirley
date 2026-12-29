import { useEffect, useState } from "react";

/** Running inside the Tauri webview (not a plain browser used for `npm run dev`). */
export const isDesktop = "__TAURI_INTERNALS__" in window;
export const isMacDesktop = isDesktop && /Mac/i.test(navigator.platform);

/**
 * Whether the native macOS traffic lights are floating over the webview
 * (`titleBarStyle: "Overlay"` in `tauri.conf.json`), so the top-left of the window has to
 * reserve a gutter (~88px) instead of being used by content.
 *
 * False in fullscreen — macOS moves the lights to the system layer, so the gutter would
 * simply be blank — and on every non-mac / plain-browser target. Fullscreen toggling comes
 * with a resize, so re-check `isFullscreen()` in the resize callback.
 */
export function useTrafficLightsInset(): boolean {
  const [fullscreen, setFullscreen] = useState(false);
  useEffect(() => {
    if (!isMacDesktop) return;
    let unlisten: (() => void) | undefined;
    let disposed = false;
    void (async () => {
      const { getCurrentWindow } = await import("@tauri-apps/api/window");
      const win = getCurrentWindow();
      const sync = async () => {
        try {
          const next = await win.isFullscreen();
          if (!disposed) setFullscreen(next);
        } catch { /* if unavailable, treat as not fullscreen */ }
      };
      await sync();
      unlisten = await win.onResized(() => void sync());
    })();
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);
  return isMacDesktop && !fullscreen;
}
