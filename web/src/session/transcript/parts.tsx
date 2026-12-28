import type { JSX } from "@solidjs/web";
import { createEffect, createSignal, onSettled, Show, useContext } from "solid-js";
import type { Item } from "../../protocol.gen";
import { attempt } from "../../state/toast";
import { IconButton } from "../../ui/button";
import { Spinner } from "../../ui/spinner";
import { TranscriptContext } from "./context";
import { duration } from "./text";

export function CopyButton(props: { text: () => string; label?: string; class?: string }) {
  const [copied, setCopied] = createSignal(false);
  createEffect(copied, value => {
    if (!value) return;
    const timer = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(timer);
  });
  return (
    <IconButton
      icon={copied() ? "icon-[carbon--checkmark]" : "icon-[carbon--copy]"}
      label={copied() ? "Copied" : (props.label ?? "Copy")}
      class={props.class}
      onClick={() => void attempt(navigator.clipboard.writeText(props.text()).then(() => setCopied(true)))}
    />
  );
}

/** Loads the rest of an item with something `cut`. */
export function ShowAll(props: { itemId: string; cut: boolean }) {
  const transcript = useContext(TranscriptContext);
  const [loading, setLoading] = createSignal(false);
  return (
    <Show when={props.cut && !transcript.full[props.itemId]}>
      <button
        type="button"
        disabled={loading()}
        class="inline-flex h-7 items-center gap-1.5 self-start text-xs text-accent-text hover:underline touch:h-11"
        onClick={async event => {
          const button = event.currentTarget;
          setLoading(true);
          await transcript.loadFull(props.itemId, button.parentElement ?? button);
          setLoading(false);
        }}
      >
        Show all
        <Show when={loading()}>
          <Spinner class="size-3" />
        </Show>
      </button>
    </Show>
  );
}

/** Whether a text or the diff of the item was cut. */
export const isCut = (item: Item): boolean =>
  item.diffTruncated === true || (item.blocks?.some(block => block.type !== "tool" && !!block.truncated) ?? false);

/** A box of plain text in a tool's details. `tail` stays at the end while text is added. */
export function Output(props: { text: string; label?: string; tail?: boolean; danger?: boolean }) {
  return (
    <div class="group/output relative touch:min-h-11">
      <div
        class={["flex max-h-80 overflow-auto", props.tail ? "flex-col-reverse" : "flex-col"]}
        tabindex="0"
        role="region"
        aria-label={props.label ?? "Output"}
      >
        <pre
          class={[
            "px-3 py-2 pr-10 font-mono text-xs touch:pr-12 leading-[1.6] break-words whitespace-pre-wrap [overflow-wrap:anywhere]",
            { "text-danger": props.danger === true },
          ]}
        >
          {props.text}
        </pre>
      </div>
      <CopyButton
        text={() => props.text}
        class="absolute top-1 right-1 bg-raised focus-visible:opacity-100 can-hover:opacity-0 can-hover:group-hover/output:opacity-100 touch:top-0 touch:right-0"
      />
    </div>
  );
}

/** A line across the transcript with a label in it. */
export function Divider(props: { icon: string; children: JSX.Element }) {
  return (
    <div class="flex items-center gap-3 text-xs text-muted">
      <span class="h-px flex-1 bg-line" />
      <span class="flex min-w-0 items-center gap-1.5">
        <span class={["size-3.5 shrink-0", props.icon]} aria-hidden="true" />
        {props.children}
      </span>
      <span class="h-px flex-1 bg-line" />
    </div>
  );
}

/** The line that opens and closes the part with this `id`. */
export function Toggle(props: { id: string; initial?: boolean; class: string; children: JSX.Element }) {
  const transcript = useContext(TranscriptContext);
  const open = () => transcript.isOpen(props.id, props.initial);
  return (
    <button
      type="button"
      aria-expanded={open() ? "true" : "false"}
      class={["flex items-center gap-2 text-left hover:bg-control touch:min-h-11", props.class]}
      onClick={event => transcript.setOpen(props.id, !open(), event.currentTarget)}
    >
      {props.children}
      <span
        class={[
          "icon-[carbon--chevron-right] size-3.5 shrink-0 text-muted transition-transform duration-100",
          { "rotate-90": open() },
        ]}
        aria-hidden="true"
      />
    </button>
  );
}

export function Elapsed(props: { since: number }) {
  const [now, setNow] = createSignal(Date.now());
  onSettled(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  });
  return <span class="shrink-0 tabular-nums">{duration(now() - props.since)}</span>;
}
