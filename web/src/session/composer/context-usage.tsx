import { Popover } from "@kobalte/core/popover";
import type { JSX } from "@solidjs/web";
import { createEffect, createSignal, For, Show } from "solid-js";
import type { AccountLimits, LimitsResult, SessionUsage } from "../../protocol.gen";
import { timeUntil } from "../../shell/text";
import type { Host, Session } from "../../state/host";
import { Button } from "../../ui/button";
import { Spinner } from "../../ui/spinner";

export const number = new Intl.NumberFormat();
export const compact = new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 1 });
const share = new Intl.NumberFormat(undefined, { style: "percent", maximumFractionDigits: 0 });
export const preciseShare = new Intl.NumberFormat(undefined, { style: "percent", maximumFractionDigits: 1 });
export const dollars = (value: number) =>
  value.toLocaleString(undefined, {
    style: "currency",
    currency: "USD",
    currencyDisplay: "narrowSymbol",
    // A cheap session would show as $0.00.
    maximumFractionDigits: value < 0.1 ? 4 : 2,
  });

/** Color of a gauge by how much of it is used (0 to 1). */
const levelColor = (used: number, calm: string) => (used >= 0.95 ? "text-danger" : used >= 0.8 ? "text-warning" : calm);

/** How full the model's context is: a ring; behind it the session's usage, the account's limits and compaction. */
export function ContextUsage(props: {
  session: Session;
  class?: JSX.ClassValue;
  canCompact: boolean;
  onCompact: () => void;
}) {
  const [open, setOpen] = createSignal(false);
  let panel!: HTMLElement;
  const state = () => props.session.data.state;
  const tokens = () => state().context?.tokens ?? 0;
  /** Unknown until the session's omp process runs. */
  const window = () => state().context?.window;
  const used = () => (window() ? Math.min(1, tokens() / window()!) : undefined);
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
          "inline-flex h-7 min-w-7 shrink-0 items-center justify-center gap-1.5 rounded-md px-1.5 text-xs tabular-nums hover:bg-control touch:h-11 touch:min-w-11",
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
              <Show when={used() !== undefined}>
                <span class={["tabular-nums", levelColor(used()!, "text-muted")]}>{share.format(used()!)}</span>
              </Show>
            </div>
            <Show when={used() !== undefined}>
              <Bar used={used()!} />
            </Show>
            <p class="mt-1 text-xs text-muted tabular-nums">
              {number.format(tokens())}
              <Show when={window()}>{size => <> / {number.format(size())}</>}</Show> tokens
            </p>
          </section>
          <Show when={state().usage}>{usage => <Spent usage={usage()} />}</Show>
          <Show when={state().model?.provider}>
            {provider => <Limits host={props.session.host} provider={provider()} />}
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

function Bar(props: { used: number }) {
  return (
    <div class="mt-1.5 h-1 overflow-hidden rounded-full bg-control-strong" aria-hidden="true">
      <div
        class={["h-full rounded-full bg-current", levelColor(props.used, "text-accent-text")]}
        style={{ width: `${Math.min(1, props.used) * 100}%` }}
      />
    </div>
  );
}

/** What the session spent so far. */
function Spent(props: { usage: SessionUsage }) {
  const rows = () => {
    const { input, output, cacheRead, cacheWrite, cost, cacheHit } = props.usage;
    return [
      ...(cacheHit
        ? [{ name: "Cache hit rate", value: preciseShare.format(cacheHit), title: "Since the last compaction" }]
        : []),
      { name: "Input", value: compact.format(input), title: number.format(input) },
      { name: "Output", value: compact.format(output), title: number.format(output) },
      { name: "Cache read", value: compact.format(cacheRead), title: number.format(cacheRead) },
      { name: "Cache write", value: compact.format(cacheWrite), title: number.format(cacheWrite) },
      ...(cost ? [{ name: "Cost", value: dollars(cost), title: "At list prices, including subagents" }] : []),
    ];
  };
  return (
    <section class="border-t border-line pt-3">
      <h3 class="font-medium">Session usage</h3>
      <dl class="mt-1 grid grid-cols-[1fr_auto] gap-x-3 gap-y-0.5 text-xs tabular-nums">
        <For each={rows()} keyed={row => row.name}>
          {row => (
            <>
              <dt class="text-muted">{row().name}</dt>
              <dd class="text-right" title={row().title}>
                {row().value}
              </dd>
            </>
          )}
        </For>
      </dl>
    </section>
  );
}

/** The last answers, shown while a new one is on its way: it takes seconds. */
const knownLimits = new Map<string, AccountLimits[]>();

/** The usage limits of the model's provider; nothing when it has none. */
function Limits(props: { host: Host; provider: string }) {
  const [accounts, setAccounts] = createSignal<AccountLimits[]>();
  const [failed, setFailed] = createSignal(false);
  createEffect(
    () => [props.host, props.provider] as const,
    ([host, provider]) => {
      const key = `${host.id}:${provider}`;
      let current = true;
      setFailed(false);
      setAccounts(knownLimits.get(key));
      host.request<LimitsResult>("usage.limits", { provider }).then(
        result => {
          knownLimits.set(key, result.accounts);
          if (current) setAccounts(result.accounts);
        },
        () => current && setFailed(true),
      );
      return () => {
        current = false;
      };
    },
  );
  return (
    <Show when={accounts()?.length !== 0}>
      <section class="border-t border-line pt-3">
        <h3 class="flex items-center gap-2 font-medium">
          Account limits
          <Show when={!accounts() && !failed()}>
            <Spinner class="text-muted" />
          </Show>
        </h3>
        <Show when={failed() && !accounts()}>
          <p class="mt-1 text-xs text-muted">Could not be loaded</p>
        </Show>
        <For each={accounts() ?? []} keyed={false}>
          {account => (
            <div class="mt-1 text-xs tabular-nums">
              <Show when={accounts()!.length > 1 && account().name}>
                <p class="truncate text-muted">{account().name}</p>
              </Show>
              <For each={account().limits} keyed={false}>
                {limit => (
                  <div class="mt-1.5">
                    <div class="flex justify-between gap-2">
                      <span class="min-w-0 truncate">{limit().label}</span>
                      <span class="shrink-0 text-muted">
                        <span class={levelColor(limit().used, "text-fg")}>{share.format(limit().used)}</span>
                        <Show when={limit().resetsAt}>{at => <> · resets {timeUntil(at())}</>}</Show>
                      </span>
                    </div>
                    <Bar used={limit().used} />
                  </div>
                )}
              </For>
            </div>
          )}
        </For>
      </section>
    </Show>
  );
}
