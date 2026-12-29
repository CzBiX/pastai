import { createMemo, For, Match, Show, Switch } from "solid-js";
import type { Session, WorkPanel } from "../../state/host";
import { Sheet } from "../../ui/sheet";
import { AgentRow } from "./agent-row";
import { AgentView } from "./agent-view";
import { BackgroundTasks } from "./job-list";
import { countLabel, isRunning, tasksLabel } from "./work";

/** Buttons above the composer for what works beside the agent: subagents, background tasks and services. */
export function WorkStrip(props: { session: Session }) {
  const agents = () => props.session.data.agents;
  const jobs = () => props.session.data.jobs;
  const tasks = () => tasksLabel(jobs(), props.session.data.services, props.session.data.servicesError);
  return (
    <>
      <Show when={agents().length > 0 || tasks()}>
        {/* A phone's open keyboard leaves no room for it. */}
        <div class="flex shrink-0 flex-wrap gap-2 [@media(max-height:480px)]:hidden">
          <Show when={agents().length > 0}>
            <Pill
              icon="icon-[carbon--bot]"
              label={countLabel(agents(), "subagent")}
              running={agents().some(isRunning)}
              onClick={() => props.session.showPanel({ kind: "agents" })}
            />
          </Show>
          <Show when={tasks()}>
            {label => (
              <Pill
                icon="icon-[carbon--terminal]"
                label={label()}
                running={jobs().some(isRunning)}
                onClick={() => props.session.showPanel({ kind: "jobs" })}
              />
            )}
          </Show>
        </div>
      </Show>
      <WorkSheet session={props.session} />
    </>
  );
}

function Pill(props: { icon: string; label: string; running: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      aria-haspopup="dialog"
      class={[
        "inline-flex h-7 items-center gap-1.5 rounded-full border border-line bg-raised px-2.5 text-xs hover:bg-control touch:h-11 touch:px-4",
        { "text-muted": !props.running },
      ]}
      onClick={() => props.onClick()}
    >
      <span
        class={[
          "size-3.5 shrink-0",
          props.running ? "icon-[carbon--circle-dash] animate-spin text-status-working" : props.icon,
        ]}
        aria-hidden="true"
      />
      {props.label}
    </button>
  );
}

function WorkSheet(props: { session: Session }) {
  // The content stays while the sheet goes.
  const panel = createMemo<WorkPanel | undefined>(before => props.session.panel() ?? before);
  const agent = () => {
    const shown = panel();
    return shown?.kind === "agents" ? props.session.data.agents.find(({ id }) => id === shown.agentId) : undefined;
  };
  const title = () => (panel()?.kind === "jobs" ? "Background tasks" : (agent()?.id ?? "Subagents"));
  return (
    <Sheet
      open={props.session.panel() !== undefined}
      onOpenChange={open => {
        if (!open) props.session.showPanel(undefined);
      }}
      title={title()}
      class={agent() ? "w-[860px]" : "w-[640px]"}
    >
      <Switch>
        <Match when={panel()?.kind === "jobs"}>
          <BackgroundTasks session={props.session} />
        </Match>
        <Match when={agent()}>
          {shown => (
            <AgentView
              session={props.session}
              agent={shown()}
              onBack={() => props.session.showPanel({ kind: "agents" })}
            />
          )}
        </Match>
        <Match when={panel()}>
          <ul class="-mx-2 flex flex-col">
            <For each={props.session.data.agents} keyed={item => item.id}>
              {item => (
                <li>
                  <AgentRow
                    agent={item()}
                    nested
                    onOpen={() => props.session.showPanel({ kind: "agents", agentId: item().id })}
                  />
                </li>
              )}
            </For>
          </ul>
        </Match>
      </Switch>
    </Sheet>
  );
}
