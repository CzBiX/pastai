import { createSignal, For, onSettled, Show, untrack } from "solid-js";
import type { Device } from "../protocol.gen";
import { removeHost } from "../state/app";
import type { Host } from "../state/host";
import { attempt } from "../state/toast";
import { Button } from "../ui/button";
import { FIELD } from "../ui/field";
import { Spinner } from "../ui/spinner";
import { ConfirmButton } from "./confirm-button";
import { statusText } from "./current-host";
import { closeDialog, setDialog } from "./dialog-state";
import { Group } from "./settings-group";
import { timeAgo } from "./text";

/** The name of a host, its paired devices, and the way to forget it. */
export function HostSettings(props: { host: Host }) {
  const hello = () => props.host.connection.hello();
  return (
    <div class="flex flex-col gap-5">
      <NameForm host={props.host} />
      <Group title="Connection">
        <dl class="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
          <dt class="text-muted">Status</dt>
          <dd>{statusText(props.host)}</dd>
          <dt class="text-muted">Address</dt>
          <dd class="break-all">{props.host.record.url}</dd>
          <dt class="text-muted">Version</dt>
          <dd class="truncate">{hello()?.daemonVersion ?? "Unknown"}</dd>
        </dl>
        <Show when={props.host.connection.status() === "unauthorized"}>
          <Button class="mt-3" onClick={() => setDialog({ kind: "pair", host: props.host })}>
            Pair again
          </Button>
        </Show>
      </Group>
      <Show when={props.host.connection.status() === "online"}>
        <Group title="Paired devices">
          <Devices host={props.host} />
        </Group>
      </Show>
      <div class="flex justify-end">
        <ConfirmButton
          label="Remove host"
          question="Closes its tabs. To use it again, you need to pair again."
          confirm="Remove"
          onConfirm={() => remove(props.host)}
        />
      </div>
    </div>
  );
}

async function remove(host: Host): Promise<void> {
  const deviceId = host.connection.hello()?.deviceId;
  // The daemon answers by closing the connection, or is out of reach; forget it either way.
  if (deviceId) await host.request("devices.revoke", { deviceId }).catch(() => {});
  closeDialog();
  removeHost(host.id);
}

function NameForm(props: { host: Host }) {
  // Taken once: a later change by another device must not replace what is being typed.
  const [name, setName] = createSignal(untrack(() => props.host.title()));
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal("");
  const online = () => props.host.connection.status() === "online";
  const computer = () => props.host.connection.hello()?.hostName;
  const save = async () => {
    setBusy(true);
    setError("");
    try {
      await props.host.rename(name().trim());
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <form
      class="flex flex-col gap-1.5"
      onSubmit={event => {
        event.preventDefault();
        if (!busy() && online()) void save();
      }}
    >
      <label class="flex flex-col gap-1.5">
        Name
        <span class="flex items-center gap-2">
          <input
            class={FIELD}
            type="text"
            autocomplete="off"
            maxlength="60"
            placeholder={computer() ?? props.host.name()}
            disabled={!online()}
            value={name()}
            onInput={event => setName(event.currentTarget.value)}
          />
          <Button
            type="submit"
            variant="primary"
            class="h-9"
            disabled={busy() || !online() || name().trim() === props.host.title()}
          >
            <Show when={busy()}>
              <Spinner />
            </Show>
            Save
          </Button>
        </span>
      </label>
      <p class="text-xs text-muted">
        {online()
          ? `Shown on every paired device. Leave it empty to use the computer's name, ${computer()}.`
          : "Can be changed while the host is online."}
      </p>
      <p class="break-words text-danger empty:hidden" role="alert">
        {error()}
      </p>
    </form>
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
