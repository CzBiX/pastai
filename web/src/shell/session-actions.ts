import { fork } from "../session/composer/actions";
import { closeTab, findHost, isShown, keepTab, layout, openTerminalUI, showTerminalUI } from "../state/app";
import type { Host } from "../state/host";
import {
  copyTab,
  type FileTab,
  filePath,
  findTab,
  type SessionTab,
  sessionTab,
  type Tab,
  terminalTab,
} from "../state/layout";
import { isBusy } from "../state/session-data";
import { attempt, showToast } from "../state/toast";
import { isRunning } from "../session/work/work";
import type { MenuItem } from "../ui/menu";
import { setDialog } from "./dialog-state";
import { setDrawerOpen, startTerminal } from "./sidebar-state";
import { tabInfo, TERMINAL_UI_ICON } from "./tab-info";

/** Lets the menu give the focus back first, so that the dialog can return it there too. */
const afterMenu = (open: () => void) => setTimeout(open, 50);

/** What can be done with a session, for its menus. */
export function sessionActions(host: Host, sessionId: string): MenuItem[] {
  const summary = host.list.sessions[sessionId];
  const tab = sessionTab(host.id, sessionId);
  const info = tabInfo(tab);
  const busy = isBusy(info) || info.status === "starting";
  const update = (change: { archived?: boolean; read?: boolean }) =>
    void attempt(host.request("sessions.update", { sessionId, ...change }));
  const archive: MenuItem = {
    label: summary?.archived ? "Unarchive" : "Archive",
    icon: "icon-[carbon--archive]",
    onSelect: () => update({ archived: !summary?.archived }),
  };
  if (summary?.unsupported) return [archive];
  // omp's terminal UI has it, and does these itself.
  const held = info.terminal ? { disabled: true, description: "Close the terminal UI first" } : {};
  return [
    {
      label: "Rename",
      icon: "icon-[carbon--edit]",
      ...held,
      onSelect: () => afterMenu(() => setDialog({ kind: "rename", host, sessionId })),
    },
    {
      label: "Regenerate title",
      icon: "icon-[carbon--renew]",
      ...held,
      onSelect: async () => {
        await attempt(
          host.request("session.rename", { sessionId, title: "" }).then(() => showToast("info", "Generating title…")),
        );
      },
    },
    {
      label: "Fork session",
      icon: "icon-[carbon--fork]",
      description: busy ? "Available when the session is idle" : undefined,
      disabled: busy,
      ...held,
      onSelect: async () => {
        if (await fork(host, sessionId)) setDrawerOpen(false);
      },
    },
    ...terminalUIActions(host, sessionId),
    ...terminalActions(host, info.cwd),
    ...(summary?.unread
      ? [{ label: "Mark as read", icon: "icon-[carbon--email]", onSelect: () => update({ read: true }) }]
      : []),
    ...(summary && !summary.unread
      ? [
          {
            label: "Mark as unread",
            icon: "icon-[carbon--email-new]",
            // On screen it would be read again at once.
            description: isShown(tab) ? "The session is on screen" : undefined,
            disabled: isShown(tab),
            onSelect: () => update({ read: false }),
          },
        ]
      : []),
    ...(summary
      ? [
          archive,
          {
            label: "Delete",
            icon: "icon-[carbon--trash-can]",
            danger: true,
            ...held,
            onSelect: () => afterMenu(() => setDialog({ kind: "delete", host, sessionId })),
          },
        ]
      : []),
  ];
}

/** Why a session cannot be opened in omp's terminal UI now: that ends its omp process. */
function terminalUIBlocked(host: Host, sessionId: string): string | undefined {
  const info = tabInfo(sessionTab(host.id, sessionId));
  if (isBusy(info) || info.status === "starting") return "Available when the session is idle";
  // Of others the daemon knows.
  const data = host.opened(sessionId)?.data;
  if (data?.state.heldElsewhere) return "The session is in use elsewhere";
  if (data?.agents.some(isRunning)) return "Available when the subagents are done";
  if (data?.jobs.some(isRunning)) return "Available when the background tasks are done";
  if (data?.btw?.turns.at(-1)?.status === "running") return "Available when the side question is answered";
  return undefined;
}

