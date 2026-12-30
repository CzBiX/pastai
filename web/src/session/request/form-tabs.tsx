import { createEffect, For } from "solid-js";

export interface FormTab {
  label: string;
  state: "open" | "answered" | "warning";
}

const MARKS = {
  open: { icon: "icon-[carbon--radio-button] text-muted", text: "Not answered" },
  answered: { icon: "icon-[carbon--checkmark] text-accent-text", text: "Answered" },
  warning: { icon: "icon-[carbon--warning-alt] text-warning", text: "Needs attention" },
};

export const tabId = (form: string, index: number): string => `${form}-tab-${index}`;
export const panelId = (form: string, index: number): string => `${form}-panel-${index}`;

/** The questions of a form. Arrow keys show another one. */
export function FormTabs(props: {
  id: string;
  tabs: readonly FormTab[];
  active: number;
  onShow: (index: number) => void;
}) {
  let list!: HTMLDivElement;

  // Centered, so that the neighbours are in view too. Scrolls the row only, never the page.
  createEffect(
    () => props.active,
    active => {
      const tab = list.children[active] as HTMLElement | undefined;
      if (tab) list.scrollLeft = tab.offsetLeft - (list.clientWidth - tab.offsetWidth) / 2;
    },
  );

  const onKeyDown = (event: KeyboardEvent) => {
    const count = props.tabs.length;
    let index: number;
    if (event.key === "ArrowRight") index = (props.active + 1) % count;
    else if (event.key === "ArrowLeft") index = (props.active - 1 + count) % count;
    else if (event.key === "Home") index = 0;
    else if (event.key === "End") index = count - 1;
    else return;
    event.preventDefault();
    props.onShow(index);
    document.getElementById(tabId(props.id, index))?.focus({ preventScroll: true });
  };

  return (
    <div
      ref={list}
      role="tablist"
      aria-label="Questions"
      class="relative -mx-3 flex scrollbar-none overflow-x-auto overscroll-x-contain border-b border-line px-3"
      onKeyDown={onKeyDown}
      onWheel={event => {
        // A mouse wheel has no horizontal axis.
        if (event.deltaX === 0) event.currentTarget.scrollLeft += event.deltaY;
      }}
    >
      <For each={props.tabs} keyed={false}>
        {(tab, index) => {
          const active = () => props.active === index;
          return (
            <button
              type="button"
              role="tab"
              id={tabId(props.id, index)}
              aria-selected={active() ? "true" : "false"}
              tabindex={active() ? 0 : -1}
              title={tab().label}
              class={[
                "relative flex h-8 max-w-48 rounded-t-md shrink-0 items-center gap-1.5 px-2.5 touch:h-11",
                active() ? "text-fg" : "text-muted hover:bg-hover hover:text-fg",
              ]}
              onClick={() => props.onShow(index)}
            >
              <span class={["size-3.5 shrink-0", MARKS[tab().state].icon]} aria-hidden="true" />
              <span class="min-w-0 truncate">{tab().label}</span>
              <span class="sr-only">{MARKS[tab().state].text}</span>
              <span
                class={["absolute inset-x-0 bottom-0 border-b-2 border-accent-text", { hidden: !active() }]}
                aria-hidden="true"
              />
            </button>
          );
        }}
      </For>
    </div>
  );
}
