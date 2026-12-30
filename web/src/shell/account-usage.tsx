import { createEffect, For, onSettled, Show } from "solid-js";
import type { AccountLimits, UsageLimit } from "../protocol.gen";
import type { Host } from "../state/host";
import { Button } from "../ui/button";
import { levelColor, Meter, share } from "../ui/meter";
import { Spinner } from "../ui/spinner";
import { setDialog } from "./dialog-state";
import { clockTime, timeAgo, timeUntil } from "./text";

/** omp keeps its answers for five minutes, so asking more often shows nothing new. */
const MAX_AGE = 5 * 60_000;
/** Also how soon a failed request is repeated. */
const CHECK_INTERVAL = 60_000;

/** The first limit of each window: omp lists those of single models after the general ones. */
const mainLimits = (limits: UsageLimit[]) =>
  limits.filter((limit, index) => !limit.window || limits.findIndex(l => l.window === limit.window) === index);

const SHORT_WINDOWS: Record<string, string> = { daily: "1d", weekly: "7d", monthly: "mo", "30d": "mo" };

/** "5h" or "mo"; the label when the window has no such name. */
const shortName = ({ window = "", label }: UsageLimit) =>
  SHORT_WINDOWS[window] ?? (/^\d+[mhd]$/.test(window) ? window : label);

/** The usage limits of all accounts in a line at the bottom of the sidebar; nothing when there are none. */
export function UsageSummary(props: { host: Host }) {
  createEffect(
    () => [props.host.usage, props.host.connection.status()] as const,
    ([usage, status]) => {
      if (status !== "online") return;
      const check = () => {
        if (!document.hidden) void usage.refresh(MAX_AGE);
      };
      check();
      const timer = setInterval(check, CHECK_INTERVAL);
      document.addEventListener("visibilitychange", check);
      return () => {
        clearInterval(timer);
        document.removeEventListener("visibilitychange", check);
      };
    },
  );
  const accounts = () => props.host.usage.accounts() ?? [];
  const name = (account: AccountLimits) =>
    account.name && accounts().filter(other => other.provider === account.provider).length > 1
      ? account.name
      : account.provider;
  const label = () =>
    `Usage: ${accounts()
      .map(account => {
        const limits = mainLimits(account.limits).map(limit => `${share.format(limit.used)} ${shortName(limit)}`);
        return `${name(account)} ${limits.join(", ")}`;
      })
      .join("; ")}`;
  return (
    <Show when={accounts().length > 0}>
      <div class="border-b border-line px-2 py-1">
        <button
          type="button"
          class="flex min-h-8 w-full items-center rounded-md px-2 py-1.5 text-xs tabular-nums hover:bg-hover touch:min-h-11"
          aria-label={label()}
          title={label()}
          onClick={() => setDialog({ kind: "usage", host: props.host })}
        >
          {/* Three lines at most; the dialog has all accounts. */}
          <span class="@container flex max-h-14 min-w-0 flex-1 flex-wrap gap-x-3 gap-y-1 overflow-hidden">
            <For each={accounts()} keyed={false}>
              {account => <AccountSummary name={name(account())} limits={mainLimits(account().limits)} />}
            </For>
          </span>
        </button>
      </div>
    </Show>
  );
}

/** An account and its windows. A narrow sidebar leaves out the bars, then the names of the windows. */
function AccountSummary(props: { name: string; limits: UsageLimit[] }) {
  const many = () => props.limits.length > 2;
  return (
    <span class="flex max-w-full min-w-0 flex-auto items-center gap-2">
      <span class="mr-auto max-w-24 min-w-0 truncate text-muted">{props.name}</span>
      <For each={props.limits} keyed={false}>
        {limit => (
          <>
            <Meter
              used={limit().used}
              calm="text-muted"
              class={["-mr-1 hidden w-4 min-w-0 flex-1", many() ? "@min-[280px]:block" : "@min-[220px]:block"]}
            />
            <span class="flex shrink-0 gap-1">
              <span class={levelColor(limit().used, "text-fg")}>{share.format(limit().used)}</span>
              <span class={["max-w-20 truncate text-muted", { "hidden @min-[220px]:block": many() }]}>
                {shortName(limit())}
              </span>
            </span>
          </>
        )}
      </For>
    </span>
  );
}