/** Hands a session to omp's terminal UI, or shows and closes that. */
function terminalUIActions(host: Host, sessionId: string): MenuItem[] {
  const { terminal } = tabInfo(sessionTab(host.id, sessionId));
  if (terminal) {
    const closing = host.terminals.isGone(terminal);
    const description = closing ? "It is closing" : undefined;
    return [
      {
        label: "Show terminal UI",
        icon: TERMINAL_UI_ICON,
        disabled: closing,
        description,
        onSelect: () => {
          showTerminalUI(host, { id: terminal, sessionId });
          setDrawerOpen(false);
        },
      },
      {
        label: "Close terminal UI",
        icon: "icon-[carbon--close]",
        disabled: closing,
        description,
        onSelect: () => closeTab(terminalTab(host.id, terminal, undefined, sessionId)),
      },
    ];
  }
  const blocked = terminalUIBlocked(host, sessionId);
  return [
    {
      label: "Open in terminal UI",
      icon: TERMINAL_UI_ICON,
      description: blocked,
      disabled: blocked !== undefined,
      onSelect: () => void attempt(openTerminalUI(host, sessionId).then(() => setDrawerOpen(false))),
    },
  ];
}

/** Opens a terminal in a directory; nothing when that is not known. */
export function terminalActions(host: Host, cwd: string): MenuItem[] {
  if (!cwd) return [];
  return [
    {
      label: "New terminal",
      icon: "icon-[carbon--terminal]",
      onSelect: () => void attempt(startTerminal(host, cwd)),
    },
  ];
}

/** What can be done with what a tab shows. */
export function tabActions(tab: Tab): MenuItem[] {
  if (tab.kind === "file") return fileActions(tab);
  const host = findHost(tab.hostId);
  if (!host) return [];
  if (tab.kind === "session") return [...sessionActions(host, tab.sessionId), ...copyActions(tab)];
  const { cwd } = tabInfo(tab);
  return [...terminalActions(host, cwd), ...copyDirectory(cwd)];
}

const copy = (text: string) =>
  void attempt(navigator.clipboard.writeText(text).then(() => showToast("info", "Copied")));

function fileActions(tab: FileTab): MenuItem[] {
  const path = filePath(tab);
  return [
    { label: "Copy path", description: path, icon: "icon-[carbon--copy]", onSelect: () => copy(path) },
    ...(tab.path === path
      ? []
      : [{ label: "Copy relative path", icon: "icon-[carbon--copy]", onSelect: () => copy(tab.path) }]),
  ];
}

/** Keeps a tab that is only previewed. */
export function keepActions(tab: Tab): MenuItem[] {
  const kept = copyTab(tab);
  const found = findTab(layout, tab);
  if (!found || !layout.panes[found.pane]!.tabs[found.index]!.preview) return [];
  return [
    {
      label: "Keep open",
      icon: "icon-[carbon--pin]",
      separated: true,
      onSelect: () => keepTab(kept),
    },
  ];
}

/** Shows a directory and copies its path. */
function copyDirectory(cwd: string): MenuItem[] {
  if (!cwd) return [];
  return [
    {
      label: "Copy directory path",
      description: cwd,
      icon: "icon-[carbon--folder]",
      separated: true,
      onSelect: () => copy(cwd),
    },
  ];
}

/** Shows where the session of a tab works, and copies that or its id. */
export function copyActions(tab: SessionTab): MenuItem[] {
  const { cwd } = tabInfo(tab);
  return [
    ...copyDirectory(cwd),
    {
      label: "Copy session ID",
      icon: "icon-[carbon--copy]",
      separated: !cwd,
      onSelect: () => copy(tab.sessionId),
    },
  ];
}
