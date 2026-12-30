import { createSignal, For, onSettled, Show } from "solid-js";
import { FilesPanel } from "../files/files-panel";
import { closeTab, layout, showTab } from "../state/app";
import type { Host } from "../state/host";
import { type Tab, tabKey } from "../state/layout";
import { Button, IconButton } from "../ui/button";
import { Menu } from "../ui/menu";
import { Sheet, SideDrawer } from "../ui/sheet";
import { type Direction, sideSwipe, type Swipe } from "../ui/side-swipe";
import { Spinner } from "../ui/spinner";
import { createNewSession, createNewTerminal } from "./new-session";
import { PaneContent } from "./pane-content";
import { keepActions, tabActions } from "./session-actions";
import { Sidebar } from "./sidebar";
import { drawerOpen, filesDrawerOpen, setDrawerOpen, setFilesDrawerOpen } from "./sidebar-state";
import { TabIcon, UnsavedMark } from "./tab-icon";
import { focusedTab, tabInfo, tabPlace } from "./tab-info";

/** How far a finger moves to the side to get to the next tab. */
const SWIPE = 50;

/** How far a finger moves before its direction counts. */
const SLOP = 8;

/** Space between the titles that move past during a swipe. */
const GAP = 16;

/** What the header says of a tab. */
function TabTitle(props: { tab: Tab }) {
  const info = () => tabInfo(props.tab);
  return (
    <>
      <TabIcon info={info()} />
      <span class="min-w-0">
        <span class={["block truncate font-medium", { italic: props.tab.preview === true }]}>{info().title}</span>
        <span class="block truncate text-xs text-muted">{tabPlace(info())}</span>
      </span>
      <UnsavedMark info={info()} />
    </>
  );
}

/**
 * A phone shows one tab; the sidebar and the open tabs come over it. A swipe over the header turns to the next tab,
 * one below it pulls in the drawer of that side.
 */
