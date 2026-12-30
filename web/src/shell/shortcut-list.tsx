import type { JSX } from "@solidjs/web";
import { For, Show } from "solid-js";
import { altShortcut, shiftShortcut, shortcut } from "../files/keys";
import { inApp } from "../lib/android";
import { isMac, isTouch, ownWindow } from "../state/ui";
import { Group } from "./settings-group";

/** The keyboard shortcuts of the app, except what arrow keys do in any list or menu. */
export function ShortcutList() {
  return (
    <div class="flex flex-col gap-5">
      {/* The Android app has no window for them, and cannot be installed as one either. */}
      <Show when={!inApp}>
        <Group title="Tabs">
          <Rows>
            <Row keys={[shortcut("N")]}>New session</Row>
            <Row keys={[shortcut("T")]}>New terminal</Row>
            <Row keys={[shortcut("W")]}>Close the tab, or the window when there is none</Row>
            <Row keys={[shortcut("1…9")]}>Show the tab at that position</Row>
            <Row keys={[shortcut("[", true), shortcut("]", true)]}>Previous or next tab</Row>
          </Rows>
          <Show when={!ownWindow()}>
            <Note>
              These work only when Pastai is installed as an app with its own window. In a browser tab, the browser uses
              them.
            </Note>
          </Show>
        </Group>
      </Show>
      <Group title="Tab bar, while a tab has the focus">
        <Rows>
          <Row keys={["←", "→"]}>Go to the previous or next tab</Row>
          <Row keys={[altShortcut("←"), altShortcut("→")]}>Move the tab</Row>
          <Row keys={[isMac ? "⌦" : "Delete"]}>Close the tab</Row>
        </Rows>
      </Group>
      <Group title="Session">
        <Rows>
          <Row keys={[isTouch() ? shortcut("Enter") : "Enter"]}>Send, or steer the current turn</Row>
          <Row keys={[altShortcut("Enter")]}>Send after the current turn ends</Row>
          <Row keys={[isTouch() ? "Enter" : shiftShortcut("Enter")]}>New line</Row>
          <Row keys={["Tab"]}>Accept the suggestion</Row>
          <Row keys={["Esc"]}>Close the side question, or stop the turn or command</Row>
          <Row keys={[shortcut("Enter")]}>Submit the answers to a question</Row>
          <Row keys={["←", "→"]}>Previous or next image, while one is open</Row>
        </Rows>
      </Group>
      <Group title="Files and changes">
        <Rows>
          <Row keys={[shortcut("P")]}>Go to file</Row>
          <Row keys={[shortcut("S")]}>Save the file</Row>
          <Row keys={[shortcut("F")]}>Find in the file</Row>
          <Row keys={[shiftShortcut("↑"), shiftShortcut("↓")]}>Select lines in a diff</Row>
          <Row keys={[shortcut("L", true)]}>Send the selected lines to the agent</Row>
        </Rows>
      </Group>
      <Group title="Terminal">
        <Rows>
          <Row keys={[shortcut("C", !isMac)]}>Copy</Row>
          <Row keys={[shortcut("V", !isMac)]}>Paste</Row>
        </Rows>
        <Show when={!isMac}>
          <Note>While a terminal has the focus, all other shortcuts with Ctrl go to its program.</Note>
        </Show>
      </Group>
    </div>
  );
}

function Rows(props: { children: JSX.Element }) {
  return <ul class="divide-y divide-line rounded-lg border border-line">{props.children}</ul>;
}

function Row(props: { keys: string[]; children: JSX.Element }) {
  return (
    <li class="flex min-h-9 items-center gap-3 px-3 py-1.5">
      <span class="min-w-0 flex-1">{props.children}</span>
      <span class="flex shrink-0 gap-1">
        <For each={props.keys}>
          {keys => <kbd class="rounded-sm bg-control px-1.5 py-0.5 font-sans text-xs whitespace-nowrap">{keys}</kbd>}
        </For>
      </span>
    </li>
  );
}

function Note(props: { children: JSX.Element }) {
  return <p class="mt-2 text-xs text-muted">{props.children}</p>;
}
