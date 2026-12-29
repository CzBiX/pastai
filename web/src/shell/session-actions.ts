import { fork } from "../session/composer/actions";
import { findHost, isShown, keepTab, layout } from "../state/app";
import type { Host } from "../state/host";
import { copyTab, type FileTab, filePath, findTab, type SessionTab, sessionTab, type Tab } from "../state/layout";
import { isBusy } from "../state/session-data";
import { attempt, showToast } from "../state/toast";
import type { MenuItem } from "../ui/menu";
import { setDialog } from "./dialog-state";
import { setDrawerOpen, startTerminal } from "./sidebar-state";
import { tabInfo } from "./tab-info";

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
  return [
    {
      label: "Rename",
      icon: "icon-[carbon--edit]",
      onSelect: () => afterMenu(() => setDialog({ kind: "rename", host, sessionId })),
    },
    {
      label: "Regenerate title",
      icon: "icon-[carbon--renew]",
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
      onSelect: async () => {
        if (await fork(host, sessionId)) setDrawerOpen(false);
      },
    },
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
            onSelect: () => afterMenu(() => setDialog({ kind: "delete", host, sessionId })),
          },
        ]
      : []),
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
