import { createSignal, createStore, snapshot } from "solid-js";
import { pair as pairWith } from "../lib/connection";
import type { SessionEvent, SessionSummary } from "../protocol.gen";
import { Host, type HostRecord, type Session } from "./host";
import * as tabs from "./layout";
import { findTab, type Layout, sessionTab, type Tab, tabKey } from "./layout";
import { notify } from "./notifications";
import { tabPath } from "./route";
import { isMobile } from "./ui";

const HOSTS = "pastai.hosts";
const LAYOUT = "pastai.layout";

function loadHosts(): HostRecord[] {
  try {
    const records: unknown = JSON.parse(localStorage.getItem(HOSTS) ?? "[]");
    return Array.isArray(records) ? records : [];
  } catch {
    return [];
  }
}

const [hosts, setHosts] = createSignal<Host[]>(loadHosts().map(record => new Host(record, moved, notifyAttention)));
const [layout, setLayout] = createStore<Layout>(tabs.parseLayout(localStorage.getItem(LAYOUT)) ?? tabs.emptyLayout());
export { hosts, layout };

export const findHost = (id: string): Host | undefined => hosts().find(host => host.id === id);

/** Pairs this device with a daemon, or pairs it again after it was revoked. */
export async function pair(url: string, token: string, deviceName: string): Promise<void> {
  const hello = await pairWith(url, token, deviceName);
  const record: HostRecord = { id: hello.hostId, name: hello.hostName, url, credential: hello.credential! };
  removeHost(record.id);
  const records = [...loadHosts(), record];
  localStorage.setItem(HOSTS, JSON.stringify(records));
  const host = new Host(record, moved, notifyAttention);
  setHosts(list => [...list.filter(other => other.id !== record.id), host]);
}

/** Forgets a daemon and its credential. */
export function removeHost(id: string): void {
  hosts()
    .find(host => host.id === id)
    ?.close();
  localStorage.setItem(HOSTS, JSON.stringify(loadHosts().filter(record => record.id !== id)));
  setHosts(list => list.filter(host => host.id !== id));
}

/** The preview that the last change of the layout replaced. */
let replaced: Tab | undefined;

/** Whether a tab is gone because another session took its place, not because it was closed. */
export const wasReplaced = (tab: Tab): boolean => replaced !== undefined && tabKey(replaced) === tabKey(tab);

export function changeLayout(change: (layout: Layout) => void): void {
  replaced = undefined;
  setLayout(draft => {
    change(draft);
    localStorage.setItem(LAYOUT, JSON.stringify(snapshot(draft)));
  });
}

export const tabOf = (session: Session): Tab => sessionTab(session.host.id, session.id);

/** Whether closing a tab would lose what was typed there. */
const losesInput = (tab: Tab): boolean => findHost(tab.hostId)?.losesInput(tab.sessionId) ?? false;

/** Lets go of what a closed tab showed. */
const release = (tab: Tab): void => findHost(tab.hostId)?.release(tab.sessionId);

/** Shows a tab. When it is not open yet it gets a preview, which the next one replaces unless it is kept. */
export function showTab(tab: Tab, after?: Tab): void {
  changeLayout(draft => {
    replaced = tabs.openTab(draft, tab, { after, preview: true, mustKeep: losesInput });
  });
  if (replaced) release(replaced);
}

/** Shows a session. Its preview stays only once a message or an answer is sent. */
export const openSession = (hostId: string, sessionId: string, after?: Session): void =>
  showTab(sessionTab(hostId, sessionId), after && tabOf(after));

export const keepTab = (tab: Tab): void => changeLayout(draft => tabs.keepTab(draft, tab));

export function closeTab(tab: Tab): void {
  changeLayout(draft => tabs.closeTab(draft, tab));
  release(tab);
}

export const splitTab = (tab: Tab): void => changeLayout(draft => tabs.splitTab(draft, tab));
export const moveTab = (tab: Tab, pane: string, index: number): void =>
  changeLayout(draft => tabs.moveTab(draft, tab, pane, index));

/** Whether a tab is on screen. */
export function isShown(tab: Tab): boolean {
  const found = findTab(layout, tab);
  if (!found || layout.panes[found.pane]!.active !== found.index) return false;
  return !isMobile() || found.pane === layout.focused;
}

/**
 * The conversation went on in another session: follow it when it is on screen.
 * A deleted one loses its tab; the new session takes its place only when no other tab is left.
 */
function moved(from: Session, event: SessionEvent): void {
  const tab = tabOf(from);
  const { newSessionId } = event;
  const deleted = event.reason === "deleted";
  if (newSessionId && (!deleted || tabs.isOnlyTab(layout, tab))) {
    const background = !isShown(tab);
    changeLayout(draft => tabs.openTab(draft, sessionTab(from.host.id, newSessionId), { after: tab, background }));
  }
  if (deleted) {
    from.setDraft("");
    closeTab(tab);
  }
}

/** Only sessions open in a tab notify; the others show up in the sidebar. */
function notifyAttention(host: Host, session: SessionSummary): void {
  const tab = sessionTab(host.id, session.id);
  if (!findTab(layout, tab)) return;
  const path = tabPath(tab);
  const news =
    session.status === "needs_input"
      ? "Waiting for your input"
      : session.status === "error"
        ? "Turn failed"
        : "Turn finished";
  void notify({
    title: sessionTitle(session),
    body: `${news} · ${host.record.name}`,
    path,
    tag: `${path}#${session.status}-${session.modifiedAt}`,
    open: () => openSession(host.id, session.id),
  });
}

/** What a session is called while it may have no title. */
export function sessionTitle(summary: Pick<SessionSummary, "title" | "preview"> | undefined): string {
  return summary?.title || summary?.preview || "New session";
}
