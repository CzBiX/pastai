import { createEffect, flush, untrack } from "solid-js";
import { isShown, layout, openSession } from "../state/app";
import { findTab } from "../state/layout";
import { addsEntry, parsePath, tabPath, type View } from "../state/route";
import { focusedTab } from "./tab-info";
import { setDrawerOpen } from "./sidebar-state";

/** Shows the session the address names, opening it again when it was closed. */
function followAddress(): void {
  const tab = parsePath(location.pathname);
  if (tab) openSession(tab.hostId, tab.sessionId);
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

window.addEventListener("popstate", () => {
  setDrawerOpen(false);
  followAddress();
  flush();
  // An entry without a session cannot be shown while one is open.
  const path = tabPath(untrack(focusedTab));
  if (location.pathname !== path) history.replaceState(null, "", path);
});

/** Keeps the address at the focused session. */
export function createAddress(): void {
  createEffect(currentView, (view, before) => {
    const path = tabPath(view.tab);
    if (location.pathname === path) return;
    const left = before?.tab;
    if (addsEntry(path, before, !!left && !!findTab(layout, left))) history.pushState(null, "", path);
    else history.replaceState(null, "", path);
  });
}
