import { createEffect } from "solid-js";
import { isMobile, isTouch } from "../state/ui";

/**
 * Lets Android's Back close an overlay instead of leaving the session. Of several open ones, the last
 * opened goes first. Browsers without CloseWatcher do not get this.
 */
export function closeOnBack(open: () => boolean, close: () => void): void {
  if (!("CloseWatcher" in window)) return;
  createEffect(
    // On a PC only Esc would trigger it, which the overlays handle themselves.
    () => open() && (isMobile() || isTouch()),
    watched => {
      if (!watched) return;
      const watcher = new CloseWatcher();
      watcher.onclose = () => close();
      // One left behind would swallow a later Back.
      return () => watcher.destroy();
    },
  );
}
