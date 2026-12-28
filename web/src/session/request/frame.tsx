import type { JSX } from "@solidjs/web";
import { createEffect, createMemo, createSignal, createUniqueId, Show } from "solid-js";
import type { RequestProps } from "./answer";

interface FrameProps extends RequestProps {
  icon: string;
  title: JSX.Element;
  children?: JSX.Element;
  /** Buttons; those of the first request stay in view while it scrolls. */
  actions: JSX.Element;
  /** Makes the panel a form. */
  onSubmit?: () => void;
  onKeyDown?: (event: KeyboardEvent & { currentTarget: HTMLFormElement }) => void;
}

/** The card every request is shown in. */
export function Frame(props: FrameProps) {
  const id = createUniqueId();
  const count = () => props.session.data.requests.length;
  const index = createMemo(() => props.session.data.requests.findIndex(request => request.id === props.request.id));
  return (
    <form
      novalidate
      aria-labelledby={id}
      class="relative shrink-0 rounded-lg border border-line bg-raised"
      onSubmit={event => {
        event.preventDefault();
        props.onSubmit?.();
      }}
      onKeyDown={event => props.onKeyDown?.(event)}
    >
      <header class="flex items-start gap-2 px-3 pt-2.5">
        <span class={["mt-0.5 size-4 shrink-0 text-warning", props.icon]} aria-hidden="true" />
        <h2 id={id} class="min-w-0 flex-1 font-medium break-words whitespace-pre-wrap">
          {props.title}
        </h2>
        <Show when={count() > 1}>
          <span class="shrink-0 text-xs leading-5 text-muted tabular-nums" title="Requests waiting for an answer">
            {index() + 1}/{count()}
          </span>
        </Show>
      </header>
      <div class="flex flex-col gap-3 px-3 pt-2 pb-3">
        {props.children}
        <Show when={props.request.expiresAt}>{at => <Expiry at={at()} />}</Show>
      </div>
      <footer
        class={[
          "flex flex-wrap items-center justify-end gap-2 rounded-b-lg border-t border-line bg-raised px-3 py-2",
          // Of a later request only the buttons could be in view, without what they answer.
          { "sticky -bottom-px": index() === 0 },
        ]}
      >
        {props.actions}
      </footer>
    </form>
  );
}

function Expiry(props: { at: number }) {
  const [now, setNow] = createSignal(Date.now());
  createEffect(
    () => props.at,
    () => {
      const timer = setInterval(() => setNow(Date.now()), 1000);
      return () => clearInterval(timer);
    },
  );
  const left = () => Math.max(0, Math.ceil((props.at - now()) / 1000));
  return (
    <p class="flex items-center gap-1.5 text-xs text-muted">
      <span class="icon-[carbon--time] size-3.5 shrink-0" aria-hidden="true" />
      <span class="tabular-nums" role="timer">
        {left() > 0
          ? `${Math.floor(left() / 60)}:${String(left() % 60).padStart(2, "0")} left before omp uses the default answer`
          : "Time is up, omp uses the default answer"}
      </span>
    </p>
  );
}

/** Text whose first paragraphs give context and whose last one asks. */
export function splitQuestion(text: string): { context: string; question: string } {
  const at = text.trim().lastIndexOf("\n\n");
  return at < 0
    ? { context: "", question: text.trim() }
    : { context: text.slice(0, at).trim(), question: text.slice(at).trim() };
}

export function Context(props: { text: string | undefined }) {
  return (
    <Show when={props.text}>
      <p class="break-words whitespace-pre-wrap text-muted">{props.text}</p>
    </Show>
  );
}
