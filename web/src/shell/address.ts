import { createEffect, flush, untrack } from "solid-js";
import { isEnded, isShown, layout, showTab, wasReplaced } from "../state/app";
import { findTab } from "../state/layout";
import { addsEntry, parsePath, pathOf, tabPath, type View } from "../state/route";
import { focusedTab } from "./tab-info";
import { closeDrawers } from "./sidebar-state";

/** Shows the tab the address names, opening it again when it was closed. */
function followAddress(path = pathOf(location)): void {
  const tab = parsePath(path);
  if (tab) showTab(tab);
}

// Before the first render, so that the stored tab does not show up first.
followAddress();
flush();

const currentView = (): View => ({
  tab: focusedTab(),
  shown: layout.panes.flatMap(pane => {
    const tab = pane.tabs[pane.active];
    return tab && isShown(tab) ? [tabPath(tab)] : [];
  }),
});

/** Set while the history moves to an entry of the session already shown. */
let settling = false;

/**
 * Puts a path in the current history entry. When the entry before or after it already has that path,
 * it moves there instead: two equal entries in a row would make Back or Forward do nothing.
 * Browsers without the Navigation API get the equal entries.
 */
function settleOn(path: string): void {
  if ("navigation" in window) {
    const entries = navigation.entries();
    const at = navigation.currentEntry?.index ?? -1;
    const step = [-1, 1].find(offset => {
      const entry = at < 0 ? undefined : entries[at + offset];
      return entry?.sameDocument && entry.url && pathOf(new URL(entry.url)) === path;
    });
    if (step) {
      settling = true;
      history.go(step);
      return;
    }
  }
  history.replaceState(null, "", path);
}

window.addEventListener("popstate", () => {
  if (settling) {
    // The page leads here: what was closed meanwhile must not open again.
    settling = false;
    flush();
  } else {
    closeDrawers();
    const tab = parsePath(pathOf(location));
    if (tab && !untrack(() => isEnded(tab))) showTab(tab);
    flush();
  }
  // An entry without a tab cannot be shown while one is open.
  const path = tabPath(untrack(focusedTab));
  if (pathOf(location) !== path) history.replaceState(null, "", path);
});

// A notification was clicked: public/notifications.js picked this page to show its session.
navigator.serviceWorker?.addEventListener("message", (event: MessageEvent<{ open?: string }>) => {
  if (!event.data.open) return;
  closeDrawers();
  followAddress(event.data.open);
});

/** Keeps the address at the focused tab. */
export function createAddress(): void {
  createEffect(currentView, (view, before) => {
    const path = tabPath(view.tab);
    if (settling || pathOf(location) === path) return;
    const left = before?.tab;
    const reachable = !!left && (!!findTab(layout, left) || wasReplaced(left));
    if (addsEntry(path, before, reachable)) history.pushState(null, "", path);
    else settleOn(path);
  });
}
