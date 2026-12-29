import { Show } from "solid-js";
import type { Session } from "../../state/host";
import { attempt } from "../../state/toast";
import { Menu } from "../../ui/menu";

/** How full the circle of a level is in percent, as in omp's status line; above 100, as rounding would leave a gap. */
const FILL: Record<string, number> = { minimal: 12.5, low: 25, medium: 50, high: 75, xhigh: 110 };
const ICON: Record<string, string> = {
  off: "icon-[carbon--error]",
  auto: "icon-[carbon--shuffle]",
  max: "icon-[carbon--fire]",
  persistent: "icon-[carbon--infinity-symbol]",
};
const SHORT: Record<string, string> = { minimal: "min", medium: "med" };

const levelName = (level: string): string => level.charAt(0).toUpperCase() + level.slice(1);

function LevelIcon(props: { level: string }) {
  return (
    <Show
      when={FILL[props.level]}
      fallback={
        <Show when={ICON[props.level]}>
          {icon => <span class={[icon(), "size-3.5 shrink-0"]} aria-hidden="true" />}
        </Show>
      }
    >
      {fill => (
        <svg
          viewBox="0 0 16 16"
          class="size-3.5 shrink-0 -rotate-90"
          fill="none"
          stroke="currentColor"
          aria-hidden="true"
        >
          <circle cx="8" cy="8" r="6.5" stroke-width="1.25" />
          {/* A stroke as wide as its radius is a pie. */}
          <circle cx="8" cy="8" r="2.25" stroke-width="4.5" pathLength="100" stroke-dasharray={`${fill()} 100`} />
        </svg>
      )}
    </Show>
  );
}

export function ThinkingMenu(props: { session: Session; class?: string }) {
  const state = () => props.session.data.state;
  const level = () => state().thinking || "off";
  return (
    <Show when={(state().thinkingLevels?.length ?? 0) > 0}>
      <span class="-mr-0.5 -ml-1 shrink-0 text-muted touch:mx-0" aria-hidden="true">
        ·
      </span>
      <Menu
        label={`Thinking level: ${levelName(level())}`}
        class={props.class}
        items={state().thinkingLevels!.map(item => ({
          label: levelName(item),
          checked: item === state().thinking,
          onSelect: () => void attempt(props.session.call("setThinking", { level: item })),
        }))}
      >
        <LevelIcon level={level()} />
        <span class="truncate">{SHORT[level()] ?? level()}</span>
      </Menu>
    </Show>
  );
}
