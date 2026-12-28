import type { JSX } from "@solidjs/web";
import { createSignal, For, onSettled, Show } from "solid-js";
import type { Device } from "../protocol.gen";
import { removeHost } from "../state/app";
import type { Host } from "../state/host";
import { attempt } from "../state/toast";
import { setTheme, type Theme, theme } from "../state/ui";
import { Spinner } from "../ui/spinner";
import { ConfirmButton } from "./confirm-button";
import { timeAgo } from "./text";

const THEMES: { value: Theme; label: string }[] = [
  { value: "system", label: "System" },
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
];

export function Settings(props: { host: Host }) {
  return (
    <div class="flex flex-col gap-5">
      <Group title="Appearance">
        <div class="flex gap-1 rounded-lg bg-control p-1" role="radiogroup" aria-label="Theme">
          <For each={THEMES}>
            {option => (
              <label class="flex h-8 flex-1 cursor-pointer items-center justify-center rounded-md text-muted has-checked:bg-bg has-checked:font-medium has-checked:text-fg has-focus-visible:outline-2 has-focus-visible:outline-accent-text touch:h-11">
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
      <Group title="Paired devices">
        <Devices host={props.host} />
      </Group>
      <Group title="Host">
        <dl class="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
          <dt class="text-muted">Name</dt>
          <dd class="truncate">{props.host.record.name}</dd>
          <dt class="text-muted">Version</dt>
          <dd class="truncate">{props.host.connection.hello()?.daemonVersion ?? "Not connected"}</dd>
        </dl>
        <div class="mt-3 flex justify-end">
          <ConfirmButton
            label="Disconnect this device"
            question="You will need to pair again to use it."
            confirm="Disconnect"
            onConfirm={() => disconnect(props.host)}
          />
        </div>
      </Group>
    </div>
  );
}

async function disconnect(host: Host): Promise<void> {
  const deviceId = host.connection.hello()?.deviceId;
  // The daemon answers by closing the connection, or is out of reach; forget it either way.
  if (deviceId) await host.request("devices.revoke", { deviceId }).catch(() => {});
  removeHost(host.id);
}

function Group(props: { title: string; children: JSX.Element }) {
  return (
    <section>
      <h3 class="mb-2 text-xs font-medium text-muted">{props.title}</h3>
      {props.children}
    </section>
  );
}

function Devices(props: { host: Host }) {
  const [devices, setDevices] = createSignal<Device[]>();
  const [error, setError] = createSignal("");
  const load = async () => {
    try {
      const list = await props.host.request<Device[]>("devices.list");
      setDevices(list.toSorted((a, b) => Number(b.current) - Number(a.current) || b.lastSeenAt - a.lastSeenAt));
      setError("");
    } catch (failure) {
      setError((failure as Error).message);
    }
  };
  const revoke = async (deviceId: string) => {
    await attempt(props.host.request("devices.revoke", { deviceId }));
    await load();
  };
  onSettled(() => void load());
  return (
    <Show
      when={!error()}
      fallback={
        <p class="text-danger" role="alert">
          {error()}
        </p>
      }
    >
      <Show when={devices()} fallback={<Spinner class="text-muted" />}>
        {list => (
          <ul class="divide-y divide-line rounded-lg border border-line">
            <For each={list()} keyed={device => device.id}>
              {device => (
                <li class="flex min-h-12 flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2">
                  <span class="min-w-32 flex-1">
                    <span class="block truncate">{device().name}</span>
                    <span class="block text-xs text-muted">
                      {device().current
                        ? "This device"
                        : device().online
                          ? "Online"
                          : `Last used ${timeAgo(device().lastSeenAt)}`}
                    </span>
                  </span>
                  <Show when={!device().current}>
                    <ConfirmButton
                      label="Revoke"
                      question="It is disconnected immediately."
                      confirm="Revoke"
                      onConfirm={() => revoke(device().id)}
                    />
                  </Show>
                </li>
              )}
            </For>
          </ul>
        )}
      </Show>
    </Show>
  );
}
