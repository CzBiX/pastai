import { createEffect, createSignal, Show, untrack } from "solid-js";
import { hosts, pair, removeHost } from "../state/app";
import { Button } from "../ui/button";
import { FIELD } from "../ui/field";
import { Spinner } from "../ui/spinner";
import { deviceName, linkToken, parseToken } from "./pair-link";

/** Makes this browser a paired device; a pair link does so by itself. */
export function Pairing(props: { revoked: boolean }) {
  const [link, setLink] = createSignal(linkToken);
  const [name, setName] = createSignal(deviceName(navigator.userAgent, navigator.maxTouchPoints));
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal("");
  const start = async (token: string, device: string) => {
    setBusy(true);
    setError("");
    try {
      await pair(location.origin, token, device.trim());
      // A daemon that was set up anew has another id: its old entry is of no use.
      for (const host of hosts()) if (host.connection.status() === "unauthorized") removeHost(host.id);
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setBusy(false);
    }
  };
  createEffect(linkToken, token => {
    if (!token) return;
    // With the name as it is now: typing another one must not pair again.
    void start(token, untrack(name));
  });
  return (
    <main class="flex h-full flex-col items-center overflow-y-auto p-6">
      <form
        class="my-auto flex w-full max-w-sm flex-col gap-4"
        onSubmit={event => {
          event.preventDefault();
          if (!busy()) void start(parseToken(link()), name());
        }}
      >
        <div class="flex flex-col gap-2">
          <img src="/icon.svg" alt="" class="size-10 rounded-lg" />
          <h1 class="text-lg font-medium">{props.revoked ? "This device was revoked" : "Pair this device"}</h1>
          <p class="text-muted">
            On the computer running pastai, run{" "}
            <code class="rounded-sm bg-control px-1 py-0.5 font-mono text-fg">pastai pair</code>, then open the link it
            prints or paste it here.
          </p>
        </div>
        <label class="flex flex-col gap-1.5">
          Pairing link or token
          <input
            class={FIELD}
            type="text"
            autocomplete="off"
            autocapitalize="off"
            spellcheck="false"
            required
            value={link()}
            onInput={event => setLink(event.currentTarget.value)}
          />
        </label>
        <label class="flex flex-col gap-1.5">
          Device name
          <input
            class={FIELD}
            type="text"
            autocomplete="off"
            maxlength="60"
            required
            value={name()}
            onInput={event => setName(event.currentTarget.value)}
          />
        </label>
        <p class="break-words text-danger empty:hidden" role="alert">
          {error()}
        </p>
        <Button type="submit" variant="primary" class="h-9" disabled={busy()}>
          <Show when={busy()}>
            <Spinner />
          </Show>
          {busy() ? "Pairing…" : "Pair"}
        </Button>
      </form>
    </main>
  );
}
