import { HoverCard } from "@kobalte/core/hover-card";
import { createEffect, createSignal, Show } from "solid-js";
import type { Turn } from "../../protocol.gen";
import { isMobile, isTouch } from "../../state/ui";
import { IconButton } from "../../ui/button";
import { Sheet } from "../../ui/sheet";
import { type Figure, Figures, usageFigures } from "../figures";
import type { TurnEnd } from "./rows";
import { duration, fullTime, shortTime, speed, took } from "./text";

const ICON = "icon-[carbon--chart-column]";
const LABEL = "Turn stats";
/** How long a tap shows the end time. */
const REVEAL_MS = 3000;

const figures = ({ turn, endedAt, model }: TurnEnd): Figure[] => {
  const { startedAt, steps = 0, modelMs, ttftMs, rate, usage }: Turn = turn;
  return [
    ...(model ? [{ name: "Model", value: model }] : []),
    ...(rate ? [{ name: "Speed", value: speed(rate), title: "Average of the turn, without tools" }] : []),
    { name: "Elapsed", value: took(endedAt - startedAt) },
    ...(modelMs ? [{ name: "Model time", value: took(modelMs), title: "Waiting for replies and reading them" }] : []),
    ...(ttftMs
      ? [{ name: steps > 1 ? "Average TTFT" : "TTFT", value: took(ttftMs), title: "Time to the first token" }]
      : []),
    ...(steps > 1 ? [{ name: "Steps", value: String(steps), title: "Replies of the model" }] : []),
    ...(usage ? usageFigures(usage) : []),
  ];
};

/** The figures of a turn: in a card on hover, in a sheet where there is no hover. */
export function TurnStats(props: { end: TurnEnd; class?: string }) {
  const [open, setOpen] = createSignal(false);
  return (
    <Show
      when={isMobile() || isTouch()}
      fallback={
        <HoverCard
          open={open()}
          onOpenChange={setOpen}
          placement="top-start"
          gutter={4}
          openDelay={100}
          closeDelay={100}
        >
          <HoverCard.Trigger
            as="button"
            type="button"
            role="button"
            aria-label={LABEL}
            aria-expanded={open() ? "true" : "false"}
            class={[
              "inline-flex size-7 shrink-0 items-center justify-center rounded-md hover:bg-control hover:text-fg data-expanded:text-fg",
              props.class,
            ]}
            onClick={() => setOpen(true)}
          >
            <span class={["size-4", ICON]} aria-hidden="true" />
          </HoverCard.Trigger>
          <HoverCard.Portal>
            <HoverCard.Content
              role="dialog"
              aria-label={LABEL}
              class="z-50 w-60 rounded-lg border border-line bg-raised p-3 shadow-lg outline-none"
            >
              <h3 class="font-medium">{LABEL}</h3>
              <Figures figures={figures(props.end)} class="mt-1" />
            </HoverCard.Content>
          </HoverCard.Portal>
        </HoverCard>
      }
    >
      <IconButton icon={ICON} label={LABEL} class={props.class} aria-haspopup="dialog" onClick={() => setOpen(true)} />
      <Sheet open={open()} onOpenChange={setOpen} title={LABEL}>
        <Figures figures={figures(props.end)} class="gap-y-2" />
      </Sheet>
    </Show>
  );
}

/** How long the agent worked; when it ended while the pointer is on it, or for a moment after a tap. */
export function TurnTime(props: { end: TurnEnd }) {
  const [revealed, setRevealed] = createSignal(false);
  createEffect(revealed, value => {
    if (!value) return;
    const timer = setTimeout(() => setRevealed(false), REVEAL_MS);
    return () => clearTimeout(timer);
  });
  const worked = () => `Worked for ${duration(Math.max(1000, props.end.endedAt - props.end.turn.startedAt))}`;
  return (
    <button
      type="button"
      aria-label={`${worked()}, ended ${fullTime(props.end.endedAt)}`}
      // Both texts take their place, so nothing moves when they swap.
      class="group/time grid min-h-7 cursor-default items-center px-1 text-left whitespace-nowrap tabular-nums touch:min-h-11"
      onClick={() => setRevealed(value => !value)}
    >
      <span class={["col-start-1 row-start-1 can-hover:group-hover/time:opacity-0", { "opacity-0": revealed() }]}>
        {worked()}
      </span>
      <time
        class={["col-start-1 row-start-1 can-hover:group-hover/time:opacity-100", { "opacity-0": !revealed() }]}
        datetime={new Date(props.end.endedAt).toISOString()}
      >
        {shortTime(props.end.endedAt)}
      </time>
    </button>
  );
}
