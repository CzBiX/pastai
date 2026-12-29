import { untrack } from "solid-js";
import type { SessionStatus } from "../protocol.gen";
import { findHost, isShown, layout, sessionTitle } from "../state/app";
import type { Session } from "../state/host";
import type { SessionTab, Tab } from "../state/layout";

/** The tab in front of the focused pane. */
export function focusedTab(): Tab | undefined {
  const pane = layout.panes[layout.focused]!;
  return pane.tabs[pane.active];
}

/** The live state behind the tab of a session. Opening it is not something to track. */
export function tabSession(tab: SessionTab): Session | undefined {
  const host = findHost(tab.hostId);
  const { sessionId } = tab;
  return host && untrack(() => host.session(sessionId));
}

export interface TabInfo {
  title: string;
  status: SessionStatus;
  cwd: string;
}

/** What a tab shows. A folded session is not in the list, so its own state answers. */
export function tabInfo(tab: Tab): TabInfo {
  const list = findHost(tab.hostId)?.list;
  const summary = list?.sessions[tab.sessionId];
  if (summary) return { title: sessionTitle(summary), status: summary.status, cwd: summary.cwd };
  const state = list?.loaded || isShown(tab) ? tabSession(tab)?.data.state : undefined;
  return { title: state?.title || "New session", status: state?.status ?? "idle", cwd: state?.cwd ?? "" };
}
