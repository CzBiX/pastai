import type { ForkResult } from "../protocol.gen";
import { isShown, keepSession, layout, openSession } from "../state/app";
import type { Host } from "../state/host";
import { findTab, type Tab } from "../state/layout";
import { isBusy } from "../state/session-data";
import { attempt, showToast } from "../state/toast";
import type { MenuItem } from "../ui/menu";
import { setDialog } from "./dialog-state";
import { setDrawerOpen } from "./sidebar-state";
import { tabInfo } from "./tab-info";

/** Lets the menu give the focus back first, so that the dialog can return it there too. */
const afterMenu = (open: () => void) => setTimeout(open, 50);

/** What can be done with a session, for its menus. */
export function sessionActions(host: Host, sessionId: string): MenuItem[] {
  const summary = host.list.sessions[sessionId];
  const tab = { hostId: host.id, sessionId };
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
        showToast("info", "Forking session…");
        const fork = await attempt(host.request<ForkResult>("session.fork", { sessionId }));
        if (!fork) return;
        openSession(host.id, fork.sessionId);
        keepSession({ hostId: host.id, sessionId: fork.sessionId });
        setDrawerOpen(false);
      },
    },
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

/** Keeps the tab of a session that is only previewed. */
export function keepActions(tab: Tab): MenuItem[] {
  const { hostId, sessionId } = tab;
  const found = findTab(layout, tab);
  if (!found || !layout.panes[found.pane]!.tabs[found.index]!.preview) return [];
  return [
    {
      label: "Keep open",
      icon: "icon-[carbon--pin]",
      separated: true,
      onSelect: () => keepSession({ hostId, sessionId }),
    },
  ];
}

/** Shows where the session of a tab works, and copies that or its id. */
export function copyActions(tab: Tab): MenuItem[] {
  const { cwd } = tabInfo(tab);
  const copy = (text: string) =>
    void attempt(navigator.clipboard.writeText(text).then(() => showToast("info", "Copied")));
  return [
    ...(cwd
      ? [
          {
            label: "Copy directory path",
            description: cwd,
            icon: "icon-[carbon--folder]",
            separated: true,
            onSelect: () => copy(cwd),
          },
        ]
      : []),
    {
      label: "Copy session ID",
      icon: "icon-[carbon--copy]",
      separated: !cwd,
      onSelect: () => copy(tab.sessionId),
    },
  ];
}
