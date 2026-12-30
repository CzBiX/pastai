import { Show } from "solid-js";
import { sessionTab } from "../state/layout";
import { tabInfo } from "../shell/tab-info";
import { baseName } from "../shell/text";
import { Menu } from "../ui/menu";
import { shortcut } from "./keys";
import type { CodeSelection } from "./reference";
import type { Send } from "./send";

const PART =
  "inline-flex h-8 items-center gap-1.5 bg-accent text-accent-fg hover:brightness-110 active:brightness-130 touch:h-10";

/** Floats over a file while lines are selected: hands them to a session, by default the one last used. */
export function SendBar(props: {
  selection: CodeSelection | undefined;
  send: Send;
  cwd: string;
  /** The keyboard of a phone may cover the bottom. */
  atTop: boolean;
}) {
  const title = () => {
    const [target] = props.send.targets();
    return target && titleOf(target);
  };
  const lines = (selection: CodeSelection) =>
    selection.to > selection.from ? `Lines ${selection.from}–${selection.to}` : `Line ${selection.from}`;
  return (
    <Show when={props.selection}>
      {selection => (
        <div
          class={[
            "absolute right-4 z-10 flex max-w-[calc(100%-32px)] divide-x divide-accent-fg/30 overflow-hidden rounded-lg shadow-lg",
            props.atTop ? "top-2" : "bottom-[max(16px,env(safe-area-inset-bottom))]",
          ]}
          // The selection stays.
          onMouseDown={event => event.preventDefault()}
        >
          <button
            type="button"
            class={[PART, "min-w-0 px-3 font-medium"]}
            title={`${title() ? `Add to the message in “${title()}”` : "Start a session with this code"} (${shortcut("L", true)})`}
            onClick={() => void props.send.send()}
          >
            <span class="icon-[carbon--chat] size-4 shrink-0" aria-hidden="true" />
            <span class="truncate">Send to {title() ? "agent" : "new session"}</span>
            <span class="shrink-0 text-xs font-normal">{lines(selection())}</span>
          </button>
          <Show when={props.send.targets().length > 0}>
            <Menu
              label="Choose a session"
              items={[
                ...props.send.targets().map((target, index) => ({
                  label: distinct(props.send.targets().map(titleOf), index),
                  description: target.cwd === props.cwd ? undefined : target.cwd,
                  icon: "icon-[carbon--chat]",
                  onSelect: () => void props.send.send(target),
                })),
                {
                  label: `New session in ${baseName(props.cwd)}`,
                  icon: "icon-[carbon--add]",
                  separated: true,
                  onSelect: () => void props.send.startNew(),
                },
              ]}
              class={`${PART} px-2 touch:px-3.5`}
            >
              <span class="icon-[carbon--chevron-down] size-4" aria-hidden="true" />
            </Menu>
          </Show>
        </div>
      )}
    </Show>
  );
}

const titleOf = (target: { hostId: string; sessionId: string }) =>
  tabInfo(sessionTab(target.hostId, target.sessionId)).title;

/** Menus tell items apart by their label, and sessions can have the same title. */
function distinct(titles: string[], index: number): string {
  const same = titles.slice(0, index).filter(title => title === titles[index]).length;
  return same > 0 ? `${titles[index]} (${same + 1})` : titles[index]!;
}
