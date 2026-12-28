import { DropdownMenu } from "@kobalte/core/dropdown-menu";
import type { JSX } from "@solidjs/web";
import { createSignal, For, Show } from "solid-js";
import { isMobile } from "../state/ui";
import { Sheet } from "./sheet";

export interface MenuItem {
  /** Unique in the menu. */
  label: string;
  description?: string;
  icon?: string;
  /** Shows a check mark. */
  checked?: boolean;
  danger?: boolean;
  disabled?: boolean;
  /** A line above the item. */
  separated?: boolean;
  onSelect: () => void;
}

interface MenuProps {
  /** Names the trigger and titles the sheet on a phone. */
  label: string;
  items: MenuItem[];
  /** Content and classes of the trigger button. */
  children: JSX.Element;
  class?: string;
  disabled?: boolean;
  /** Opens as soon as it is made. */
  defaultOpen?: boolean;
}

/** A button with a dropdown menu; on a phone the menu is a bottom sheet. */
export function Menu(props: MenuProps) {
  const [open, setOpen] = createSignal(() => props.defaultOpen === true);
  return (
    <Show
      when={isMobile()}
      fallback={
        <DropdownMenu defaultOpen={props.defaultOpen}>
          <DropdownMenu.Trigger
            class={props.class}
            disabled={props.disabled}
            aria-label={props.label}
            title={props.label}
          >
            {props.children}
          </DropdownMenu.Trigger>
          <DropdownMenu.Portal>
            <DropdownMenu.Content class="z-50 max-h-(--kb-popper-content-available-height) max-w-80 min-w-44 overflow-y-auto rounded-lg border border-line bg-raised p-1 shadow-lg outline-none">
              <For each={props.items} keyed={item => item.label}>
                {item => (
                  <>
                    <Show when={item().separated}>
                      <DropdownMenu.Separator class="my-1 border-line" />
                    </Show>
                    <DropdownMenu.Item
                      disabled={item().disabled}
                      onSelect={() => item().onSelect()}
                      class={[
                        "flex cursor-default items-start gap-2 rounded-md px-2 py-1.5 outline-none select-none data-disabled:opacity-50 data-highlighted:bg-control",
                        { "text-danger": item().danger === true },
                      ]}
                    >
                      <ItemBody item={item()} />
                    </DropdownMenu.Item>
                  </>
                )}
              </For>
            </DropdownMenu.Content>
          </DropdownMenu.Portal>
        </DropdownMenu>
      }
    >
      <button
        type="button"
        class={props.class}
        disabled={props.disabled}
        aria-label={props.label}
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
      >
        {props.children}
      </button>
      <Sheet open={open()} onOpenChange={setOpen} title={props.label}>
        <For each={props.items} keyed={item => item.label}>
          {item => (
            <button
              type="button"
              disabled={item().disabled}
              onClick={() => {
                // Read before the sheet goes.
                const { onSelect } = item();
                setOpen(false);
                onSelect();
              }}
              class={[
                "flex min-h-11 w-full items-start gap-3 rounded-md px-2 py-3 text-left active:bg-control disabled:opacity-50",
                { "text-danger": item().danger === true, "mt-1 border-t border-line": item().separated === true },
              ]}
            >
              <ItemBody item={item()} />
            </button>
          )}
        </For>
      </Sheet>
    </Show>
  );
}

function ItemBody(props: { item: MenuItem }) {
  return (
    <>
      <Show when={props.item.icon}>
        {icon => <span class={["mt-0.5 size-4 shrink-0", icon()]} aria-hidden="true" />}
      </Show>
      <span class="min-w-0 flex-1">
        <span class="block truncate">{props.item.label}</span>
        <Show when={props.item.description}>
          <span class="block text-xs text-muted">{props.item.description}</span>
        </Show>
      </span>
      <Show when={props.item.checked}>
        <span class="mt-0.5 icon-[carbon--checkmark] size-4 shrink-0" aria-hidden="true" />
      </Show>
    </>
  );
}
