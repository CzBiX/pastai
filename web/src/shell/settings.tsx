import type { JSX } from "@solidjs/web";
import { createSignal, For, Show } from "solid-js";
import { hosts } from "../state/app";
import { inApp } from "../lib/android";
import { canNotify, notificationsBlocked, notificationsOn, setNotifications } from "../state/notifications";
import { isMobile, setTheme, type Theme, theme } from "../state/ui";
import { Button } from "../ui/button";
import { statusText } from "./current-host";
import { setDialog } from "./dialog-state";
import { Group } from "./settings-group";

const THEMES: { value: Theme; label: string }[] = [
  { value: "system", label: "System" },
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
];

export function Settings() {
  return (
    <div class="flex flex-col gap-5">
      <Group title="Appearance">
        <div class="flex gap-1 rounded-lg bg-control p-1" role="radiogroup" aria-label="Theme">
          <For each={THEMES}>
            {option => (
              <label class="flex h-8 flex-1 cursor-pointer items-center justify-center rounded-md text-muted hover:bg-hover hover:text-fg has-checked:bg-bg has-checked:font-medium has-checked:text-fg has-focus-visible:outline-2 has-focus-visible:outline-accent-text touch:h-9">
                <input
                  type="radio"
                  name="theme"
                  class="sr-only"
                  checked={theme() === option.value}
                  onChange={() => setTheme(option.value)}
                />
                {option.label}
              </label>
            )}
          </For>
        </div>
      </Group>
      <Group title="Notifications">
        <Notifications />
      </Group>
      {/* Elsewhere `SettingsNav` lists these. */}
      <Show when={isMobile()}>
        <Group title="Keyboard">
          <div class="rounded-lg border border-line p-1">
            <OpenButton onClick={() => setDialog({ kind: "shortcuts" })}>Keyboard shortcuts</OpenButton>
          </div>
        </Group>
        <Group title="Hosts">
          <Hosts />
        </Group>
      </Show>
    </div>
  );
}

/** Opens a dialog of its own. */
function OpenButton(props: { onClick: () => void; children: JSX.Element }) {
  return (
    <button
      type="button"
      class="flex min-h-11 w-full items-center gap-3 rounded-md px-2 py-1 text-left hover:bg-hover"
      onClick={() => props.onClick()}
    >
      <span class="min-w-0 flex-1">{props.children}</span>
      <span class="icon-[carbon--chevron-right] size-4 shrink-0 text-muted" aria-hidden="true" />
    </button>
  );
}

/** The paired hosts; each opens its own settings. */
function Hosts() {
  return (
    <>
      <ul class="divide-y divide-line rounded-lg border border-line">
        <For each={hosts()} keyed={host => host.id}>
          {host => (
            <li class="p-1">
              <OpenButton onClick={() => setDialog({ kind: "host", host: host() })}>
                <span class="block truncate">{host().name()}</span>
                <span class="block truncate text-xs text-muted">
                  {statusText(host())} · {host().record.url}
                </span>
              </OpenButton>
            </li>
          )}
        </For>
      </ul>
      <Button class="mt-2" onClick={() => setDialog({ kind: "pair" })}>
        <span class="icon-[carbon--add] size-4" aria-hidden="true" />
        Add host
      </Button>
    </>
  );
}

function Notifications() {
  const [blocked, setBlocked] = createSignal(notificationsBlocked());
  const change = async (input: HTMLInputElement) => {
    input.checked = await setNotifications(input.checked);
    setBlocked(notificationsBlocked());
  };
  return (
    <label class={["flex min-h-8 items-start gap-3 touch:min-h-9", { "cursor-pointer": canNotify }]}>
      <input
        type="checkbox"
        class="mt-0.5 size-4 shrink-0"
        checked={notificationsOn()}
        disabled={!canNotify}
        onChange={event => void change(event.currentTarget)}
      />
      <span>
        <span class="block">Notify when a turn ends or needs input</span>
        <span class="block text-xs text-muted">
          {inApp
            ? "Not available in the Android app yet."
            : !canNotify
              ? "Needs HTTPS or localhost. On iPhone and iPad, add Pastai to the Home Screen first."
              : blocked()
                ? "Blocked for this site. Allow notifications in the browser's site settings, then turn this on."
                : "For sessions open in a tab, while Pastai is open but not in front."}
        </span>
      </span>
    </label>
  );
}
