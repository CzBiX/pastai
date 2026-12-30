import { createSignal, createStore, snapshot, untrack } from "solid-js";
import { pair as pairWith } from "../lib/connection";
import type { GitPart, SessionEvent, SessionSummary, TabList, Terminal } from "../protocol.gen";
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
  type TerminalTab,
  terminalTab,
} from "./layout";
import { notify } from "./notifications";
import { tabPath } from "./route";
import { attempt } from "./toast";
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

const saveHosts = (records: HostRecord[]): void => localStorage.setItem(HOSTS, JSON.stringify(records));

const connect = (record: HostRecord): Host => new Host(record, moved, notifyAttention, renamed, mergeTabs);

const [hosts, setHosts] = createSignal<Host[]>(loadHosts().map(connect));
const [layout, setLayout] = createStore<Layout>(tabs.parseLayout(localStorage.getItem(LAYOUT)) ?? tabs.emptyLayout());
export { hosts, layout };

/** Whether things have to say which host they are on. */
export const severalHosts = (): boolean => hosts().length > 1;

export const findHost = (id: string): Host | undefined => hosts().find(host => host.id === id);

/** Pairs this device with a daemon, or pairs it again after it was revoked. */
export async function pair(url: string, token: string, deviceName: string): Promise<void> {
  const hello = await pairWith(url, token, deviceName);
  const record: HostRecord = {
    id: hello.hostId,
    name: hello.hostTitle || hello.hostName,
    url,
    credential: hello.credential!,
  };
  // A daemon that was set up anew has another id: its old entry is of no use.
  const useless = hosts()
    .filter(host => host.id !== record.id && host.record.url === url && host.connection.status() === "unauthorized")
    .map(host => host.id);
  /** Keeps the place of a host that is paired again. */
  const place = <T extends { id: string }>(list: T[], item: T): T[] => {
    const rest = list.filter(other => !useless.includes(other.id));
    const at = rest.findIndex(other => other.id === item.id);
    return at < 0 ? [...rest, item] : rest.with(at, item);
  };
  for (const host of hosts()) if (host.id === record.id || useless.includes(host.id)) host.close();
  saveHosts(place(loadHosts(), record));
  const host = connect(record);
  setHosts(list => place(list, host));
}

/** Forgets a daemon, its credential and its tabs. What was not sent or saved there is kept for when it is paired again. */
export function removeHost(id: string): void {
  // First, so that its tabs stay open on the other devices.
  findHost(id)?.close();
  changeLayout(draft => {
    const gone = draft.panes.flatMap(pane => pane.tabs.filter(tab => tab.hostId === id).map(tabs.copyTab));
    for (const tab of gone) tabs.closeTab(draft, tab);
    delete draft.shared?.[id];
  });
  setClosingTabs(list => list.filter(({ tab }) => tab.hostId !== id));
  saveHosts(loadHosts().filter(record => record.id !== id));
  setHosts(list => list.filter(host => host.id !== id));
}

function renamed(host: Host): void {
  saveHosts(loadHosts().map(record => (record.id === host.id ? { ...record, name: host.record.name } : record)));
}

/** The last preview that another tab replaced, until it is closed in another way. */
let replaced: Tab | undefined;

/** Whether a tab is gone because another session took its place, not because it was closed. */
export const wasReplaced = (tab: Tab): boolean => replaced !== undefined && tabKey(replaced) === tabKey(tab);

export function changeLayout(change: (layout: Layout) => void): void {
  let changed!: Layout;
  setLayout(draft => {
    change(draft);
    changed = snapshot(draft);
  });
  localStorage.setItem(LAYOUT, JSON.stringify(changed));
  for (const host of untrack(hosts)) host.tabs.push(changed);
}

/** Follows what other devices opened and closed. */
function mergeTabs(host: Host, list: TabList): void {
  let closed: Tab[] = [];
  changeLayout(draft => void (closed = tabs.mergeTabs(draft, host.id, list.tabs, losesInput)));
  for (const tab of closed) {
    cancelClosing(tab);
    release(tab);
  }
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
    case "terminal":
      return false;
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
    case "terminal":
      // Its view detaches from it.
      return;
  }
}

/**
 * Shows a tab. When it is not open yet it gets a preview, which the next one replaces unless it is kept.
 * A terminal is no preview: closing its tab ends it.
 */
