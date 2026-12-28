import { Show } from "solid-js";
import type { Session } from "../../state/host";
import { attempt } from "../../state/toast";
import { Menu } from "../../ui/menu";

const levelName = (level: string): string => level.charAt(0).toUpperCase() + level.slice(1);

export function ThinkingMenu(props: { session: Session; class?: string }) {
  const state = () => props.session.data.state;
  return (
    <Show when={(state().thinkingLevels?.length ?? 0) > 0}>
      <Menu
        label="Thinking level"
        class={props.class}
        items={state().thinkingLevels!.map(level => ({
          label: levelName(level),
          checked: level === state().thinking,
          onSelect: () => void attempt(props.session.call("setThinking", { level })),
        }))}
      >
        <span class="icon-[carbon--idea] size-4 shrink-0" aria-hidden="true" />
        <span class="whitespace-nowrap">{levelName(state().thinking || "default")}</span>
      </Menu>
    </Show>
  );
}
