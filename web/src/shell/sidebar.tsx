import { createMemo, createSignal, For, Show } from "solid-js";
import type { SessionSummary } from "../protocol.gen";
import type { Host } from "../state/host";
import { IconButton } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { UsageSummary } from "./account-usage";
import { setDialog } from "./dialog-state";
import { groupSessions, listSessions, sortSessions } from "./session-groups";
import { SessionList } from "./session-row";
import { WorkspaceGroup } from "./workspace-group";

/** The sessions of a daemon. `onCollapse` hides it, on a PC. */
export function Sidebar(props: { host: Host; onCollapse?: () => void }) {
  const [query, setQuery] = createSignal("");
  const [archived, setArchived] = createSignal(false);
  const sessions = createMemo(() => listSessions(props.host));
  // Apart, and compared: titles of terminals change often, and must not group the sessions again.
  const terminalDirectories = createMemo(
    () => [...new Set(Object.values(props.host.terminals.list.terminals).map(terminal => terminal.cwd))],
    { equals: (a, b) => a.length === b.length && a.every((path, index) => path === b[index]) },
  );
  const groups = createMemo(() =>
    groupSessions(
      props.host.list.workspaces,
      sessions(),
      { query: query(), archived: archived() },
      terminalDirectories(),
    ),
  );
  const searching = () => query().trim() !== "";
  const empty = () => Object.values(groups()).every(group => group.length === 0);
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
        <Show
          when={props.host.list.loaded}
          fallback={
            <div class="flex justify-center p-6 text-muted">
              <Spinner />
            </div>
          }
        >
          <Section
            title="Needs input"
            icon="icon-[carbon--warning] text-status-input"
            host={props.host}
            sessions={groups().needsInput}
          />
          <Section
            title="Ready to review"
            icon="icon-[carbon--checkmark-outline] text-status-ready"
            host={props.host}
            sessions={groups().ready}
          />
          <Section
            title="Working"
            icon="icon-[carbon--contrast] text-status-working"
            host={props.host}
            sessions={groups().working}
          />
          <For each={groups().workspaces} keyed={group => group.path}>
            {group => <WorkspaceGroup host={props.host} group={group()} searching={searching()} />}
          </For>
          <Show when={empty()}>
            <p class="p-6 text-center text-muted">{searching() ? "No matching sessions" : "No sessions yet"}</p>
          </Show>
        </Show>
      </div>
      <div class="shrink-0 border-t border-line">
        <UsageSummary host={props.host} />
        <div class="flex items-center gap-1 px-2 py-1">
          <button
            type="button"
            class="flex h-8 min-w-0 flex-1 items-center gap-2 rounded-md px-2 text-left hover:bg-control touch:h-11"
            onClick={() => setDialog({ kind: "settings", host: props.host })}
          >
            <span class="icon-[carbon--settings] size-4 shrink-0 text-muted" aria-hidden="true" />
            <span class="shrink-0">Settings</span>
            <span class="min-w-0 flex-1 truncate text-right text-xs text-muted">{props.host.record.name}</span>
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

/** Sessions of all workspaces that need the user or are at work. */
function Section(props: { title: string; icon: string; host: Host; sessions: SessionSummary[] }) {
  const sessions = createMemo(() => sortSessions(props.sessions));
  return (
    <Show when={sessions().length > 0}>
      <section class="mt-2 first:mt-0" aria-label={props.title}>
        <h2 class="flex h-7 items-center gap-2 px-2 text-[13px]/5 font-medium text-muted touch:text-sm">
          <span class={["size-4 shrink-0", props.icon]} aria-hidden="true" />
          {props.title}
          <span class="text-xs font-normal">{sessions().length}</span>
        </h2>
        <SessionList host={props.host} sessions={sessions()} first={10} mixed />
      </section>
    </Show>
  );
}
