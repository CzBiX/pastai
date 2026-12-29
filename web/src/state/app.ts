import { createSignal, createStore, snapshot } from "solid-js";
import { pair as pairWith } from "../lib/connection";
import type { SessionEvent, SessionSummary } from "../protocol.gen";
import { Host, type HostRecord, type Session } from "./host";
import {
  closeTab,
  emptyLayout,
  findTab,
  isOnlyTab,
  keepTab,
  type Layout,
  moveTab,
  openTab,
  parseLayout,
  splitTab,
  type Tab,
} from "./layout";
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
const [layout, setLayout] = createStore<Layout>(parseLayout(localStorage.getItem(LAYOUT)) ?? emptyLayout());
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
export const wasReplaced = (tab: Tab): boolean =>
  replaced?.hostId === tab.hostId && replaced.sessionId === tab.sessionId;

export function changeLayout(change: (layout: Layout) => void): void {
  replaced = undefined;
  setLayout(draft => {
    change(draft);
    localStorage.setItem(LAYOUT, JSON.stringify(snapshot(draft)));
  });
}

export const tabOf = (session: Session): Tab => ({ hostId: session.host.id, sessionId: session.id });

/** Shows a session. When it has no tab yet it gets a preview, which stays only once a message or an answer is sent. */
export function openSession(hostId: string, sessionId: string, after?: Session): void {
  changeLayout(draft => {
    replaced = openTab(
      draft,
      { hostId, sessionId },
      {
        after: after && tabOf(after),
        preview: true,
        mustKeep: tab => findHost(tab.hostId)?.losesInput(tab.sessionId) ?? false,
      },
    );
  });
  if (replaced) findHost(replaced.hostId)?.release(replaced.sessionId);
}

export const keepSession = (tab: Tab): void => changeLayout(draft => keepTab(draft, tab));

export function closeSession(tab: Tab): void {
  changeLayout(draft => closeTab(draft, tab));
  findHost(tab.hostId)?.release(tab.sessionId);
}

export const splitSession = (tab: Tab): void => changeLayout(draft => splitTab(draft, tab));
export const moveSession = (tab: Tab, pane: string, index: number): void =>
  changeLayout(draft => moveTab(draft, tab, pane, index));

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
  if (newSessionId && (!deleted || isOnlyTab(layout, tab))) {
    const background = !isShown(tab);
    changeLayout(draft =>
      openTab(draft, { hostId: from.host.id, sessionId: newSessionId }, { after: tab, background }),
    );
  }
  if (deleted) {
    from.setDraft("");
    closeSession(tab);
  }
}

/** Only sessions open in a tab notify; the others show up in the sidebar. */
function notifyAttention(host: Host, session: SessionSummary): void {
  const tab = { hostId: host.id, sessionId: session.id };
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
