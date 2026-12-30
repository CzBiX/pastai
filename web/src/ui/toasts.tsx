import { For, Show } from "solid-js";
import { dismissToast, toasts } from "../state/toast";
import { Button, IconButton } from "./button";

const ICONS = {
  info: "icon-[carbon--information] text-info",
  warning: "icon-[carbon--warning-alt] text-warning",
  error: "icon-[carbon--error] text-danger",
};

/** Messages below the tab bar or phone header (at most 48px high), and below the connection banner (28px) if it shows. */
export function Toasts() {
  return (
    <div
      class="pointer-events-none fixed inset-x-0 top-[calc(env(safe-area-inset-top)+56px)] z-60 flex flex-col items-center gap-2 px-3 [body:has([data-connection-banner])_&]:mt-7"
      role="status"
      aria-live="polite"
    >
      <For each={toasts()} keyed={toast => toast.id}>
        {toast => (
          <div class="pointer-events-auto flex w-full max-w-md items-start gap-2 rounded-lg border border-line bg-raised p-2 pl-3 shadow-lg">
            <span class={["mt-1.5 size-4 shrink-0", ICONS[toast().level]]} aria-hidden="true" />
            <p class="max-h-40 min-w-0 flex-1 overflow-y-auto py-1 break-words whitespace-pre-wrap select-text">
              {toast().text}
              <Show when={/^https?:/i.test(toast().url ?? "") && toast().url}>
                {url => (
                  <a class="ml-2 text-accent-text underline" href={url()} target="_blank" rel="noopener noreferrer">
                    Open link
                  </a>
                )}
              </Show>
            </p>
            <Show when={toast().action}>
              {action => <Button onClick={() => action().run()}>{action().label}</Button>}
            </Show>
            <IconButton icon="icon-[carbon--close]" label="Close" onClick={() => dismissToast(toast().id)} />
          </div>
        )}
      </For>
    </div>
  );
}
