import { createSignal, For, Show } from "solid-js";
import type { SessionSummary } from "../protocol.gen";
import { isShown, keepTab, sessionTitle, severalHosts } from "../state/app";
import type { Host } from "../state/host";
import { sessionTab } from "../state/layout";
import { Elapsed } from "../session/transcript/parts";
import { Menu, openContextMenu } from "../ui/menu";
import { copyActions, sessionActions } from "./session-actions";
import { goTo } from "./sidebar-state";
import { StatusIcon } from "./status-icon";
import { baseName, timeAgo } from "./text";

const PAGE = 20;

export interface HostSession {
  host: Host;
  session: SessionSummary;
}

interface SessionListProps {
  /** In the order to show. */
  sessions: HostSession[];
  /** Rows shown before "Show more". */
  first: number;
  /** Names the workspace, and the host when there are several, in every row. */
  mixed?: boolean;
  /** A click keeps the session open, instead of only previewing it. */
  keep?: boolean;
}

export function SessionList(props: SessionListProps) {
  const [more, setMore] = createSignal(0);
  const limit = () => props.first + more();
  return (
    <>
      <ul>
        <For each={props.sessions.slice(0, limit())} keyed={({ host, session }) => `${host.id}:${session.id}`}>
          {row => <SessionRow host={row().host} session={row().session} mixed={props.mixed} keep={props.keep} />}
        </For>
      </ul>
      <Show when={props.sessions.length > limit()}>
        <button
          type="button"
          class="h-7 w-full rounded-md pl-8 text-left text-xs text-muted hover:bg-hover hover:text-fg touch:h-9"
          onClick={() => setMore(count => count + PAGE)}
        >
          Show more ({props.sessions.length - limit()})
        </button>
      </Show>
    </>
  );
}

export const MENU_BUTTON =
  "inline-flex size-7 shrink-0 items-center justify-center rounded-md text-muted hover:bg-hover hover:text-fg can-hover:absolute can-hover:right-0.5 can-hover:opacity-0 can-hover:group-focus-within:opacity-100 can-hover:group-hover:opacity-100 can-hover:aria-expanded:opacity-100 touch:size-9";

export function MenuIcon() {
  return <span class="icon-[carbon--overflow-menu-horizontal] size-4" aria-hidden="true" />;
}

function SessionRow(props: { host: Host; session: SessionSummary; mixed?: boolean; keep?: boolean }) {
  // A menu costs more than the rest of its row, so it is made when first opened.
  const [menuUsed, setMenuUsed] = createSignal(false);
  const shown = () => isShown(sessionTab(props.host.id, props.session.id));
  const actions = () => [
    ...sessionActions(props.host, props.session.id, { newTerminal: true }),
    ...copyActions(sessionTab(props.host.id, props.session.id)),
  ];
  const keep = () => keepTab(sessionTab(props.host.id, props.session.id));
  /** Set while the agent works. */
  const turnStartedAt = () => (props.session.status === "working" ? props.session.turnStartedAt : undefined);
  const detail = () =>
    props.session.unsupported
      ? "Created by a newer omp, upgrade Pastai"
      : props.mixed
        ? [baseName(props.session.cwd), severalHosts() ? props.host.name() : ""].filter(Boolean).join(" · ")
        : "";
  return (
    <li
      class={[
        "group relative flex items-center rounded-md",
        shown()
          ? "bg-control-strong/60 hover:bg-control-strong/80 active:bg-control-strong"
          : "hover:bg-hover has-aria-expanded:bg-hover",
      ]}
      onContextMenu={event => openContextMenu(event, "Session actions", actions)}
    >
      <button
        type="button"
        disabled={props.session.unsupported}
        aria-current={shown() ? "true" : undefined}
        title={sessionTitle(props.session)}
        onClick={() => {
          goTo(props.host.id, props.session.id);
          if (props.keep) keep();
        }}
        onDblClick={keep}
        class="flex min-h-8 min-w-0 flex-1 items-center gap-2 rounded-md py-1 pr-2 pl-2 text-left touch:min-h-9 touch:pr-0"
      >
        <Show
          when={props.session.status === "idle" && props.session.pinned}
          fallback={<StatusIcon status={props.session.status} />}
        >
          <span class="icon-[carbon--pin-filled] size-4 shrink-0 text-muted" role="img" aria-label="Pinned" />
        </Show>
        <span
          class={[
            "min-w-0 flex-1",
            { "opacity-60": props.session.archived === true || props.session.unsupported === true },
          ]}
        >
          <span
            class={[
              "block truncate text-[13px]/5 touch:text-sm",
              props.session.unread || shown() ? "text-fg" : "text-fg/80 group-hover:text-fg",
              { "font-medium": props.session.unread === true },
            ]}
          >
            {sessionTitle(props.session)}
          </span>
          <Show when={detail()}>
            <span class="block truncate text-xs text-muted">{detail()}</span>
          </Show>
        </span>
        <span class="flex shrink-0 items-center gap-1.5 text-xs text-muted can-hover:group-focus-within:invisible can-hover:group-hover:invisible can-hover:group-has-aria-expanded:invisible">
          <Show when={props.session.archived}>
            <span class="icon-[carbon--archive] size-3.5" role="img" aria-label="Archived" />
          </Show>
          <Show when={turnStartedAt()} fallback={timeAgo(props.session.modifiedAt)}>
            {since => <Elapsed since={since()} />}
          </Show>
          <Show when={props.session.unread}>
            <span class="size-2 rounded-full bg-status-ready" role="img" aria-label="Unread" />
          </Show>
        </span>
      </button>
      <Show
        when={menuUsed()}
        fallback={
          <button
            type="button"
            class={MENU_BUTTON}
            aria-label="Session actions"
            title="Session actions"
            aria-haspopup="menu"
            onClick={() => setMenuUsed(true)}
          >
            <MenuIcon />
          </button>
        }
      >
        <Menu label="Session actions" items={actions()} class={MENU_BUTTON} defaultOpen>
          <MenuIcon />
        </Menu>
      </Show>
    </li>
  );
}
