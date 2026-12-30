import { DropdownMenu } from "@kobalte/core/dropdown-menu";
import type { JSX } from "@solidjs/web";
import { createSignal, For, Show } from "solid-js";
import { isMobile, isTouch } from "../state/ui";
import { closeOnBack } from "./close-on-back";
import { Sheet } from "./sheet";

export interface MenuItem {
  /** Tells items with the same label apart; otherwise the label must be unique in the menu. */
  key?: string;
  label: string;
  description?: string;
  icon?: string;
  /** Shows a check mark. */
  checked?: boolean;
  danger?: boolean;
  disabled?: boolean;
  /** A line above the item. */
  separated?: boolean;
  /** Choosing it leaves the menu open, for choices that go together. */
  keepOpen?: boolean;
  onSelect: () => void;
}

interface MenuProps {
  /** Names the trigger and titles the sheet on a phone. */
  label: string;
  items: MenuItem[];
  /** Content and classes of the trigger button. */
  children: JSX.Element;
  class?: JSX.ClassValue;
  disabled?: boolean;
  /** Opens as soon as it is made. */
  defaultOpen?: boolean;
}

/** A button with a dropdown menu; on a phone the menu is a bottom sheet. */
export function Menu(props: MenuProps) {
  const [open, setOpen] = createSignal(() => props.defaultOpen === true);
  // The sheet of a phone does this itself.
  closeOnBack(
    () => open() && !isMobile(),
    () => setOpen(false),
  );
  return (
    <Show
      when={isMobile()}
      fallback={
        <DropdownMenu open={open()} onOpenChange={setOpen}>
          <DropdownMenu.Trigger
            class={props.class}
            disabled={props.disabled}
            aria-label={props.label}
            title={props.label}
          >
            {props.children}
          </DropdownMenu.Trigger>
          <DropdownMenu.Portal>
            <MenuContent items={props.items} />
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
        <For each={props.items} keyed={item => item.key ?? item.label}>
          {item => (
            <button
              type="button"
              disabled={item().disabled}
              onClick={() => {
                // Read before the sheet goes.
                const { keepOpen, onSelect } = item();
                if (!keepOpen) setOpen(false);
                onSelect();
              }}
              class={[
                "flex min-h-11 w-full items-start gap-3 rounded-md px-2 py-3 text-left hover:bg-hover active:bg-control-strong disabled:opacity-50",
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

interface PointerMenu {
  label: string;
  items: () => MenuItem[];
  at: { x: number; y: number };
  /** Had the focus, and gets it back. */
  origin: HTMLElement | undefined;
}

const [pointerMenu, setPointerMenu] = createSignal<PointerMenu>();
const [pointerMenuOpen, setPointerMenuOpen] = createSignal(false);

/**
 * Opens a menu at the pointer, or at the focused element for the keyboard's
 * menu key. Its actions must also be behind a visible button: touch screens
 * and phones do not get it.
 */
export function openContextMenu(event: MouseEvent, label: string, items: () => MenuItem[]): void {
  if (isMobile() || isTouch()) return;
  event.preventDefault();
  event.stopPropagation();
  const target = event.target as HTMLElement;
  setPointerMenu({
    label,
    items,
    at: { x: event.clientX, y: event.clientY },
    origin:
      target.closest<HTMLElement>("button, a, [tabindex]") ?? target.querySelector<HTMLElement>("button") ?? undefined,
  });
  setPointerMenuOpen(true);
}

/** Kobalte does this only for modal menus. Not when the user went on to something else. */
function returnFocus(): void {
  if (!pointerMenuOpen() && document.activeElement === document.body) pointerMenu()?.origin?.focus();
}

/** Shows what `openContextMenu` opens. One for the page: a menu per row would cost more than the rows. */
export function ContextMenu() {
  return (
    <Show when={pointerMenu()}>
      {menu => (
        // Not modal, so a right click elsewhere moves the menu there.
        <DropdownMenu
          open={pointerMenuOpen()}
          onOpenChange={open => {
            setPointerMenuOpen(open);
            if (!open) setTimeout(returnFocus);
          }}
          getAnchorRect={() => ({ ...menu().at, width: 0, height: 0 })}
          placement="bottom-start"
          gutter={2}
          modal={false}
        >
          <DropdownMenu.Portal>
            <MenuContent items={menu().items()} label={menu().label} />
          </DropdownMenu.Portal>
        </DropdownMenu>
      )}
    </Show>
  );
}

function MenuContent(props: { items: MenuItem[]; label?: string }) {
  return (
    <DropdownMenu.Content
      aria-label={props.label}
      class="z-50 max-h-(--kb-popper-content-available-height) max-w-80 min-w-44 overflow-y-auto rounded-lg border border-line bg-raised p-1 shadow-lg outline-none"
    >
      <For each={props.items} keyed={item => item.key ?? item.label}>
        {item => (
          <>
            <Show when={item().separated}>
              <DropdownMenu.Separator class="my-1 border-line" />
            </Show>
            <DropdownMenu.Item
              disabled={item().disabled}
              closeOnSelect={!item().keepOpen}
              onSelect={() => item().onSelect()}
              class={[
                "flex cursor-default items-start gap-2 rounded-md px-2 py-1.5 outline-none select-none data-disabled:opacity-50 data-highlighted:bg-hover",
                { "text-danger": item().danger === true },
              ]}
            >
              <ItemBody item={item()} />
            </DropdownMenu.Item>
          </>
        )}
      </For>
    </DropdownMenu.Content>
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
          <span class="block text-xs wrap-anywhere text-muted">{props.item.description}</span>
        </Show>
      </span>
      <Show when={props.item.checked}>
        <span class="mt-0.5 icon-[carbon--checkmark] size-4 shrink-0" aria-hidden="true" />
      </Show>
    </>
  );
}
