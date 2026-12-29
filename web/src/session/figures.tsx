import type { JSX } from "@solidjs/web";
import { For } from "solid-js";
import type { Usage } from "../protocol.gen";

export interface Figure {
  name: string;
  value: string;
  title?: string;
}

const number = new Intl.NumberFormat();
const compact = new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 1 });
const share = new Intl.NumberFormat(undefined, { style: "percent", maximumFractionDigits: 1 });

export const dollars = (value: number) =>
  value.toLocaleString(undefined, {
    style: "currency",
    currency: "USD",
    currencyDisplay: "narrowSymbol",
    // A cheap session would show as $0.00.
    maximumFractionDigits: value < 0.1 ? 4 : 2,
  });

/** `since` says what the cache hit rate is about. */
export const usageFigures = (
  { input, output, cacheRead, cacheWrite, cost, cacheHit }: Usage,
  since?: string,
): Figure[] => [
  ...(cacheHit ? [{ name: "Cache hit rate", value: share.format(cacheHit), title: since }] : []),
  { name: "Input", value: compact.format(input), title: number.format(input) },
  { name: "Output", value: compact.format(output), title: number.format(output) },
  { name: "Cache read", value: compact.format(cacheRead), title: number.format(cacheRead) },
  { name: "Cache write", value: compact.format(cacheWrite), title: number.format(cacheWrite) },
  ...(cost ? [{ name: "Cost", value: dollars(cost), title: "At list prices, including subagents" }] : []),
];

/** Names and values, one pair per line. */
export function Figures(props: { figures: Figure[]; class?: JSX.ClassValue }) {
  return (
    <dl
      class={["grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-0.5 text-xs tabular-nums touch:text-sm", props.class]}
    >
      <For each={props.figures} keyed={figure => figure.name}>
        {figure => (
          <>
            <dt class="text-muted">{figure().name}</dt>
            <dd class="text-right [overflow-wrap:anywhere]" title={figure().title}>
              {figure().value}
            </dd>
          </>
        )}
      </For>
    </dl>
  );
}
