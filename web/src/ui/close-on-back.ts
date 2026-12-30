import { createEffect } from "solid-js";
import { inApp } from "../lib/android";
import { isMobile, isTouch } from "../state/ui";

/** The open overlays of the Android app, in the order they opened. A WebView gives Back to the app, not to CloseWatcher. */
const overlays: { close: () => void }[] = [];

/** Closes the overlay that opened last; false when none is open. */
export function closeTopOverlay(): boolean {
  const top = overlays.at(-1);
  top?.close();
  return top !== undefined;
}

/**
 * Lets Android's Back close an overlay instead of leaving the session. Of several open ones, the last
 * opened goes first. Browsers without CloseWatcher do not get this.
 */
export function closeOnBack(open: () => boolean, close: () => void): void {
  if (!inApp && !("CloseWatcher" in window)) return;
  createEffect(
    // On a PC only Esc would trigger it, which the overlays handle themselves.
    () => open() && (isMobile() || isTouch()),
    watched => {
      if (!watched) return;
      if (inApp) {
        const overlay = { close };
        overlays.push(overlay);
        return () => void overlays.splice(overlays.indexOf(overlay), 1);
      }
      const watcher = new CloseWatcher();
      watcher.onclose = () => close();
      // One left behind would swallow a later Back.
      return () => watcher.destroy();
    },
  );
}
