import { Popover } from "@kobalte/core/popover";
import type { JSX } from "@solidjs/web";
import { createSignal, Show } from "solid-js";
import type { ContextUsage as Usage } from "../../protocol.gen";
import { Button } from "../../ui/button";

const number = new Intl.NumberFormat();

/** How full the model's context is: a ring, with the numbers and compaction behind it. */
export function ContextUsage(props: {
  usage: Usage;
  class?: JSX.ClassValue;
  canCompact: boolean;
  onCompact: () => void;
}) {
  const [open, setOpen] = createSignal(false);
  let panel!: HTMLElement;
  const percent = () =>
    props.usage.window ? Math.min(100, Math.round((props.usage.tokens / props.usage.window) * 100)) : undefined;
  const color = () => ((percent() ?? 0) >= 95 ? "text-danger" : (percent() ?? 0) >= 80 ? "text-warning" : "text-muted");
  const label = () => (percent() === undefined ? "Context usage" : `${percent()}% of context used`);
  return (
    <Popover open={open()} onOpenChange={setOpen} placement="top-end" gutter={8}>
      <Popover.Trigger
        aria-label={label()}
        title={label()}
        class={[
          "inline-flex size-7 shrink-0 items-center justify-center rounded-md hover:bg-control touch:size-11",
          color(),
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
            stroke-dasharray={`${percent() ?? 0} 100`}
          />
        </svg>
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
          class="z-50 w-64 rounded-lg border border-line bg-raised p-3 shadow-lg outline-none"
        >
          <div class="flex items-baseline justify-between gap-2">
            <Popover.Title class="font-medium">Context</Popover.Title>
            <Show when={percent() !== undefined}>
              <span class={["tabular-nums", color()]}>{percent()}%</span>
            </Show>
          </div>
          <p class="mt-1 text-xs text-muted tabular-nums">
            {number.format(props.usage.tokens)}
            <Show when={props.usage.window}>{window => <> / {number.format(window())}</>}</Show> token
          </p>
          <Button
            class="mt-3 w-full"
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
