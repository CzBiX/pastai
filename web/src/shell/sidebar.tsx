import { createMemo, createSignal, For, mapArray, Show } from "solid-js";
import type { SessionSummary } from "../protocol.gen";
import { findHost, hosts, severalHosts } from "../state/app";
import type { Host } from "../state/host";
import { IconButton } from "../ui/button";
import { UsageSummary } from "./account-usage";
import { setDialog } from "./dialog-state";
import { HostGroup } from "./host-group";
import { HostSwitch } from "./host-switch";
import { groupSessions, inOrder, listSessions, type SessionGroups } from "./session-groups";
import { type HostSession, SessionList } from "./session-row";
import { sidebar } from "./sidebar-state";

/** The sessions of the chosen host, and those of all hosts that need attention; new ones start on `host`. `onCollapse` hides it, on a PC. */
export function Sidebar(props: { host: Host; onCollapse?: () => void }) {
  const [query, setQuery] = createSignal("");
  const [archived, setArchived] = createSignal(false);
  const views = createMemo(
    mapArray(hosts, host => {
      const sessions = createMemo(() => listSessions(host));
      // Apart, and compared: titles of terminals change often, and must not group the sessions again.
      const terminalDirectories = createMemo(
        () => [...new Set(Object.values(host.terminals.list.terminals).map(terminal => terminal.cwd))],
        { equals: (a, b) => a.length === b.length && a.every((path, index) => path === b[index]) },
      );
      const groups = createMemo(() =>
        groupSessions(
          host.list.workspaces,
          sessions(),
          { query: query(), archived: archived() },
          terminalDirectories(),
        ),
      );
      return { host, groups };
    }),
  );
  /** Sessions of all hosts. */
  const together = (pick: (groups: SessionGroups) => SessionSummary[]): HostSession[] =>
    views().flatMap(({ host, groups }) => pick(groups()).map(session => ({ host, session })));
  const searching = () => query().trim() !== "";
  /** The host whose workspaces are listed. A search finds those of all hosts. */
  const chosen = () => (sidebar.host ? findHost(sidebar.host) : undefined) ?? hosts()[0];
  const listed = () => (searching() ? views() : views().filter(({ host }) => host === chosen()));
  const empty = () => views().every(({ groups }) => Object.values(groups()).every(group => group.length === 0));
  return (
    <nav class="flex min-h-0 flex-1 flex-col" aria-label="Sessions">
      <div class="flex h-10 shrink-0 items-center gap-1 px-2 touch:h-13">
        <button
          type="button"
          class="flex h-8 min-w-0 flex-1 items-center gap-2 rounded-md px-2 font-medium hover:bg-control touch:h-11"
          onClick={() => setDialog({ kind: "session", host: props.host })}
        >
          <span class="icon-[carbon--add] size-4 shrink-0" aria-hidden="true" />
          New session
        </button>
        <Show when={props.onCollapse}>
          {collapse => (
            <IconButton icon="icon-[carbon--side-panel-close]" label="Hide sidebar" onClick={() => collapse()()} />
          )}
        </Show>
      </div>
      <div class="flex shrink-0 items-center gap-1 px-2 pb-2">
        <label class="flex h-8 min-w-0 flex-1 items-center gap-2 rounded-md border border-line bg-bg px-2 focus-within:border-accent-text touch:h-11">
          <span class="icon-[carbon--search] size-4 shrink-0 text-muted" aria-hidden="true" />
          <input
            type="search"
            class="min-w-0 flex-1 bg-transparent outline-none placeholder:text-muted"
            placeholder="Search sessions"
            aria-label="Search sessions"
            value={query()}
            onInput={event => setQuery(event.currentTarget.value)}
          />
        </label>
        <IconButton
          icon="icon-[carbon--archive]"
          label="Show archived"
          aria-pressed={archived() ? "true" : "false"}
          class={{ "bg-control-strong text-fg": archived() }}
          onClick={() => setArchived(shown => !shown)}
        />
      </div>
      <div class="min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 pb-3">
        <Section
          title="Needs input"
          icon="icon-[carbon--warning] text-status-input"
          sessions={together(groups => groups.needsInput)}
        />
        <Section
          title="Ready to review"
          icon="icon-[carbon--checkmark-outline] text-status-ready"
          sessions={together(groups => groups.ready)}
        />
        <Section
          title="Working"
          icon="icon-[carbon--contrast] text-status-working"
          sessions={together(groups => groups.working)}
        />
        <Show when={severalHosts() && !searching() && chosen()}>{host => <HostSwitch host={host()} />}</Show>
        <For each={listed()} keyed={view => view.host.id}>
          {view => <HostGroup host={view().host} workspaces={view().groups().workspaces} searching={searching()} />}
        </For>
        <Show when={searching() && empty()}>
          <p class="p-6 text-center text-muted">No matching sessions</p>
        </Show>
      </div>
      <div class="shrink-0 border-t border-line">
        <UsageSummary host={props.host} />
        <div class="flex items-center gap-1 px-2 py-1">
          <button
            type="button"
            class="flex h-8 min-w-0 flex-1 items-center gap-2 rounded-md px-2 text-left hover:bg-control touch:h-11"
            onClick={() => setDialog({ kind: "settings" })}
          >
            <span class="icon-[carbon--settings] size-4 shrink-0 text-muted" aria-hidden="true" />
            <span class="shrink-0">Settings</span>
            <span class="min-w-0 flex-1 truncate text-right text-xs text-muted">
              {severalHosts() ? "" : props.host.name()}
            </span>
          </button>
          <IconButton
            icon="icon-[carbon--folder-add]"
            label="Add workspace"
            onClick={() => setDialog({ kind: "workspace", host: props.host })}
          />
        </div>
      </div>
    </nav>
  );
}

/** Sessions of all hosts and workspaces that need the user or are at work. */
function Section(props: { title: string; icon: string; sessions: HostSession[] }) {
  const sessions = createMemo(() => props.sessions.toSorted((a, b) => inOrder(a.session, b.session)));
  return (
    <Show when={sessions().length > 0}>
      <section class="mt-2 first:mt-0" aria-label={props.title}>
        <h2 class="flex h-7 items-center gap-2 px-2 text-[13px]/5 font-medium text-muted touch:text-sm">
          <span class={["size-4 shrink-0", props.icon]} aria-hidden="true" />
          {props.title}
          <span class="text-xs font-normal">{sessions().length}</span>
        </h2>
        <SessionList sessions={sessions()} first={10} mixed keep />
      </section>
    </Show>
  );
}
