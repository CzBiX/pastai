import type { JSX } from "@solidjs/web";
import { createEffect, createSignal, Show, untrack } from "solid-js";
import { inApp } from "../lib/android";
import { RequestError } from "../lib/connection";
import { pair } from "../state/app";
import type { Host } from "../state/host";
import { Button } from "../ui/button";
import { FIELD } from "../ui/field";
import { Spinner } from "../ui/spinner";
import { closeDialog } from "./dialog-state";
import { deviceName, forgetLinkToken, linkToken, type PairTarget, parseTarget } from "./pair-link";

/** The page of a browser that is not paired; a pair link does so by itself. */
export function Pairing(props: { revoked: boolean; onCancel?: () => void }) {
  return (
    <main class="flex h-full flex-col items-center overflow-y-auto p-6">
      <PairForm
        class="my-auto w-full max-w-sm"
        // The app comes from no daemon, so the link has to say which one.
        url={inApp ? undefined : location.origin}
        token={linkToken()}
        // Also when it paired with another daemon than the one of the page.
        onPaired={forgetLinkToken}
        onCancel={props.onCancel}
      >
        <div class="flex flex-col gap-2">
          <img src="/icon.svg" alt="" class="size-10 rounded-lg" />
          <h1 class="text-lg font-medium">{props.revoked ? "This device was revoked" : "Pair this device"}</h1>
          <p class="text-muted">
            On the computer running Pastai, run <PairCommand />, then{" "}
            {inApp ? "paste a link this phone can reach." : "open the link or paste the token here."}
          </p>
        </div>
      </PairForm>
    </main>
  );
}

/** Adds a host by its pair link, or pairs a known one again. */
export function PairHostForm(props: { host?: Host }) {
  return (
    <PairForm url={props.host?.record.url} onPaired={closeDialog}>
      <p class="text-muted">
        <Show
          when={props.host}
          fallback={
            <>
              On the other computer, run <PairCommand /> and paste a link this device can reach.
            </>
          }
        >
          On that computer, run <PairCommand /> and paste the token.
        </Show>
      </p>
    </PairForm>
  );
}

function PairCommand() {
  return <code class="rounded-sm bg-control px-1 py-0.5 font-mono text-fg select-text">pastai pair</code>;
}

/** A page on HTTPS may only connect to HTTPS and to its own computer. */
const isBlocked = (url: string): boolean =>
  location.protocol === "https:" && /^http:\/\/(?!(?:localhost|127\.0\.0\.1|\[::1\])(?::|$))/.test(url);

interface PairFormProps {
  /** The address of the daemon a token alone is for; without it, only a link will do. */
  url?: string;
  /** Pairs with it at once. */
  token?: string;
  class?: string;
  /** What to do, above the fields. */
  children: JSX.Element;
  onPaired?: () => void;
  onCancel?: () => void;
}

function PairForm(props: PairFormProps) {
  const [link, setLink] = createSignal(untrack(() => props.token ?? ""));
  const [name, setName] = createSignal(
    inApp ? "Android app" : deviceName(navigator.userAgent, navigator.maxTouchPoints),
  );
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal("");
  /** How to pair with the daemon of this form after its link led elsewhere. */
  const hint = (url: string) =>
    props.url && url !== props.url ? ` To pair with ${props.url}, paste only the token.` : "";
  const start = async (target: PairTarget, device: string) => {
    setBusy(true);
    setError("");
    try {
      await pair(target.url, target.token, device.trim());
      props.onPaired?.();
    } catch (failure) {
      const lost = failure instanceof RequestError && failure.code === "disconnected";
      setError(lost ? `Could not connect to ${target.url}.${hint(target.url)}` : (failure as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const submit = () => {
    const target = parseTarget(link(), props.url);
    if (!target)
      setError(`Paste the whole link, like https://host.example.com/#pair=…${props.url ? ", or only the token." : ""}`);
    else if (isBlocked(target.url))
      setError(
        `This page uses HTTPS, so the browser only lets it connect to hosts with an HTTPS address.${hint(target.url)}`,
      );
    else void start(target, name());
  };
  createEffect(
    () => props.token,
    token => {
      if (!token) return;
      setLink(token);
      // With the name as it is now: typing another one must not pair again.
      const [url, device] = untrack(() => [props.url!, name()]);
      void start({ url, token }, device);
    },
  );
  return (
    <form
      class={["flex flex-col gap-4", props.class]}
      onSubmit={event => {
        event.preventDefault();
        if (!busy()) submit();
      }}
    >
      {props.children}
      <label class="flex flex-col gap-1.5">
        {props.url ? "Pairing link or token" : "Pairing link"}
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
      <Show when={props.onCancel}>
        {cancel => (
          <Button class="h-9" disabled={busy()} onClick={() => cancel()()}>
            Cancel
          </Button>
        )}
      </Show>
    </form>
  );
}
