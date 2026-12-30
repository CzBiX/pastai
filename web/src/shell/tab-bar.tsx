import type { JSX } from "@solidjs/web";
import { createEffect, createSignal, flush, For, onSettled, Show } from "solid-js";
import { shortcut } from "../files/keys";
import { changeLayout, closeTab, keepTab, layout, moveTab, splitTab } from "../state/app";
import { copyTab, type Pane, type Tab, tabKey } from "../state/layout";
import { ownWindow } from "../state/ui";
import { IconButton } from "../ui/button";
import { Menu, type MenuItem, openContextMenu } from "../ui/menu";
import { Spinner } from "../ui/spinner";
import type { NewSession, NewTerminal } from "./new-session";
import { keepActions, tabActions } from "./session-actions";
import { TabIcon, UnsavedMark } from "./tab-icon";
import { draggedTab, endTabDrag, startTabDrag, tabOfDrag } from "./tab-drag";
import { tabInfo, tabPlace, tabTooltip } from "./tab-info";

interface TabBarProps {
  pane: Pane;
  index: number;
  newSession: NewSession;
  newTerminal: NewTerminal;
  /** Before the tabs, e.g. the button that brings the sidebar back. */
  leading?: JSX.Element;
  /** At the end of the bar, e.g. the button of the files. */
  trailing?: JSX.Element;
}

// A path can have spaces, which would separate the ids of aria-labelledby.
export const tabId = (tab: Tab): string => `tab-${encodeURIComponent(tabKey(tab))}`;

