import { For, Show } from "solid-js";
import { changePanel, panel } from "../files/panel-state";
import { changeLayout, layout, moveTab } from "../state/app";
import type { Host } from "../state/host";
import { IconButton } from "../ui/button";
import { createNewSession, createNewTerminal } from "./new-session";
import { PaneContent } from "./pane-content";
import { Resizer } from "./resizer";
import { changeSidebar, sidebar } from "./sidebar-state";
import { TabBar, tabId } from "./tab-bar";
import { endTabDrag, tabOfDrag } from "./tab-drag";

const MIN_PANE = 280;

/** The panes of a PC, side by side. */
export function Panes(props: { host: Host }) {
  const elements = new Map<string, HTMLElement>();

  /** Growth factors that add up to less than 1 would leave a gap. */
  const smallest = () => Math.min(...layout.panes.map(pane => pane.size));

  /** Moves the border between a pane and the one before it. */
  const grab = (index: number) => {
    const [left, right] = [layout.panes[index - 1]!, layout.panes[index]!];
    const width = (id: string) => elements.get(id)!.getBoundingClientRect().width;
    const leftWidth = width(left.id);
    const both = leftWidth + width(right.id);
    const total = left.size + right.size;
    const least = Math.min(MIN_PANE, both / 2);
    return (distance: number) => {
      const size = (total * Math.min(both - least, Math.max(least, leftWidth + distance))) / both;
      changeLayout(draft => {
        draft.panes[index - 1]!.size = size;
        draft.panes[index]!.size = total - size;
      });
    };
  };

  return (
    <div class="flex min-h-0 flex-1 overflow-x-auto">
      <For each={layout.panes} keyed={pane => pane.id}>
        {(pane, index) => {
          const tab = () => pane().tabs[pane().active];
          const newSession = createNewSession(() => props.host, tab);
          const newTerminal = createNewTerminal(() => props.host, tab);
          const focus = () => {
            if (layout.focused !== index()) changeLayout(draft => void (draft.focused = index()));
          };
          return (
            <>
              <Show when={index() > 0}>
                <Resizer
                  label="Resize panes"
                  value={(100 * layout.panes[index() - 1]!.size) / (layout.panes[index() - 1]!.size + pane().size)}
                  grab={() => grab(index())}
                />
              </Show>
              <section
                ref={element => elements.set(pane().id, element)}
                aria-label={`Pane ${index() + 1}`}
                class="flex min-w-[280px] flex-col"
                style={{ flex: `${pane().size / smallest()} 1 0` }}
                onPointerDown={focus}
                // Not on focus: a closing menu gives it back to a pane the user just left.
                onKeyDown={focus}
                onDragOver={event => tabOfDrag(event) && event.preventDefault()}
                onDrop={event => {
                  const dragged = tabOfDrag(event);
                  if (!dragged) return;
                  event.preventDefault();
                  endTabDrag();
                  moveTab(dragged, pane().id, pane().tabs.length);
                }}
              >
                <TabBar
                  pane={pane()}
                  index={index()}
                  newSession={newSession}
                  newTerminal={newTerminal}
                  leading={
                    <Show when={index() === 0 && sidebar.collapsed}>
                      <div class="flex items-center border-r border-line px-1">
                        <IconButton
                          icon="icon-[carbon--side-panel-open]"
                          label="Show sidebar"
                          onClick={() => changeSidebar(state => void (state.collapsed = false))}
                        />
                      </div>
                    </Show>
                  }
                  trailing={
                    <Show when={index() === layout.panes.length - 1}>
                      <IconButton
                        icon={panel.open ? "icon-[carbon--right-panel-close]" : "icon-[carbon--right-panel-open]"}
                        label={panel.open ? "Hide files and changes" : "Show files and changes"}
                        onClick={() => changePanel(state => void (state.open = !state.open))}
                      />
                    </Show>
                  }
                />
                <div
                  role={tab() ? "tabpanel" : undefined}
                  aria-labelledby={tab() && tabId(tab()!)}
                  class="flex min-h-0 flex-1 flex-col"
                >
                  <PaneContent tab={tab()} onNew={() => void newSession.start()} />
                </div>
              </section>
            </>
          );
        }}
      </For>
    </div>
  );
}
