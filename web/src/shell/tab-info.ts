import { untrack } from "solid-js";
import type { SessionStatus } from "../protocol.gen";
import { findHost, isShown, layout, sessionTitle, severalHosts, tabDocument } from "../state/app";
import type { Session } from "../state/host";
import { findTab, type SessionTab, sessionTab, type Tab } from "../state/layout";
import { baseName } from "./text";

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

export const TERMINAL_UI_ICON = "icon-[carbon--terminal-3270]";

export interface TabInfo {
  title: string;
  status: SessionStatus;
  cwd: string;
  /** Shown in place of the status, for what is not a session. */
  icon?: string;
  /** It has edits that are not saved. */
  unsaved?: boolean;
  /** Second line of a list, and of the tooltip. */
  detail?: string;
  /** The name of its host, when there are several. */
  host?: string;
  /** The terminal in which omp's terminal UI has the session. */
  terminal?: string;
}

/** What a tab shows. A folded session is not in the list, so its own state answers. */
export function tabInfo(tab: Tab): TabInfo {
  return { ...contentInfo(tab), host: severalHosts() ? findHost(tab.hostId)?.name() : undefined };
}

function contentInfo(tab: Tab): TabInfo {
  const host = findHost(tab.hostId);
  if (tab.kind === "file") {
    return {
      title: baseName(tab.path),
      status: "idle",
      cwd: tab.cwd,
      icon: "icon-[carbon--document]",
      unsaved: tabDocument(tab)?.state.unsaved,
      detail: tab.path,
    };
  }
  if (tab.kind === "terminal") {
    const terminal = host?.terminals.find(tab.terminalId);
    const sessionId = terminal?.sessionId ?? tab.sessionId;
    if (sessionId) {
      const session = sessionTab(tab.hostId, sessionId);
      const open = host?.list.sessions[sessionId] || findTab(layout, session);
      return {
        title: open ? tabInfo(session).title : "New session",
        status: "idle",
        cwd: terminal?.cwd ?? tab.cwd ?? "",
        icon: TERMINAL_UI_ICON,
        detail: "Terminal UI",
      };
    }
    return {
      title: terminal?.title ?? "Terminal",
      status: "idle",
      cwd: terminal?.cwd ?? tab.cwd ?? "",
      icon: terminal?.commit ? "icon-[carbon--commit]" : "icon-[carbon--terminal]",
    };
  }
  const list = host?.list;
  const summary = list?.sessions[tab.sessionId];
  if (summary) {
    const { status, cwd, terminal } = summary;
    return { title: sessionTitle(summary), status, cwd, terminal };
  }
  const state = list?.loaded || isShown(tab) ? tabSession(tab)?.data.state : undefined;
  return {
    title: state?.title || "New session",
    status: state?.status ?? "idle",
    cwd: state?.cwd ?? "",
    terminal: state?.terminal,
  };
}

/** Where a tab belongs, below its title. */
export const tabPlace = ({ detail, cwd, host }: TabInfo): string =>
  [detail ?? baseName(cwd), host].filter(Boolean).join(" · ");

/** Text shown when pointing at a tab. */
export function tabTooltip({ title, detail, cwd, host }: TabInfo): string {
  // The path of a file says its name.
  return [detail?.includes(title) ? undefined : title, detail, cwd, host].filter(Boolean).join("\n");
}
