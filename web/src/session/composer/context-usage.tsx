import { Popover } from "@kobalte/core/popover";
import type { JSX } from "@solidjs/web";
import { createEffect, createMemo, createSignal, For, Show } from "solid-js";
import type { ContextBreakdown, Usage } from "../../protocol.gen";
import { ProviderLimits } from "../../shell/account-usage";
import type { Session } from "../../state/host";
import { Button } from "../../ui/button";
import { closeOnBack } from "../../ui/close-on-back";
import { levelColor, Meter, share } from "../../ui/meter";
import { Figures, usageFigures } from "../figures";

const number = new Intl.NumberFormat();
const compact = new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 1 });

/** How full the model's context is: a ring; behind it the session's usage, the account's limits and compaction. */
export function ContextUsage(props: {
  session: Session;
  class?: JSX.ClassValue;
  canCompact: boolean;
  onCompact: () => void;
}) {
  const [open, setOpen] = createSignal(false);
  const [breakdown, setBreakdown] = createSignal<ContextBreakdown | null>();
  createEffect(
    () => (open() ? props.session : undefined),
    session => {
      setBreakdown(undefined);
      if (!session) return;
      if (!session.data.state.running) {
        setBreakdown(null);
        return;
      }
      let active = true;
      void session.call<ContextBreakdown | null>("contextBreakdown").then(
        details => {
          if (active) setBreakdown(details);
        },
        () => {
          if (active) setBreakdown(null);
        },
      );
      return () => void (active = false);
    },
  );
  closeOnBack(open, () => setOpen(false));
  let panel!: HTMLElement;
  const state = () => props.session.data.state;
  const tokens = () => state().context?.tokens ?? 0;
  /** Unknown until the session's omp process runs. */
  const window = () => state().context?.window;
  const used = () => (window() ? Math.min(1, tokens() / window()!) : undefined);
  const panelUsed = () => {
    const details = breakdown();
    return details ? Math.min(1, details.used / details.window) : used();
  };
  const label = () =>
    [
      used() === undefined ? "Context and usage" : `${share.format(used()!)} of context used`,
      ...(state().usage?.cacheHit ? [`${share.format(state().usage!.cacheHit!)} cache hit rate`] : []),
    ].join(", ");
  return (
    <Popover open={open()} onOpenChange={setOpen} placement="top-end" gutter={8}>
      <Popover.Trigger
        aria-label={label()}
        title={label()}
        class={[
          "inline-flex h-7 min-w-7 shrink-0 items-center justify-center gap-1.5 rounded-md px-1.5 tabular-nums hover:bg-hover touch:h-9 touch:min-w-9",
          levelColor(used() ?? 0, "text-muted"),
          props.class,
        ]}
      >
        <svg viewBox="0 0 20 20" class="size-4 -rotate-90 touch:size-5" fill="none" stroke-width="3" aria-hidden="true">
          <circle cx="10" cy="10" r="8" class="stroke-control-strong" />
          <circle
            cx="10"
            cy="10"
            r="8"
            stroke="currentColor"
            pathLength="100"
            stroke-dasharray={`${(used() ?? 0) * 100} 100`}
          />
        </svg>
        <span class="hidden @min-[520px]:inline">
          {used() === undefined ? compact.format(tokens()) : share.format(used()!)}
        </span>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          ref={el => (panel = el)}
          tabindex="-1"
          // Not the button: a second Enter would compact.
          onOpenAutoFocus={event => {
            event.preventDefault();
            panel.focus();
          }}
          class="z-50 flex max-h-(--kb-popper-content-available-height) w-72 flex-col gap-3 overflow-y-auto rounded-lg border border-line bg-raised p-3 shadow-lg outline-none"
        >
          <section>
            <div class="flex items-baseline justify-between gap-2">
              <Popover.Title class="font-medium">Context</Popover.Title>
              <Show when={panelUsed() !== undefined}>
                <span class={["tabular-nums", levelColor(panelUsed()!, "text-muted")]}>
                  {share.format(panelUsed()!)}
                </span>
              </Show>
            </div>
            <Show
              when={breakdown()}
              fallback={
                <>
                  <Show when={used() !== undefined}>
                    <Meter used={used()!} class="mt-1.5 block" />
                  </Show>
                  <p class="mt-1 text-xs text-muted tabular-nums">
                    {number.format(tokens())}
                    <Show when={window()}>{size => <> / {number.format(size())}</>}</Show> tokens
                  </p>
                  <p class="mt-2 text-xs text-muted" role="status">
                    {breakdown() === null ? "Context breakdown unavailable" : "Loading context breakdown…"}
                  </p>
                </>
              }
            >
              {details => <ContextDetails details={details()} used={panelUsed()!} />}
            </Show>
          </section>
          <Show when={state().usage}>{usage => <Spent usage={usage()} />}</Show>
          <Show when={state().model?.provider}>
            {provider => <ProviderLimits host={props.session.host} provider={provider()} />}
          </Show>
          <Button
            class="w-full"
            disabled={!props.canCompact}
            onClick={() => {
              setOpen(false);
              props.onCompact();
            }}
          >
            Compact context
          </Button>
        </Popover.Content>
      </Popover.Portal>
    </Popover>
  );
}

function ContextDetails(props: { details: ContextBreakdown; used: number }) {
  const categories = createMemo(() =>
    props.details.categories.filter(category => category.tokens > 0).sort((a, b) => b.tokens - a.tokens),
  );
  return (
    <>
      <div class="mt-1.5 flex h-1.5 overflow-clip rounded-full bg-control-strong" aria-hidden="true">
        <span
          class={["bg-current", levelColor(props.used, "text-accent-text")]}
          style={{ width: `${props.used * 100}%` }}
        />
        <span class="ml-auto bg-info" style={{ width: `${(props.details.reserved / props.details.window) * 100}%` }} />
      </div>
      <p class="mt-1 text-xs text-muted tabular-nums">
        {number.format(props.details.used)} / {number.format(props.details.window)} tokens
      </p>
      <dl class="mt-2 grid grid-cols-3 gap-2 text-xs tabular-nums">
        <div>
          <dt class={levelColor(props.used, "text-accent-text")}>Used</dt>
          <dd>{number.format(props.details.used)}</dd>
        </div>
        <div>
          <dt class="text-muted">Available</dt>
          <dd>{number.format(props.details.available)}</dd>
        </div>
        <div>
          <dt class="text-info">Reserved</dt>
          <dd>{number.format(props.details.reserved)}</dd>
        </div>
      </dl>
      <Show when={categories().length > 0}>
        <h3 class="mt-3 text-xs font-medium text-muted">Estimated occupancy</h3>
        <dl class="mt-1 grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-0.5 text-xs tabular-nums touch:text-sm">
          <For each={categories()} keyed={category => category.id}>
            {category => (
              <>
                <dt>{category().label}</dt>
                <dd class="text-right">{number.format(category().tokens)}</dd>
              </>
            )}
          </For>
        </dl>
      </Show>
    </>
  );
}

/** What the session spent so far. */
function Spent(props: { usage: Usage }) {
  return (
    <section class="border-t border-line pt-3">
      <h3 class="font-medium">Session usage</h3>
      <Figures figures={usageFigures(props.usage, "Since the last compaction")} class="mt-1" />
    </section>
  );
}
