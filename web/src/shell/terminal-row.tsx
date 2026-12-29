import type { Terminal } from "../protocol.gen";
import { closeTab, isShown } from "../state/app";
import type { Host } from "../state/host";
import { terminalTab } from "../state/layout";
import { Menu, type MenuItem, openContextMenu } from "../ui/menu";
import { MENU_BUTTON, MenuIcon } from "./session-row";
import { goToTerminal } from "./sidebar-state";

/** A terminal in the list of its workspace: it may have no tab on this device. */
export function TerminalRow(props: { host: Host; terminal: Terminal }) {
  const shown = () => isShown(terminalTab(props.host.id, props.terminal.id));
  const actions = (): MenuItem[] => [
    {
      label: "Close terminal",
      icon: "icon-[carbon--close]",
      onSelect: () => closeTab(terminalTab(props.host.id, props.terminal.id)),
    },
  ];
  return (
    <li
      class={[
        "group relative flex items-center rounded-md hover:bg-control has-aria-expanded:bg-control",
        { "bg-control-strong/60 hover:bg-control-strong/60": shown() },
      ]}
      onContextMenu={event => openContextMenu(event, "Terminal actions", actions)}
    >
      <button
        type="button"
        aria-current={shown() ? "true" : undefined}
        title={props.terminal.title}
        onClick={() => goToTerminal(props.host, props.terminal.id, props.terminal.cwd)}
        class="flex min-h-8 min-w-0 flex-1 items-center gap-2 rounded-md py-1 pr-2 pl-2 text-left touch:min-h-11 touch:pr-0"
      >
        <span class="icon-[carbon--terminal] size-4 shrink-0 text-muted" role="img" aria-label="Terminal" />
        <span
          class={[
            "min-w-0 flex-1 truncate text-[13px]/5 touch:text-sm",
            shown() ? "text-fg" : "text-fg/80 group-hover:text-fg",
          ]}
        >
          {props.terminal.title}
        </span>
        <span class="shrink-0 text-xs text-muted can-hover:group-hover:invisible">
          {props.terminal.exit ? "Ended" : ""}
        </span>
      </button>
      <Menu label="Terminal actions" items={actions()} class={MENU_BUTTON}>
        <MenuIcon />
      </Menu>
    </li>
  );
}
