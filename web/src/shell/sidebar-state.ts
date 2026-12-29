import { createSignal, createStore, snapshot } from "solid-js";
import { openSession, showTab } from "../state/app";
import type { Host } from "../state/host";
import { type Tab, terminalTab } from "../state/layout";

const KEY = "pastai.sidebar";
export const MIN_WIDTH = 220;
export const MAX_WIDTH = 480;

interface SidebarState {
  width: number;
  collapsed: boolean;
  /** Workspaces folded by the user, as "hostId:path". */
  folded: Record<string, boolean>;
}

function load(): SidebarState {
  const state: SidebarState = { width: 280, collapsed: false, folded: {} };
  try {
    const stored = JSON.parse(localStorage.getItem(KEY) ?? "{}") as Partial<SidebarState>;
    if (typeof stored.width === "number") state.width = Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, stored.width));
    state.collapsed = stored.collapsed === true;
    state.folded = { ...stored.folded };
  } catch {
    // Not ours: use the defaults.
  }
  return state;
}

const [sidebar, setSidebar] = createStore<SidebarState>(load());
export { sidebar };

export function changeSidebar(change: (state: SidebarState) => void): void {
  setSidebar(draft => {
    change(draft);
    localStorage.setItem(KEY, JSON.stringify(snapshot(draft)));
  });
}

/** The sidebar of a phone. */
export const [drawerOpen, setDrawerOpen] = createSignal(false);

/** The files and changes of a phone. */
export const [filesDrawerOpen, setFilesDrawerOpen] = createSignal(false);

export function closeDrawers(): void {
  setDrawerOpen(false);
  setFilesDrawerOpen(false);
}

export function goTo(hostId: string, sessionId: string): void {
  openSession(hostId, sessionId);
  setDrawerOpen(false);
}

export async function startSession(host: Host, cwd: string): Promise<void> {
  goTo(host.id, await host.create(cwd));
}

export function goToTerminal(host: Host, terminalId: string, cwd: string, after?: Tab): void {
  showTab(terminalTab(host.id, terminalId, cwd), after);
  setDrawerOpen(false);
}

/** Opens a new terminal, next to the tab `after` if one is given. */
export async function startTerminal(host: Host, cwd: string, after?: Tab): Promise<void> {
  const terminal = await host.terminals.create(cwd);
  goToTerminal(host, terminal.id, terminal.cwd, after);
}