/** The tabs of a pane. Arrow keys move the focus, Alt with them the tab; Delete closes it. */
export function TabBar(props: TabBarProps) {
  const [dropAt, setDropAt] = createSignal(-1);
  const [overflows, setOverflows] = createSignal(false);
  let list!: HTMLDivElement;
  const tabs = () => [...list.querySelectorAll<HTMLElement>("[role=tab]")];
  const activeTab = () => props.pane.tabs[props.pane.active];

  /** Brings the tab in front into view, and finds out whether all of them fit. */
  const fit = () => {
    setOverflows(list.scrollWidth > list.clientWidth);
    const tab = activeTab();
    if (tab)
      document.getElementById(tabId(tab))?.parentElement?.scrollIntoView({ block: "nearest", inline: "nearest" });
  };
  createEffect(
    () => [activeTab() && tabKey(activeTab()!), props.pane.tabs.length],
    () => fit(),
  );
  onSettled(() => {
    const observer = new ResizeObserver(fit);
    observer.observe(list);
    return () => observer.disconnect();
  });

  const show = (index: number) =>
    changeLayout(draft => {
      draft.panes[props.index]!.active = index;
      draft.focused = props.index;
    });

  const onKeyDown = (event: KeyboardEvent, tab: Tab, index: number) => {
    const count = props.pane.tabs.length;
    const step = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
    if (step && event.altKey) {
      const id = tabId(tab);
      const to = index + step;
      if (to >= 0 && to < count) moveTab(copyTab(tab), props.pane.id, step > 0 ? to + 1 : to);
      flush();
      document.getElementById(id)?.focus();
    } else if (step) tabs()[(index + step + count) % count]?.focus();
    else if (event.key === "Home") tabs()[0]?.focus();
    else if (event.key === "End") tabs().at(-1)?.focus();
    else if (event.key === "Delete") {
      closeTab(tab);
      flush();
      list.querySelector<HTMLElement>("[aria-selected=true]")?.focus();
    } else return;
    event.preventDefault();
  };

  /** Where the pointer would insert the dragged tab. */
  const insertion = (x: number) => {
    const elements = tabs().map(tab => tab.parentElement!.getBoundingClientRect());
    const index = elements.findIndex(box => x < box.left + box.width / 2);
    return index < 0 ? elements.length : index;
  };

  const actions = (shown: Tab): MenuItem[] => {
    const tab = copyTab(shown);
    const all = props.pane.tabs.map(copyTab);
    const at = all.findIndex(other => tabKey(other) === tabKey(tab));
    const close = (label: string, icon: string, tabs: Tab[]): MenuItem => ({
      label,
      icon,
      disabled: tabs.length === 0,
      onSelect: () => tabs.forEach(closeTab),
    });
    const beside = (offset: number, label: string, icon: string): MenuItem[] => {
      const target = layout.panes[props.index + offset];
      return target ? [{ label, icon, onSelect: () => moveTab(tab, target.id, target.tabs.length) }] : [];
    };
    const keep = keepActions(tab);
    return [
      ...tabActions(tab),
      ...keep,
      {
        label: "Split right",
        icon: "icon-[carbon--split-screen]",
        separated: keep.length === 0,
        disabled: all.length < 2,
        onSelect: () => splitTab(tab),
      },
      ...beside(-1, "Move to left pane", "icon-[carbon--arrow-left]"),
      ...beside(1, "Move to right pane", "icon-[carbon--arrow-right]"),
      { ...close("Close", "icon-[carbon--close]", [tab]), separated: true },
      close("Close others", "icon-[carbon--close-large]", all.toSpliced(at, 1)),
      close("Close to the left", "icon-[carbon--chevron-left]", all.slice(0, at)),
      close("Close to the right", "icon-[carbon--chevron-right]", all.slice(at + 1)),
    ];
  };

  const allTabs = (): MenuItem[] =>
    props.pane.tabs.map((tab, index) => {
      const info = tabInfo(tab);
      return {
        key: tabKey(tab),
        label: info.title,
        description: tabPlace(info),
        icon: info.icon ?? "icon-[carbon--chat]",
        checked: index === props.pane.active,
        onSelect: () => {
          show(index);
          // Picking the tab in front changes nothing, but it can be out of view.
          flush();
          fit();
        },
      };
    });

  return (
    <div class="flex h-10 shrink-0 items-stretch border-b border-line bg-sidebar touch:h-12">
      {props.leading}
      <div
        ref={list}
        role="tablist"
        aria-label="Open tabs"
        class="relative flex min-w-0 scrollbar-none overflow-x-auto overscroll-x-contain"
        onWheel={event => {
          // A mouse wheel has no horizontal axis.
          if (event.deltaX === 0) event.currentTarget.scrollLeft += event.deltaY;
        }}
        onDragOver={event => {
          if (!tabOfDrag(event)) return;
          event.preventDefault();
          event.stopPropagation();
          setDropAt(insertion(event.clientX));
        }}
        onDragLeave={event => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDropAt(-1);
        }}
        onDrop={event => {
          const tab = tabOfDrag(event);
          if (!tab) return;
          event.preventDefault();
          event.stopPropagation();
          setDropAt(-1);
          endTabDrag();
          moveTab(tab, props.pane.id, insertion(event.clientX));
        }}
      >
        <For each={props.pane.tabs} keyed={tabKey}>
          {(tab, index) => {
            const active = () => props.pane.active === index();
            const info = () => tabInfo(tab());
            return (
              <div
                role="presentation"
                draggable="true"
                class={[
                  "group relative flex w-48 max-w-48 min-w-36 shrink items-center border-r border-line pr-1 select-none",
                  active() ? "bg-bg" : "text-muted hover:bg-hover hover:text-fg",
                  { "opacity-50": draggedTab() !== undefined && tabKey(draggedTab()!) === tabKey(tab()) },
                ]}
                onDragStart={event => startTabDrag(event, tab())}
                onDragEnd={endTabDrag}
                onMouseDown={event => event.button === 1 && event.preventDefault()}
                onContextMenu={event => {
                  const clicked = copyTab(tab());
                  openContextMenu(event, "Tab actions", () => actions(clicked));
                }}
                onAuxClick={event => event.button === 1 && closeTab(tab())}
              >
                <Show when={active()}>
                  <span
                    class={[
                      "absolute inset-x-0 top-0 border-t-2",
                      props.index === layout.focused ? "border-accent-text" : "border-control-strong",
                    ]}
                    aria-hidden="true"
                  />
                </Show>
                <button
                  type="button"
                  role="tab"
                  id={tabId(tab())}
                  aria-selected={active() ? "true" : "false"}
                  tabindex={active() ? 0 : -1}
                  title={tabTooltip(info())}
                  class="flex h-full min-w-0 flex-1 items-center gap-1.5 pr-1 pl-3 text-left"
                  onClick={() => show(index())}
                  onDblClick={() => keepTab(tab())}
                  onKeyDown={event => onKeyDown(event, tab(), index())}
                >
                  <TabIcon info={info()} />
                  <span class={["min-w-0 truncate", { italic: tab().preview === true }]}>{info().title}</span>
                  <UnsavedMark info={info()} />
                </button>
                <IconButton
                  icon="icon-[carbon--close]"
                  label={`Close ${info().title}`}
                  tabindex={-1}
                  class={[
                    "size-6 touch:size-9",
                    { "can-hover:opacity-0 can-hover:group-hover:opacity-100": !active() },
                  ]}
                  onClick={() => closeTab(tab())}
                />
                <Show when={dropAt() === index()}>
                  <DropMark class="left-0" />
                </Show>
                <Show when={dropAt() === index() + 1 && index() === props.pane.tabs.length - 1}>
                  <DropMark class="right-0" />
                </Show>
              </div>
            );
          }}
        </For>
      </div>
      <div class="flex items-center px-1">
        <Show
          when={!props.newSession.starting()}
          fallback={
            <span class="flex size-7 items-center justify-center text-muted touch:size-11">
              <Spinner />
            </span>
          }
        >
          <IconButton
            icon="icon-[carbon--add]"
            label="New session"
            title={ownWindow() ? `New session (${shortcut("N")})` : "New session"}
            onClick={() => void props.newSession.start()}
          />
        </Show>
        <IconButton
          icon="icon-[carbon--terminal]"
          label="New terminal"
          title={ownWindow() ? `New terminal (${shortcut("T")})` : "New terminal"}
          disabled={props.newTerminal.starting()}
          onClick={() => void props.newTerminal.start()}
        />
      </div>
      <div class="ml-auto flex items-center px-1">
        <Show when={props.pane.tabs.length > 1}>
          {/* Keeps its place while hidden: the room it takes must not decide whether the tabs fit. */}
          <span class={["flex", { invisible: !overflows() }]}>
            <Menu
              label="All tabs"
              items={allTabs()}
              class="inline-flex size-7 items-center justify-center rounded-md text-muted hover:bg-hover hover:text-fg touch:size-11"
            >
              <span class="icon-[carbon--chevron-down] size-4 touch:size-5" aria-hidden="true" />
            </Menu>
          </span>
        </Show>
        <Show when={activeTab()}>
          {tab => (
            <Menu
              label="Tab actions"
              items={actions(tab())}
              class="inline-flex size-7 items-center justify-center rounded-md text-muted hover:bg-hover hover:text-fg touch:size-11"
            >
              <span class="icon-[carbon--overflow-menu-horizontal] size-4 touch:size-5" aria-hidden="true" />
            </Menu>
          )}
        </Show>
        {props.trailing}
      </div>
    </div>
  );
}

function DropMark(props: { class: string }) {
  return (
    <span
      class={["pointer-events-none absolute inset-y-1 w-0.5 rounded-full bg-accent-text", props.class]}
      aria-hidden="true"
    />
  );
}
