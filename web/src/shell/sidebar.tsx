import { createMemo, createSignal, For, mapArray, Show } from "solid-js";
import type { SessionSummary } from "../protocol.gen";
import { severalHosts } from "../state/app";
import type { Host } from "../state/host";
import { IconButton } from "../ui/button";
import { CountBadge } from "../ui/count-badge";
import { Spinner } from "../ui/spinner";
import { UsageSummary } from "./account-usage";
import { statusText } from "./current-host";
import { setDialog } from "./dialog-state";
import { HostFilter, listedHosts } from "./host-filter";
import { groupSessions, inOrder, listSessions, type SessionGroups } from "./session-groups";
import { type HostSession, SessionList } from "./session-row";
import { baseName } from "./text";
import { WorkspaceGroup } from "./workspace-group";

/** The sessions of all hosts, or of those the user filtered for; new ones start on `host`. `onCollapse` hides it. */
export function Sidebar(props: { host: Host; onCollapse?: () => void }) {
  const [query, setQuery] = createSignal("");
  const [archived, setArchived] = createSignal(false);
  const views = createMemo(
    mapArray(listedHosts, host => {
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
  /** Sessions of all listed hosts. */
  const together = (pick: (groups: SessionGroups) => SessionSummary[]): HostSession[] =>
    views().flatMap(({ host, groups }) => pick(groups()).map(session => ({ host, session })));
  const searching = () => query().trim() !== "";
  /**
   * Those with the latest activity first, as each host sorts its own. A row has no room for both
   * the host and the parent directory, so among several hosts only equal names get the latter.
   */
  const workspaces = createMemo(() => {
    const named = listedHosts().length > 1;
    return views()
      .flatMap(({ host, groups }) => {
        const own = groups().workspaces;
        return own.map(group => {
          const name = baseName(group.path);
          const located = !named || own.some(other => other !== group && baseName(other.path) === name);
          return { host, group, named, located };
        });
      })
      .toSorted((a, b) => b.group.latest - a.group.latest);
  });
  const loading = () =>
    listedHosts().some(host => {
      const status = host.connection.status();
      return !host.list.loaded && (!severalHosts() || status === "connecting" || status === "online");
    });
  /** Named below the list: what is missing from it, or cannot be changed now. */
  const unavailable = () =>
    severalHosts() && !searching() ? listedHosts().filter(host => host.connection.status() !== "online") : [];
  const empty = () => views().every(({ groups }) => Object.values(groups()).every(group => group.length === 0));
  return (
    <nav class="flex min-h-0 flex-1 flex-col" aria-label="Sessions">
      <div class="flex h-10 shrink-0 items-center gap-1 px-2 touch:h-11">
        <button
          type="button"
          class="flex h-8 min-w-0 flex-1 items-center gap-2 rounded-md px-2 font-medium hover:bg-hover touch:h-9"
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
        <label class="flex h-8 min-w-0 flex-1 items-center gap-2 rounded-md border border-line bg-bg px-2 focus-within:border-accent-text touch:h-9">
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
        <HostFilter />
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
        <Show when={workspaces().length > 0}>
          <section class="mt-3 border-t border-line pt-2 first:mt-0 first:border-t-0 first:pt-0" aria-label="History">
            <SectionTitle title="History" icon="icon-[carbon--recently-viewed]" />
            <For each={workspaces()} keyed={({ host, group }) => `${host.id}:${group.path}`}>
              {workspace => (
                <WorkspaceGroup
                  host={workspace().host}
                  group={workspace().group}
                  searching={searching()}
                  named={workspace().named}
                  located={workspace().located}
                />
              )}
            </For>
          </section>
        </Show>
        <Show when={empty()}>
          <Show
            when={!loading()}
            fallback={
              <div class="flex justify-center p-6 text-muted">
                <Spinner />
              </div>
            }
          >
            <Show when={searching() || listedHosts().some(host => host.list.loaded)}>
              <p class="p-6 text-center text-muted">{searching() ? "No matching sessions" : "No sessions yet"}</p>
            </Show>
          </Show>
        </Show>
        <Show when={unavailable().length > 0}>
          <ul class="mt-3 border-t border-line pt-2">
            <For each={unavailable()} keyed={host => host.id}>
              {host => (
                <li>
                  <button
                    type="button"
                    class="flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-[13px]/5 hover:bg-hover touch:h-9 touch:text-sm"
                    onClick={() => setDialog({ kind: "host", host: host() })}
                  >
                    <span class="icon-[carbon--bare-metal-server] size-4 shrink-0 text-muted" aria-hidden="true" />
                    <span class="min-w-0 truncate text-muted">{host().name()}</span>
                    <span class="ml-auto shrink-0 text-xs text-warning">{statusText(host())}</span>
                  </button>
                </li>
              )}
            </For>
          </ul>
        </Show>
      </div>
      <div class="shrink-0 border-t border-line">
        <UsageSummary host={props.host} />
        <div class="flex items-center gap-1 px-2 py-1">
          <button
            type="button"
            class="flex h-8 min-w-0 flex-1 items-center gap-2 rounded-md px-2 text-left hover:bg-hover touch:h-9"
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

/** Sessions of all listed hosts and workspaces that need the user or are at work. */
function Section(props: { title: string; icon: string; sessions: HostSession[] }) {
  const sessions = createMemo(() => props.sessions.toSorted((a, b) => inOrder(a.session, b.session)));
  return (
    <Show when={sessions().length > 0}>
      <section class="mt-2 first:mt-0" aria-label={props.title}>
        <SectionTitle title={props.title} icon={props.icon} count={sessions().length} />
        <SessionList sessions={sessions()} first={10} mixed keep />
      </section>
    </Show>
  );
}

function SectionTitle(props: { title: string; icon: string; count?: number }) {
  return (
    <h2 class="flex h-7 items-center gap-2 px-2 text-[13px]/5 font-medium text-muted touch:text-sm">
      <span class={["size-4 shrink-0", props.icon]} aria-hidden="true" />
      {props.title}
      <Show when={props.count}>{count => <CountBadge count={count()} />}</Show>
    </h2>
  );
}
