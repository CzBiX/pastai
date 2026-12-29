import { createEffect, For, Show } from "solid-js";
import type { Session } from "../../state/host";
import { attempt } from "../../state/toast";

/** The filled part of a level's circle, as in omp's status line. */
const FILL: Record<string, string> = {
  minimal: "M8 8V3.5A4.5 4.5 0 0 1 11.18 4.82Z",
  low: "M8 8V3.5A4.5 4.5 0 0 1 12.5 8Z",
  medium: "M8 3.5A4.5 4.5 0 0 1 8 12.5Z",
  high: "M8 8V3.5A4.5 4.5 0 1 1 3.5 8Z",
  xhigh: "M8 3.5A4.5 4.5 0 0 1 8 12.5A4.5 4.5 0 0 1 8 3.5Z",
};
const ICON: Record<string, string> = {
  off: "icon-[carbon--error]",
  auto: "icon-[carbon--shuffle]",
  max: "icon-[carbon--fire]",
  persistent: "icon-[carbon--infinity-symbol]",
};
/**
 * As high as the tall letters of the text beside it, or it looks out of line. For a parent with `items-baseline`:
 * browsers round the position of text in its line differently, so a centered icon is 1px off in Firefox.
 */
const ICON_BOX = "size-3 shrink-0 translate-y-px";
const SHORT: Record<string, string> = { minimal: "min", medium: "med" };

const levelName = (level: string): string => level.charAt(0).toUpperCase() + level.slice(1);

function LevelIcon(props: { level: string }) {
  return (
    <Show
      when={FILL[props.level]}
      fallback={<Show when={ICON[props.level]}>{icon => <span class={[icon(), ICON_BOX]} aria-hidden="true" />}</Show>}
    >
      {fill => (
        <svg viewBox="0 0 16 16" class={ICON_BOX} aria-hidden="true">
          <circle cx="8" cy="8" r="6.5" fill="none" stroke="currentColor" stroke-width="1.25" />
          <path d={fill()} fill="currentColor" />
        </svg>
      )}
    </Show>
  );
}

/** The levels of the session's model, none while they are unknown or it cannot think. */
const levelsOf = (session: Session): string[] => session.data.state.thinkingLevels ?? [];
const levelOf = (session: Session): string => session.data.state.thinking || "off";

/** The current level, shown after the model. */
export function ThinkingLevel(props: { session: Session; iconOnly: boolean }) {
  const level = () => levelOf(props.session);
  return (
    <Show when={levelsOf(props.session).length > 0}>
      <span class="flex shrink-0 items-baseline gap-1">
        <span aria-hidden="true">·</span>
        <LevelIcon level={level()} />
        <span class="sr-only">Thinking level: {levelName(level())}</span>
        <span class={{ "@max-[340px]:hidden": props.iconOnly }} aria-hidden="true">
          {SHORT[level()] ?? level()}
        </span>
      </span>
    </Show>
  );
}

/** Sets the level, for the model picker. */
export function ThinkingLevels(props: { session: Session; class?: string }) {
  let row: HTMLDivElement | undefined;
  createEffect(
    () => [levelOf(props.session), levelsOf(props.session)] as const,
    () => {
      // They do not all fit on a phone.
      const current = row?.querySelector<HTMLElement>("[aria-pressed=true]");
      if (row && current) row.scrollLeft = current.offsetLeft - (row.clientWidth - current.offsetWidth) / 2;
    },
  );
  return (
    <Show when={levelsOf(props.session).length > 0}>
      <div role="group" aria-label="Thinking level" class={props.class}>
        <span class="text-xs text-muted" aria-hidden="true">
          Thinking level
        </span>
        <div
          ref={el => (row = el)}
          class="relative flex gap-1 overflow-x-auto overscroll-x-contain p-0.5 max-sm:-mx-4 max-sm:scrollbar-none max-sm:px-4"
        >
          <For each={levelsOf(props.session)}>
            {level => (
              <button
                type="button"
                aria-pressed={level === levelOf(props.session) ? "true" : "false"}
                aria-label={levelName(level)}
                title={levelName(level)}
                // The search keeps the focus.
                onMouseDown={event => event.preventDefault()}
                onClick={() => void attempt(props.session.call("setThinking", { level }))}
                class={[
                  "flex h-8 shrink-0 items-center rounded-md px-2.5 touch:h-11",
                  level === levelOf(props.session)
                    ? "bg-control-strong font-medium"
                    : "text-muted max-sm:bg-control can-hover:hover:bg-control can-hover:hover:text-fg",
                ]}
              >
                <span class="flex items-baseline gap-1.5">
                  <LevelIcon level={level} />
                  {SHORT[level] ?? level}
                </span>
              </button>
            )}
          </For>
        </div>
      </div>
    </Show>
  );
}
