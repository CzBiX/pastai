import type { JSX } from "@solidjs/web";
import { createSignal, createUniqueId, Show, untrack } from "solid-js";
import type { Job, Service } from "../../protocol.gen";
import { WorkStatus, WorkTime } from "./status";
import { StopButton } from "./stop-button";
import { isRunning, type Status } from "./work";

/** A list of rows, with a heading when there are others beside it. */
export function WorkGroup(props: { heading?: string; note?: string; error?: string; children: JSX.Element }) {
  const id = createUniqueId();
  return (
    <div class="flex flex-col gap-2">
      <Show when={props.heading}>
        <div class="text-xs text-muted">
          <h3 id={id} class="font-medium">
            {props.heading}
          </h3>
          <Show when={props.note}>
            <p id={`${id}-note`}>{props.note}</p>
          </Show>
        </div>
      </Show>
      <Show when={props.error}>
        <p role="status" class="[overflow-wrap:anywhere] text-danger">
          {props.error}
        </p>
      </Show>
      {/* Safari takes a list without markers for none unless it has the role. */}
      <ul
        role="list"
        class="flex flex-col gap-2 empty:hidden"
        aria-labelledby={props.heading ? id : undefined}
        aria-describedby={props.heading && props.note ? `${id}-note` : undefined}
      >
        {props.children}
      </ul>
    </div>
  );
}

/** A background task or service; it opens to its details, which exist only while it is open. */
export function WorkRow(props: {
  of: Job | Service;
  status: Status;
  name: string;
  facts: string;
  /** Whether it starts open. */
  initial: boolean;
  onStop: () => Promise<unknown>;
  children: JSX.Element;
}) {
  // Only at the start: others that come or go must not close what is being read.
  const [open, setOpen] = createSignal(untrack(() => props.initial));
  return (
    <li class="overflow-hidden rounded-lg border border-line">
      <div class="flex items-center gap-2 pr-2">
        <button
          type="button"
          aria-expanded={open() ? "true" : "false"}
          class="flex min-w-0 flex-1 items-start gap-2 px-3 py-2 text-left hover:bg-control touch:min-h-11"
          onClick={() => setOpen(!open())}
        >
          <WorkStatus status={props.status} />
          <span class="flex min-w-0 flex-1 flex-col">
            <span class="truncate font-medium">{props.name}</span>
            <span class="flex gap-2 text-xs text-muted">
              <Show when={props.facts}>
                <span class="min-w-0 truncate">{props.facts}</span>
              </Show>
              <WorkTime of={props.of} />
            </span>
          </span>
          <span
            class={[
              "mt-0.5 icon-[carbon--chevron-right] size-4 shrink-0 text-muted transition-transform duration-100",
              { "rotate-90": open() },
            ]}
            aria-hidden="true"
          />
        </button>
        <Show when={isRunning(props.of)}>
          <StopButton label={`Stop ${props.name}`} onStop={() => props.onStop()} />
        </Show>
      </div>
      <Show when={open()}>
        <div class="flex flex-col divide-y divide-line border-t border-line">{props.children}</div>
      </Show>
    </li>
  );
}
