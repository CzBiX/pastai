import type { JSX } from "@solidjs/web";
import { For } from "solid-js";
import { keyboardInset } from "../state/ui";
import type { HelperKey } from "./keys";

const KEYS: { label: string; icon?: string; press: { key: HelperKey } | { text: string } }[] = [
  { label: "Esc", press: { key: "Escape" } },
  { label: "Tab", press: { key: "Tab" } },
];
const MORE_KEYS: typeof KEYS = [
  { label: "Left", icon: "icon-[carbon--arrow-left]", press: { key: "ArrowLeft" } },
  { label: "Down", icon: "icon-[carbon--arrow-down]", press: { key: "ArrowDown" } },
  { label: "Up", icon: "icon-[carbon--arrow-up]", press: { key: "ArrowUp" } },
  { label: "Right", icon: "icon-[carbon--arrow-right]", press: { key: "ArrowRight" } },
  { label: "|", press: { text: "|" } },
  { label: "/", press: { text: "/" } },
  { label: "~", press: { text: "~" } },
];

interface KeyBarProps {
  ctrl: boolean;
  onCtrl: () => void;
  onPress: (key: { key: HelperKey } | { text: string }) => void;
  onSelect: () => void;
  onPaste: () => void;
}

/** Keys that on-screen keyboards lack. */
export function KeyBar(props: KeyBarProps) {
  const keys = (list: typeof KEYS) => (
    <For each={list} keyed={key => key.label}>
      {key => (
        <Key label={key().label} onPress={() => props.onPress(key().press)}>
          {key().icon ? <span class={["size-4", key().icon]} aria-hidden="true" /> : key().label}
        </Key>
      )}
    </For>
  );
  return (
    <Bar label="Terminal keys">
      {keys(KEYS)}
      <Key label="Ctrl" pressed={props.ctrl} onPress={() => props.onCtrl()}>
        Ctl
      </Key>
      {keys(MORE_KEYS)}
      <Key label="Select text" onPress={() => props.onSelect()}>
        <span class="icon-[carbon--text-selection] size-4" aria-hidden="true" />
      </Key>
      <Key label="Paste" onPress={() => props.onPaste()}>
        <span class="icon-[carbon--paste] size-4" aria-hidden="true" />
      </Key>
    </Bar>
  );
}

/** Takes the place of the keys while text can be selected. As high as they are, so that the terminal keeps its size. */
export function SelectBar(props: { onClose: () => void }) {
  return (
    <Bar label="Select text">
      <p class="flex min-w-0 flex-1 items-center px-1.5 text-xs text-muted">
        <span class="truncate">Press and hold the text to select it</span>
      </p>
      <Key label="Close" onPress={() => props.onClose()}>
        <span class="icon-[carbon--close] size-4" aria-hidden="true" />
      </Key>
    </Bar>
  );
}

function Bar(props: { label: string; children: JSX.Element }) {
  return (
    <div
      role="group"
      aria-label={props.label}
      class={[
        "flex shrink-0 scrollbar-none gap-1 overflow-x-auto overscroll-x-contain border-t border-line bg-sidebar p-1",
        // Above the bar of the system, which the keyboard covers.
        { "pb-[max(4px,env(safe-area-inset-bottom))]": keyboardInset() === 0 },
      ]}
      // The keyboard stays open only while the terminal has the focus.
      onMouseDown={event => event.preventDefault()}
    >
      {props.children}
    </div>
  );
}

function Key(props: { label: string; pressed?: boolean; onPress: () => void; children: JSX.Element }) {
  return (
    <button
      type="button"
      tabindex={-1}
      aria-label={props.label}
      aria-pressed={props.pressed === undefined ? undefined : props.pressed ? "true" : "false"}
      class={[
        "inline-flex h-8 min-w-9 shrink-0 items-center justify-center rounded-md px-1.5 font-mono text-xs select-none",
        props.pressed
          ? "bg-accent text-accent-fg hover:brightness-110 active:brightness-130"
          : "bg-bg hover:bg-hover active:bg-control-strong",
      ]}
      onClick={() => props.onPress()}
    >
      {props.children}
    </button>
  );
}