const fullTime = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "medium" });

/** All limits of all accounts, in a dialog. */
export function UsageDetails(props: { host: Host }) {
  const usage = () => props.host.usage;
  onSettled(() => void usage().refresh());
  return (
    <div class="flex flex-col gap-4">
      <Show when={usage().failed()}>
        <p class="text-warning" role="status">
          The limits could not be updated and may be out of date.
        </p>
      </Show>
      <For each={usage().accounts() ?? []} keyed={false}>
        {account => (
          <section>
            <h3 class="flex items-baseline gap-2">
              <span class="shrink-0 font-medium">{account().provider}</span>
              <span class="min-w-0 flex-1 truncate text-xs text-muted">{account().name}</span>
              <Show when={account().fetchedAt}>
                {at => (
                  <span class="shrink-0 text-xs text-muted" title={fullTime.format(at())}>
                    Updated {timeAgo(at())}
                  </span>
                )}
              </Show>
            </h3>
            <For each={account().limits} keyed={false}>
              {limit => <LimitDetails limit={limit()} />}
            </For>
          </section>
        )}
      </For>
      <Button class="self-end" disabled={usage().loading()} onClick={() => void usage().refresh()}>
        <span class={["icon-[carbon--renew] size-4", { "animate-spin": usage().loading() }]} aria-hidden="true" />
        Refresh
      </Button>
    </div>
  );
}

/** A limit on three lines: how much is used, the bar, and when it resets. */
function LimitDetails(props: { limit: UsageLimit }) {
  return (
    <div class="mt-3 tabular-nums">
      <div class="flex justify-between gap-2">
        <span class="min-w-0 truncate">{props.limit.label}</span>
        <span class={["shrink-0", levelColor(props.limit.used, "text-fg")]}>{share.format(props.limit.used)} used</span>
      </div>
      <Meter used={props.limit.used} class="mt-1 block h-1.5!" />
      <Show when={props.limit.resetsAt}>
        {at => (
          <p class="mt-1 text-muted">
            resets in {timeUntil(at())} · {clockTime(at())}
          </p>
        )}
      </Show>
    </div>
  );
}

/** The limits of one provider, below a session's context; nothing when it has none. */
export function ProviderLimits(props: { host: Host; provider: string }) {
  const usage = () => props.host.usage;
  onSettled(() => void usage().refresh());
  const accounts = () =>
    usage()
      .accounts()
      ?.filter(account => account.provider === props.provider);
  return (
    <Show when={accounts()?.length !== 0}>
      <section class="border-t border-line pt-3">
        <h3 class="flex items-center gap-2 font-medium">
          Account limits
          <Show when={!accounts() && !usage().failed()}>
            <Spinner class="text-muted" />
          </Show>
        </h3>
        <Show when={usage().failed() && !accounts()}>
          <p class="mt-1 text-xs text-muted">Could not be loaded</p>
        </Show>
        <For each={accounts() ?? []} keyed={false}>
          {account => (
            <div class="mt-1">
              <Show when={accounts()!.length > 1 && account().name}>
                <p class="truncate text-xs text-muted">{account().name}</p>
              </Show>
              <LimitRows limits={account().limits} />
            </div>
          )}
        </For>
      </section>
    </Show>
  );
}

/** The limits in the narrow panel of the context ring, on two lines each. */
function LimitRows(props: { limits: UsageLimit[] }) {
  return (
    <For each={props.limits} keyed={false}>
      {limit => (
        <div class="mt-1.5 text-xs tabular-nums">
          <div class="flex justify-between gap-2">
            <span class="min-w-0 truncate">{limit().label}</span>
            <span class="shrink-0 text-muted">
              <span class={levelColor(limit().used, "text-fg")}>{share.format(limit().used)}</span>
              <Show when={limit().resetsAt}>{at => <> · resets in {timeUntil(at())}</>}</Show>
            </span>
          </div>
          <Meter used={limit().used} class="mt-1.5 block" />
        </div>
      )}
    </For>
  );
}
