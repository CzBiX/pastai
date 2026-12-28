import { createEffect, Match, onSettled, Show, Switch } from "solid-js";
import { hosts } from "../state/app";
import type { Host } from "../state/host";
import { isMobile } from "../state/ui";
import { Button } from "../ui/button";
import { ContextMenu } from "../ui/menu";
import { createAddress } from "./address";
import { ConnectionBanner } from "./connection-banner";
import { closeDialog } from "./dialog-state";
import { Dialogs } from "./dialogs";
import { createPageMeta } from "./page-meta";
import { forgetLinkToken } from "./pair-link";
import { Pairing } from "./pairing";
import { Panes } from "./panes";
import { Phone } from "./phone";
import { Resizer } from "./resizer";
import { Sidebar } from "./sidebar";
import { changeSidebar, MAX_WIDTH, MIN_WIDTH, setDrawerOpen, sidebar } from "./sidebar-state";

/** The page around the sessions. It works with one daemon for now. */
export function Shell() {
  createPageMeta();
  createAddress();
  const status = () => hosts()[0]?.connection.status();
  // A paired browser has no use for a pair link; keeping it would undo a later revocation.
  createEffect(status, value => {
    if (value === "online") forgetLinkToken();
  });
  return (
    <Switch fallback={<Pairing revoked={status() === "unauthorized"} />}>
      <Match when={status() === "incompatible"}>
        <main class="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
          <h1 class="text-lg font-medium">This page and pastai have different versions</h1>
          <p class="text-muted">Reload the page. If this keeps happening, upgrade pastai on your computer.</p>
          <Button variant="primary" onClick={() => location.reload()}>
            Reload
          </Button>
        </main>
      </Match>
      <Match when={status() !== "unauthorized" && hosts()[0]} keyed>
        {host => <Workbench host={host} />}
      </Match>
    </Switch>
  );
}

function Workbench(props: { host: Host }) {
  // They act on this host, so they must not outlive it.
  onSettled(() => () => {
    closeDialog();
    setDrawerOpen(false);
  });
  const resizeSidebar = () => {
    const from = sidebar.width;
    return (distance: number) =>
      changeSidebar(state => void (state.width = Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, from + distance))));
  };
  return (
    <div class="flex h-full flex-col pt-[env(safe-area-inset-top)]">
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
        </div>
      </Show>
      <Dialogs />
      <ContextMenu />
    </div>
  );
}