export function showTab(tab: Tab, after?: Tab): void {
  openInPlace(draft => tabs.openTab(draft, tab, { after, preview: tab.kind !== "terminal", mustKeep: losesInput }));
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

/** Shows what changed in a file, or only what is staged or not. */
export function openDiff(hostId: string, cwd: string, path: string, part?: GitPart): void {
  const tab = fileTab(hostId, cwd, path, "diff");
  showTab(tab);
  setFileView(tab, "diff", part);
}

export const setFileView = (tab: FileTab, view: FileView | undefined, part?: GitPart): void =>
  changeLayout(draft => {
    const found = findTab(draft, tab);
    const shown = found && draft.panes[found.pane]!.tabs[found.index]!;
    if (shown?.kind !== "file") return;
    if (view) shown.view = view;
    else delete shown.view;
    if (part) shown.part = part;
    else delete shown.part;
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

/** Whether a tab shows a terminal that was closed and has no tab any more: there is nothing to go back to. */
export const isEnded = (tab: Tab): boolean =>
  tab.kind === "terminal" && !findTab(layout, tab) && (findHost(tab.hostId)?.terminals.isGone(tab.terminalId) ?? false);

/** A tab to close, and what the user has to be asked about it. */
export type ClosingTab =
  /** Its text is not saved. */
  | { tab: FileTab; program?: undefined }
  /** A program runs in it; in a terminal UI, that is omp while its agent works. */
  | { tab: TerminalTab; program: string };

/** The user is asked about one after the other. */
const [closingTabs, setClosingTabs] = createSignal<ClosingTab[]>([]);
export { closingTabs };

const ask = (closing: ClosingTab): void =>
  void setClosingTabs(list =>
    list.some(other => tabKey(other.tab) === tabKey(closing.tab)) ? list : [...list, closing],
  );

export const cancelClosing = (tab: Tab): void =>
  void setClosingTabs(list => list.filter(other => tabKey(other.tab) !== tabKey(tab)));

/** Closes a tab, after a question if something would be lost. A terminal ends with its tab, and needs none for that. */
export function closeTab(tab: Tab): void {
  const copy = tabs.copyTab(tab);
  if (copy.kind === "file" && losesInput(copy)) ask({ tab: copy });
  else if (copy.kind === "terminal") void attempt(endTerminal(copy, false));
  else dropTab(copy);
}

/** Closes a tab with what would be lost. */
export function discardTab(tab: Tab): void {
  cancelClosing(tab);
  if (tab.kind === "terminal") void attempt(endTerminal(tabs.copyTab(tab) as TerminalTab, true));
  else dropTab(tab);
}

async function endTerminal(tab: TerminalTab, force: boolean): Promise<void> {
  const terminals = findHost(tab.hostId)?.terminals;
  const program = terminals && !terminals.isGone(tab.terminalId) && (await terminals.close(tab.terminalId, force));
  if (program) ask({ tab, program });
  else {
    cancelClosing(tab);
    const { sessionId = terminals?.find(tab.terminalId)?.sessionId } = tab;
    changeLayout(draft => tabs.leaveTerminal(draft, { ...tab, sessionId }, false));
  }
}

/** Opens a session in omp's terminal UI, next to its own tab, or shows that it is. */
export async function openTerminalUI(host: Host, sessionId: string): Promise<void> {
  showTerminalUI(host, await host.terminals.openSession(sessionId));
}

/** Shows a terminal, next to the tab of its session if it has one. */
export function showTerminalUI(host: Host, terminal: Pick<Terminal, "id" | "sessionId"> & { cwd?: string }): void {
  const session = sessionTab(host.id, terminal.sessionId!);
  // It is where the conversation goes on later.
  keepTab(session);
  showTab(terminalTab(host.id, terminal.id, terminal.cwd, terminal.sessionId), session);
}

/** The tabs of terminal UIs that ended, or whose session is not known yet. */
export const staleTerminalTabs = (): TerminalTab[] =>
  layout.panes.flatMap(pane =>
    pane.tabs.filter((tab): tab is TerminalTab => {
      const terminals = tab.kind === "terminal" ? findHost(tab.hostId)?.terminals : undefined;
      if (tab.kind !== "terminal" || !terminals) return false;
      if (!tab.sessionId) return terminals.find(tab.terminalId)?.sessionId !== undefined;
      return terminals.isGone(tab.terminalId);
    }),
  );

/** Notes the session of a terminal UI, or goes back to it when that ended. */
export function settleTerminalTab(tab: TerminalTab): void {
  const host = findHost(tab.hostId);
  const known = host?.terminals.find(tab.terminalId);
  // One that was deleted there has left the list before.
  const exists = !host?.list.loaded || (tab.sessionId !== undefined && host.list.sessions[tab.sessionId] !== undefined);
  if (!known) cancelClosing(tab);
  changeLayout(draft => {
    if (!known) return tabs.leaveTerminal(draft, tab, exists);
    const found = findTab(draft, tab);
    if (found) (draft.panes[found.pane]!.tabs[found.index] as TerminalTab).sessionId = known.sessionId;
  });
}

function dropTab(tab: Tab): void {
  cancelClosing(tab);
  if (wasReplaced(tab)) replaced = undefined;
  changeLayout(draft => tabs.closeTab(draft, tab));
  release(tab);
}

export const splitTab = (tab: Tab): void => changeLayout(draft => tabs.splitTab(draft, tab));
export function moveTab(tab: Tab, pane: string, index: number): void {
  findHost(tab.hostId)?.tabs.moved(tab);
  changeLayout(draft => tabs.moveTab(draft, tab, pane, index));
}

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
    body: `${news} · ${untrack(host.name)}`,
    path,
    tag: `${path}#${session.status}-${session.modifiedAt}`,
    open: () => openSession(host.id, session.id),
  });
}

/** What a session is called while it may have no title. */
export function sessionTitle(summary: Pick<SessionSummary, "title" | "preview"> | undefined): string {
  return summary?.title || summary?.preview || "New session";
}
