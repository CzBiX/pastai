import type { JSX } from "@solidjs/web";
import { Show } from "solid-js";
import type { Session } from "../../state/host";
import { dollars } from "./context-usage";

const speed = new Intl.NumberFormat(undefined, { minimumFractionDigits: 1, maximumFractionDigits: 1 });

/** Generation speed and cost, one above the other where the toolbar is narrow; the other figures are behind the context ring. */
export function Stats(props: { session: Session; class?: JSX.ClassValue }) {
  const rate = () => props.session.data.rate;
  const cost = () => props.session.data.state.usage?.cost;
  return (
    <Show when={rate() || cost()}>
      <div
        class={[
          "flex shrink-0 flex-col items-end px-1 text-[10px]/3 whitespace-nowrap text-muted tabular-nums @max-[340px]:hidden @min-[520px]:flex-row @min-[520px]:gap-3 @min-[520px]:text-xs",
          props.class,
        ]}
      >
        <Show when={rate()}>
          <span title="Generation speed">
            <span class="sr-only">Generation speed </span>
            {speed.format(rate())} tok/s
          </span>
        </Show>
        <Show when={cost()}>
          {value => (
            <span title="Cost at list prices, including subagents">
              <span class="sr-only">Cost </span>
              {dollars(value())}
            </span>
          )}
        </Show>
      </div>
    </Show>
  );
}