export function Phone(props: { host: Host }) {
  const [tabsOpen, setTabsOpen] = createSignal(false);
  const [swipe, setSwipe] = createSignal<Swipe>();
  const pulled = (direction: Direction) => (swipe()?.direction === direction ? swipe()!.distance : undefined);
  let main!: HTMLElement;
  onSettled(() =>
    sideSwipe(
      main,
      () => true,
      setSwipe,
      direction => (direction === "right" ? setDrawerOpen : setFilesDrawerOpen)(true),
    ),
  );
  const tabs = () => layout.panes.flatMap(pane => pane.tabs);
  const newSession = createNewSession(() => props.host, focusedTab);
  const newTerminal = createNewTerminal(() => props.host, focusedTab);
  let header!: HTMLElement;
  /** The title, with those of the tabs before and after it at its sides, out of sight. */
  let titles: HTMLElement | undefined;
  let gliding: Animation | undefined;
  /** `shift`: how far the titles are from their place. */
  let touch: { x: number; y: number; sideways: boolean; shift: number } | undefined;
  const neighbor = (by: number) => {
    const current = focusedTab();
    return current && tabs()[tabs().findIndex(tab => tabKey(tab) === tabKey(current)) + by];
  };
  /** Lets the titles glide to their place from `x` pixels beside it. */
  const glide = (x: number) => {
    if (!titles) return;
    titles.style.translate = "";
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    gliding = titles.animate({ translate: [`${x}px`, "0px"] }, { duration: 200, easing: "ease-out" });
  };
  const cancel = () => {
    if (touch?.sideways) glide(touch.shift);
    touch = undefined;
  };
  /** When the last swipe ended, unless another touch came after it. */
  let swipedAt = -Infinity;
  /** iOS may take a short swipe for a tap, and click the button under it. */
  const onClickCapture = (event: MouseEvent) => {
    if (event.timeStamp - swipedAt < 400) event.stopPropagation();
  };
  const onTouchStart = (event: TouchEvent) => {
    cancel();
    swipedAt = -Infinity;
    // Solid also passes on the touches in the sheet of the menu, which is elsewhere on the page.
    if (event.touches.length > 1 || !header.contains(event.target as Node)) return;
    const { clientX: x, clientY: y } = event.touches[0]!;
    touch = { x, y, sideways: false, shift: 0 };
  };
  const onTouchMove = (event: TouchEvent) => {
    if (!touch || !titles) return;
    const { clientX, clientY } = event.touches[0]!;
    const [x, y] = [clientX - touch.x, clientY - touch.y];
    if (!touch.sideways) {
      if (Math.hypot(x, y) < SLOP) return;
      if (Math.abs(x) <= Math.abs(y)) return cancel();
      touch.sideways = true;
      gliding?.cancel();
    }
    // The titles follow the finger up to the next one, but only a little where there is no other tab.
    const most = titles.offsetWidth + GAP;
    touch.shift = neighbor(x < 0 ? 1 : -1) ? Math.max(-most, Math.min(most, x)) : x / 4;
    titles.style.translate = `${touch.shift}px`;
  };
  const onTouchEnd = (event: TouchEvent) => {
    if (!touch || !titles) return;
    if (touch.sideways) swipedAt = event.timeStamp;
    const x = event.changedTouches[0]!.clientX - touch.x;
    const by = x < 0 ? 1 : -1;
    const next = touch.sideways && Math.abs(x) >= SWIPE ? neighbor(by) : undefined;
    if (!next) return cancel();
    const { shift } = touch;
    touch = undefined;
    showTab(next);
    // Its title is the middle one now, and goes on from where it was at the side.
    glide(shift + by * (titles.offsetWidth + GAP));
  };
  return (
    <>
      <header
        ref={element => {
          header = element;
          element.addEventListener("click", onClickCapture, true);
        }}
        class="flex h-12 shrink-0 touch-pan-y touch-pinch-zoom items-center border-b border-line bg-sidebar px-1"
        onTouchStart={onTouchStart}
        onTouchMove={onTouchMove}
        onTouchEnd={onTouchEnd}
        onTouchCancel={cancel}
      >
        <IconButton icon="icon-[carbon--menu]" label="Sessions" class="size-11!" onClick={() => setDrawerOpen(true)} />
        <Show when={focusedTab()} fallback={<span class="min-w-0 flex-1 px-1 font-medium">Pastai</span>}>
          {tab => (
            <>
              <button
                type="button"
                class="flex h-11 min-w-0 flex-1 items-center gap-2 rounded-md px-1 text-left hover:bg-hover"
                aria-haspopup="dialog"
                aria-label={`${tabInfo(tab()).title}, switch tab`}
                onClick={() => setTabsOpen(true)}
              >
                <span class="min-w-0 flex-1 overflow-x-clip">
                  <span ref={element => (titles = element)} class="relative flex items-center gap-2">
                    <TabTitle tab={tab()} />
                    <For each={[-1, 1]}>
                      {by => (
                        <Show when={neighbor(by)}>
                          {other => (
                            <span
                              class="absolute inset-y-0 flex w-full items-center gap-2"
                              style={{ left: `calc(${by} * (100% + ${GAP}px))` }}
                            >
                              <TabTitle tab={other()} />
                            </span>
                          )}
                        </Show>
                      )}
                    </For>
                  </span>
                </span>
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
                class="inline-flex size-11 shrink-0 items-center justify-center rounded-md text-muted hover:bg-hover hover:text-fg"
              >
                <span class="icon-[carbon--overflow-menu-vertical] size-5" aria-hidden="true" />
              </Menu>
            </>
          )}
        </Show>
        <IconButton
          icon="icon-[carbon--folder]"
          label="Files and changes"
          class="size-11!"
          onClick={() => setFilesDrawerOpen(true)}
        />
      </header>
      <main ref={main} class="flex min-h-0 flex-1 flex-col">
        <PaneContent tab={focusedTab()} onNew={() => void newSession.start()} />
      </main>
      <SideDrawer open={drawerOpen()} pulled={pulled("right")} onOpenChange={setDrawerOpen} title="Sessions">
        <Sidebar host={props.host} onCollapse={() => setDrawerOpen(false)} />
      </SideDrawer>
      <SideDrawer
        side="right"
        open={filesDrawerOpen()}
        pulled={pulled("left")}
        onOpenChange={setFilesDrawerOpen}
        title="Files and changes"
      >
        <FilesPanel onOpen={() => setFilesDrawerOpen(false)} onClose={() => setFilesDrawerOpen(false)} />
      </SideDrawer>
      <Sheet open={tabsOpen()} onOpenChange={setTabsOpen} title="Open tabs">
        <ul>
          <For each={tabs()} keyed={tabKey}>
            {tab => {
              const current = () => focusedTab() !== undefined && tabKey(focusedTab()!) === tabKey(tab());
              return (
                <li class={["flex items-center rounded-md hover:bg-hover", { "bg-control": current() }]}>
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
                      <span class="block truncate text-xs text-muted">{tabPlace(tabInfo(tab()))}</span>
                    </span>
                    <UnsavedMark info={tabInfo(tab())} />
                  </button>
                  <IconButton
                    icon="icon-[carbon--close]"
                    label={`Close ${tabInfo(tab()).title}`}
                    class="size-11!"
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
          class="mt-3 h-10 w-full"
          disabled={newSession.starting()}
          onClick={() => void newSession.start().then(() => setTabsOpen(false))}
        >
          <Show when={newSession.starting()} fallback={<span class="icon-[carbon--add] size-4" aria-hidden="true" />}>
            <Spinner />
          </Show>
          <span class="min-w-0 truncate">New session</span>
        </Button>
        <Button
          class="mt-2 h-10 w-full"
          disabled={newTerminal.starting()}
          onClick={() => void newTerminal.start().then(() => setTabsOpen(false))}
        >
          <Show
            when={newTerminal.starting()}
            fallback={<span class="icon-[carbon--terminal] size-4" aria-hidden="true" />}
          >
            <Spinner />
          </Show>
          <span class="min-w-0 truncate">New terminal</span>
        </Button>
      </Sheet>
    </>
  );
}
