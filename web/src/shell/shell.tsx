import { createEffect, Match, onSettled, Show, Switch } from "solid-js";
import { createQuickOpen, FilesPanel } from "../files/files-panel";
import { changePanel, MAX_WIDTH as MAX_FILES_WIDTH, MIN_WIDTH as MIN_FILES_WIDTH, panel } from "../files/panel-state";
import { inApp } from "../lib/android";
import { hosts, settleTerminalTab, staleTerminalTabs } from "../state/app";
import type { Host } from "../state/host";
import { copyTab, type TerminalTab } from "../state/layout";
import { createRead } from "../state/read";
import { rememberSession } from "../state/recent";
import { isMobile } from "../state/ui";
import { Button } from "../ui/button";
import { ContextMenu } from "../ui/menu";
import { createAddress } from "./address";
import { createAndroid } from "./android";
import { CloseForm } from "./close-form";
import { ConnectionBanner } from "./connection-banner";
import { currentHost, isRefused } from "./current-host";
import { closeDialog } from "./dialog-state";
import { Dialogs } from "./dialogs";
import { Gallery } from "./gallery";
import { createPageMeta } from "./page-meta";
import { createPageUpdate } from "./page-update";
import { forgetLinkToken, linkToken } from "./pair-link";
import { Pairing } from "./pairing";
import { Panes } from "./panes";
import { Phone } from "./phone";
import { Resizer } from "./resizer";
import { createTabShortcuts } from "./shortcuts";
import { Sidebar } from "./sidebar";
import { changeSidebar, closeDrawers, MAX_WIDTH, MIN_WIDTH, sidebar } from "./sidebar-state";
import { focusedTab, tabInfo } from "./tab-info";

/** The page around the sessions. */
export function Shell() {
  createPageMeta();
  createAddress();
  if (inApp) createAndroid();
  createRead();
  /** The daemon this page came from; pair links lead to it. */
  const own = () =>
    hosts()
      .find(host => host.record.url === location.origin)
      ?.connection.status();
  createPageUpdate(own);
  // A paired browser has no use for a pair link; keeping it would undo a later revocation.
  createEffect(own, value => {
    if (value === "online") forgetLinkToken();
  });
  const linked = () => linkToken() !== "" && (own() === undefined || own() === "unauthorized");
  /** One host that answers, or may do so later, is enough to work with. */
  const usable = () => hosts().some(host => !isRefused(host));
  const outdated = () => !usable() && hosts().some(host => host.connection.status() === "incompatible");
  return (
    <Switch
      fallback={<Pairing revoked={hosts().length > 0 && !usable()} onCancel={usable() ? forgetLinkToken : undefined} />}
    >
      <Match when={!linked() && outdated()}>
        <main class="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
          <h1 class="text-lg font-medium">This page and Pastai have different versions</h1>
          <p class="text-muted">
            {inApp
              ? "Upgrade the app or Pastai on your computer, whichever is older, then reload."
              : "Reload the page. If this keeps happening, upgrade Pastai on your computer."}
          </p>
          <Button variant="primary" onClick={() => location.reload()}>
            Reload
          </Button>
        </main>
      </Match>
      <Match when={!linked() && usable() && currentHost()}>{host => <Workbench host={host()} />}</Match>
    </Switch>
  );
}

/** `host` is the one new sessions start on. */
function Workbench(props: { host: Host }) {
  // They act on a host, so they must not outlive the last one.
  onSettled(() => () => {
    closeDialog();
    closeDrawers();
  });
  const resizeSidebar = () => {
    const from = sidebar.width;
    return (distance: number) =>
      changeSidebar(state => void (state.width = Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, from + distance))));
  };
  const resizeFiles = () => {
    const from = panel.width;
    return (distance: number) =>
      changePanel(state => void (state.width = Math.min(MAX_FILES_WIDTH, Math.max(MIN_FILES_WIDTH, from - distance))));
  };
  createQuickOpen();
  createTabShortcuts(() => props.host);
  // Terminal UIs end by themselves, also while the page is away.
  createEffect(staleTerminalTabs, stale => stale.map(tab => copyTab(tab) as TerminalTab).forEach(settleTerminalTab));
  // The files stay at the last directory while a tab has none.
  createEffect(
    () => {
      const tab = focusedTab();
      if (!tab) return undefined;
      const { cwd } = tabInfo(tab);
      return { hostId: tab.hostId, cwd, sessionId: tab.kind === "session" ? tab.sessionId : undefined };
    },
    shown => {
      if (!shown?.cwd) return;
      const { hostId, cwd, sessionId } = shown;
      if (panel.root?.cwd !== cwd || panel.root.hostId !== hostId)
        changePanel(state => void (state.root = { hostId, cwd }));
      if (sessionId) rememberSession({ hostId, sessionId, cwd });
    },
  );
  return (
    <div class="flex h-full flex-col pr-[env(safe-area-inset-right)] pl-[env(safe-area-inset-left)]">
      {/* Under the phone's status bar, in the color of the header below it. */}
      <div class="h-[env(safe-area-inset-top)] shrink-0 bg-sidebar" />
      <ConnectionBanner host={props.host} />
      <Show when={!isMobile()} fallback={<Phone host={props.host} />}>
        <div class="flex min-h-0 flex-1">
          <Show when={!sidebar.collapsed}>
            <aside class="flex shrink-0 flex-col bg-sidebar" style={{ width: `${sidebar.width}px` }}>
              <Sidebar host={props.host} onCollapse={() => changeSidebar(state => void (state.collapsed = true))} />
            </aside>
            <Resizer
              label="Resize sidebar"
              value={(100 * (sidebar.width - MIN_WIDTH)) / (MAX_WIDTH - MIN_WIDTH)}
              grab={resizeSidebar}
            />
          </Show>
          <main class="flex min-w-0 flex-1 flex-col">
            <Panes host={props.host} />
          </main>
          <Show when={panel.open}>
            <Resizer
              label="Resize files and changes"
              value={(100 * (panel.width - MIN_FILES_WIDTH)) / (MAX_FILES_WIDTH - MIN_FILES_WIDTH)}
              grab={resizeFiles}
            />
            <aside class="flex max-w-[50vw] shrink-0 flex-col bg-sidebar" style={{ width: `${panel.width}px` }}>
              <FilesPanel />
            </aside>
          </Show>
        </div>
      </Show>
      <Dialogs />
      <Gallery />
      <CloseForm />
      <ContextMenu />
    </div>
  );
}
