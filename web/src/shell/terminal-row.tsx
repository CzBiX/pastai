import type { Terminal } from "../protocol.gen";
import { closeTab, isShown } from "../state/app";
import type { Host } from "../state/host";
import { terminalTab } from "../state/layout";
import { Menu, type MenuItem, openContextMenu } from "../ui/menu";
import { MENU_BUTTON, MenuIcon } from "./session-row";
import { goToTerminal } from "./sidebar-state";
import { tabInfo, tabTooltip } from "./tab-info";

/** A terminal in the list of its workspace: it may have no tab on this device. */
export function TerminalRow(props: { host: Host; terminal: Terminal }) {
  const tab = () => terminalTab(props.host.id, props.terminal.id, props.terminal.cwd, props.terminal.sessionId);
  const shown = () => isShown(tab());
  const info = () => tabInfo(tab());
  const kind = () => (props.terminal.sessionId ? "terminal UI" : "terminal");
  const actions = (): MenuItem[] => [
    {
      label: `Close ${kind()}`,
      icon: "icon-[carbon--close]",
      onSelect: () => closeTab(tab()),
    },
  ];
  return (
    <li
      class={[
        "group relative flex items-center rounded-md",
        shown()
          ? "bg-control-strong/60 hover:bg-control-strong/80 active:bg-control-strong"
          : "hover:bg-hover has-aria-expanded:bg-hover",
      ]}
      onContextMenu={event => openContextMenu(event, "Terminal actions", actions)}
    >
      <button
        type="button"
        aria-current={shown() ? "true" : undefined}
        title={tabTooltip(info())}
        onClick={() => goToTerminal(props.host, props.terminal)}
        class="flex min-h-8 min-w-0 flex-1 items-center gap-2 rounded-md py-1 pr-2 pl-2 text-left touch:min-h-9 touch:pr-0"
      >
        <span
          class={["size-4 shrink-0 text-muted", info().icon]}
          role="img"
          aria-label={props.terminal.sessionId ? "Terminal UI" : "Terminal"}
        />
        <span
          class={[
            "min-w-0 flex-1 truncate text-[13px]/5 touch:text-sm",
            shown() ? "text-fg" : "text-fg/80 group-hover:text-fg",
          ]}
        >
          {info().title}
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
