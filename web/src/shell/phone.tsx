import { createSignal, For, Show } from "solid-js";
import { FilesPanel } from "../files/files-panel";
import { closeTab, layout, showTab } from "../state/app";
import type { Host } from "../state/host";
import { tabKey } from "../state/layout";
import { Button, IconButton } from "../ui/button";
import { Menu } from "../ui/menu";
import { Sheet, SideDrawer } from "../ui/sheet";
import { Spinner } from "../ui/spinner";
import { createNewSession, createNewTerminal } from "./new-session";
import { PaneContent } from "./pane-content";
import { keepActions, tabActions } from "./session-actions";
import { Sidebar } from "./sidebar";
import { drawerOpen, filesDrawerOpen, setDrawerOpen, setFilesDrawerOpen } from "./sidebar-state";
import { TabIcon, UnsavedMark } from "./tab-icon";
import { focusedTab, tabInfo } from "./tab-info";
import { baseName } from "./text";

/** A phone shows one tab; the sidebar and the open tabs come over it. */
export function Phone(props: { host: Host }) {
  const [tabsOpen, setTabsOpen] = createSignal(false);
  const tabs = () => layout.panes.flatMap(pane => pane.tabs);
  const newSession = createNewSession(() => props.host, focusedTab);
  const newTerminal = createNewTerminal(() => props.host, focusedTab);
  return (
    <>
      <header class="flex h-12 shrink-0 items-center border-b border-line bg-sidebar px-1">
        <IconButton icon="icon-[carbon--menu]" label="Sessions" class="size-11" onClick={() => setDrawerOpen(true)} />
        <Show when={focusedTab()} fallback={<span class="min-w-0 flex-1 px-1 font-medium">pastai</span>}>
          {tab => (
            <>
              <button
                type="button"
                class="flex h-11 min-w-0 flex-1 items-center gap-2 rounded-md px-1 text-left"
                aria-haspopup="dialog"
                aria-label={`${tabInfo(tab()).title}, switch tab`}
                onClick={() => setTabsOpen(true)}
              >
                <TabIcon info={tabInfo(tab())} />
                <span class="min-w-0">
                  <span class={["block truncate font-medium", { italic: tab().preview === true }]}>
                    {tabInfo(tab()).title}
                  </span>
                  <span class="block truncate text-xs text-muted">
                    {tabInfo(tab()).detail ?? baseName(tabInfo(tab()).cwd)}
                  </span>
                </span>
                <UnsavedMark info={tabInfo(tab())} />
                <span
                  class="flex h-5 min-w-5 shrink-0 items-center justify-center rounded-sm border border-muted px-1 text-xs text-muted"
                  aria-hidden="true"
                >
                  {tabs().length}
                </span>
              </button>
              <Menu
                label="Tab actions"
                items={[
                  ...tabActions(tab()),
                  ...keepActions(tab()),
                  {
                    label: "Close",
                    icon: "icon-[carbon--close]",
                    separated: true,
                    onSelect: () => closeTab(tab()),
                  },
                ]}
                class="inline-flex size-11 shrink-0 items-center justify-center rounded-md text-muted"
              >
                <span class="icon-[carbon--overflow-menu-vertical] size-5" aria-hidden="true" />
              </Menu>
            </>
          )}
        </Show>
        <IconButton
          icon="icon-[carbon--folder]"
          label="Files and changes"
          class="size-11"
          onClick={() => setFilesDrawerOpen(true)}
        />
      </header>
      <main class="flex min-h-0 flex-1 flex-col">
        <PaneContent tab={focusedTab()} onNew={() => void newSession.start()} />
      </main>
      <SideDrawer open={drawerOpen()} onOpenChange={setDrawerOpen} title="Sessions">
        <Sidebar host={props.host} />
      </SideDrawer>
      <SideDrawer side="right" open={filesDrawerOpen()} onOpenChange={setFilesDrawerOpen} title="Files and changes">
        <FilesPanel host={props.host} onOpen={() => setFilesDrawerOpen(false)} />
      </SideDrawer>
      <Sheet open={tabsOpen()} onOpenChange={setTabsOpen} title="Open tabs">
        <ul>
          <For each={tabs()} keyed={tabKey}>
            {tab => {
              const current = () => focusedTab() !== undefined && tabKey(focusedTab()!) === tabKey(tab());
              return (
                <li class={["flex items-center rounded-md", { "bg-control": current() }]}>
                  <button
                    type="button"
                    class="flex min-h-13 min-w-0 flex-1 items-center gap-2 rounded-md px-2 text-left"
                    aria-current={current() ? "true" : undefined}
                    onClick={() => {
                      showTab(tab());
                      setTabsOpen(false);
                    }}
                  >
                    <TabIcon info={tabInfo(tab())} reserve />
                    <span class="min-w-0">
                      <span class={["block truncate", { italic: tab().preview === true }]}>{tabInfo(tab()).title}</span>
                      <span class="block truncate text-xs text-muted">
                        {tabInfo(tab()).detail ?? baseName(tabInfo(tab()).cwd)}
                      </span>
                    </span>
                    <UnsavedMark info={tabInfo(tab())} />
                  </button>
                  <IconButton
                    icon="icon-[carbon--close]"
                    label={`Close ${tabInfo(tab()).title}`}
                    class="size-11"
                    onClick={() => {
                      if (tabs().length === 1) setTabsOpen(false);
                      closeTab(tab());
                    }}
                  />
                </li>
              );
            }}
          </For>
        </ul>
        <Button
          class="mt-3 h-11 w-full"
          disabled={newSession.starting()}
          onClick={() => void newSession.start().then(() => setTabsOpen(false))}
        >
          <Show when={newSession.starting()} fallback={<span class="icon-[carbon--add] size-4" aria-hidden="true" />}>
            <Spinner />
          </Show>
          <span class="min-w-0 truncate">{newSession.label()}</span>
        </Button>
        <Button
          class="mt-2 h-11 w-full"
          disabled={newTerminal.starting()}
          onClick={() => void newTerminal.start().then(() => setTabsOpen(false))}
        >
          <Show
            when={newTerminal.starting()}
            fallback={<span class="icon-[carbon--terminal] size-4" aria-hidden="true" />}
          >
            <Spinner />
          </Show>
          <span class="min-w-0 truncate">{newTerminal.label()}</span>
        </Button>
      </Sheet>
    </>
  );
}
