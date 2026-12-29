import { For, Show } from "solid-js";
import type { Session } from "../../state/host";
import { compact, dollars, number, preciseShare } from "./context-usage";

const speed = new Intl.NumberFormat(undefined, { minimumFractionDigits: 1, maximumFractionDigits: 1 });

/** The figures of omp's status line: speed, cache, cost and tokens. What does not fit is left out, from the end. */
export function Stats(props: { session: Session }) {
  const stats = () => {
    const { rate, state } = props.session.data;
    const usage = state.usage;
    return [
      ...(rate
        ? [{ name: "Generation speed", icon: "icon-[carbon--meter]", value: `${speed.format(rate)} tok/s`, title: "" }]
        : []),
      ...(usage?.cacheHit
        ? [
            {
              name: "Cache hit rate",
              icon: "icon-[carbon--data-base]",
              value: preciseShare.format(usage.cacheHit),
              title: "since the last compaction",
            },
          ]
        : []),
      ...(usage?.cost
        ? [{ name: "Cost", icon: "", value: dollars(usage.cost), title: "at list prices, including subagents" }]
        : []),
      ...(usage
        ? [
            {
              name: "Input tokens",
              icon: "icon-[carbon--arrow-up]",
              value: compact.format(usage.input),
              title: `${number.format(usage.input)}, without the cache`,
            },
            {
              name: "Output tokens",
              icon: "icon-[carbon--arrow-down]",
              value: compact.format(usage.output),
              title: number.format(usage.output),
            },
          ]
        : []),
      ...(usage?.cacheRead
        ? [
            {
              name: "Tokens read from the cache",
              icon: "icon-[carbon--recently-viewed]",
              value: compact.format(usage.cacheRead),
              title: number.format(usage.cacheRead),
            },
          ]
        : []),
    ];
  };
  return (
    <Show when={stats().length > 0}>
      <div class="flex h-4 shrink-0 flex-wrap gap-x-3 overflow-hidden px-2 text-xs/4 text-muted tabular-nums [@media(max-height:480px)]:hidden">
        <For each={stats()} keyed={stat => stat.name}>
          {stat => (
            <span
              class="inline-flex items-center gap-1 whitespace-nowrap"
              title={stat().title ? `${stat().name}: ${stat().title}` : stat().name}
            >
              <Show when={stat().icon}>
                <span class={[stat().icon, "size-3 shrink-0"]} aria-hidden="true" />
              </Show>
              <span class="sr-only">{stat().name}</span>
              {stat().value}
            </span>
          )}
        </For>
      </div>
    </Show>
  );
}
