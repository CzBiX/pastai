import { createSignal, createStore, snapshot, untrack } from "solid-js";
import { pair as pairWith } from "../lib/connection";
import type { SessionEvent, SessionSummary } from "../protocol.gen";
import type { FileDocument } from "./document";
import { Host, type HostRecord, type Session } from "./host";
import * as tabs from "./layout";
import {
  type FileTab,
  type FileView,
  filePath,
  fileTab,
  findTab,
  type Layout,
  sessionTab,
  type Tab,
  tabKey,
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

/** The last preview that another tab replaced, until it is closed in another way. */
let replaced: Tab | undefined;

/** Whether a tab is gone because another session took its place, not because it was closed. */
export const wasReplaced = (tab: Tab): boolean => replaced !== undefined && tabKey(replaced) === tabKey(tab);

export function changeLayout(change: (layout: Layout) => void): void {
  setLayout(draft => {
    change(draft);
    localStorage.setItem(LAYOUT, JSON.stringify(snapshot(draft)));
  });
}

export const tabOf = (session: Session): Tab => sessionTab(session.host.id, session.id);

/** The file behind a tab. Opening it is not something to track. */
export function tabDocument(tab: FileTab): FileDocument | undefined {
  const host = findHost(tab.hostId);
  const { cwd } = tab;
  const path = filePath(tab);
  return host && untrack(() => host.document(cwd, path));
}

/** Whether closing a tab would lose what was typed there. */
function losesInput(tab: Tab): boolean {
  switch (tab.kind) {
    case "session":
      return findHost(tab.hostId)?.losesInput(tab.sessionId) ?? false;
    case "file":
      return tabDocument(tab)?.state.unsaved ?? false;
  }
}

/** Lets go of what a closed tab showed. */
function release(tab: Tab): void {
  const host = findHost(tab.hostId);
  switch (tab.kind) {
    case "session":
      return host?.release(tab.sessionId);
    case "file":
      return host?.closeDocument(filePath(tab));
  }
}

/** Shows a tab. When it is not open yet it gets a preview, which the next one replaces unless it is kept. */
export function showTab(tab: Tab, after?: Tab): void {
  openInPlace(draft => tabs.openTab(draft, tab, { after, preview: true, mustKeep: losesInput }));
}

/** Opens a tab, and lets go of the preview it replaced. */
function openInPlace(open: (layout: Layout) => Tab | undefined): void {
  let gone: Tab | undefined;
  changeLayout(draft => void (gone = open(draft)));
  if (!gone) return;
  replaced = gone;
  release(gone);
}

/** Shows a session. Its preview stays only once a message or an answer is sent. */
export const openSession = (hostId: string, sessionId: string, after?: Session): void =>
  showTab(sessionTab(hostId, sessionId), after && tabOf(after));

/** Shows a file. A changed one can open as its diff; `line` is scrolled to. */
export function openFile(hostId: string, cwd: string, path: string, view?: FileView, line?: number): void {
  const tab = fileTab(hostId, cwd, path, view);
  showTab(tab);
  setFileView(tab, view);
  const document = tabDocument(tab);
  if (document && line) document.goTo(line);
}

export const setFileView = (tab: FileTab, view: FileView | undefined): void =>
  changeLayout(draft => {
    const found = findTab(draft, tab);
    const shown = found && draft.panes[found.pane]!.tabs[found.index]!;
    if (shown?.kind !== "file") return;
    if (view) shown.view = view;
    else delete shown.view;
  });

/** Shows a session while a tab beside it stays on screen, if there is more than one pane. */
export function openSessionBeside(hostId: string, sessionId: string, companion: Tab): void {
  const options = { preview: true, mustKeep: losesInput };
  const tab = sessionTab(hostId, sessionId);
  openInPlace(draft =>
    isMobile() ? tabs.openTab(draft, tab, options) : tabs.openBeside(draft, tab, companion, options),
  );
}

export const keepTab = (tab: Tab): void => changeLayout(draft => tabs.keepTab(draft, tab));

/** Tabs to close whose text is not saved: the user is asked, one after the other. */
const [closingTabs, setClosingTabs] = createSignal<FileTab[]>([]);
export { closingTabs };

export function closeTab(tab: Tab): void {
  if (tab.kind === "file" && losesInput(tab)) {
    const copy = tabs.copyTab(tab) as FileTab;
    setClosingTabs(list => (list.some(other => tabKey(other) === tabKey(copy)) ? list : [...list, copy]));
  } else dropTab(tab);
}

export const cancelClosing = (tab: Tab): void =>
  void setClosingTabs(list => list.filter(other => tabKey(other) !== tabKey(tab)));

/** Closes a tab with what is not saved. */
export function dropTab(tab: Tab): void {
  cancelClosing(tab);
  if (wasReplaced(tab)) replaced = undefined;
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
