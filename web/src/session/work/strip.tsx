import { createMemo, For, Match, Show, Switch } from "solid-js";
import type { Session, WorkPanel } from "../../state/host";
import { Sheet } from "../../ui/sheet";
import { AgentRow } from "./agent-row";
import { AgentView } from "./agent-view";
import { BackgroundTasks } from "./job-list";
import { Activity, isActive } from "../activity";
import { countLabel, isRunning, shownCount, tasksLabel } from "./work";

/**
 * The row between the messages and the composer: on the left what the agent is doing, on the right buttons for
 * what works beside it: subagents, background tasks and services.
 */
export function WorkStrip(props: { session: Session }) {
  const agents = () => props.session.data.agents;
  const jobs = () => props.session.data.jobs;
  const tasks = () => tasksLabel(jobs(), props.session.data.services, props.session.data.servicesError);
  const active = () => isActive(props.session);
  const hasWork = () => agents().length > 0 || tasks() !== undefined;
  return (
    <>
      <Show when={active() || hasWork()}>
        {/* A phone's open keyboard leaves room for the activity only. */}
        <div
          data-activity={active() ? "" : undefined}
          class={[
            "@container flex min-h-7 shrink-0 items-center gap-3",
            active() ? "h-10 touch:h-11 [@media(max-height:480px)]:h-10" : "[@media(max-height:480px)]:hidden",
          ]}
        >
          <Show when={active()}>
            <Activity
              session={props.session}
              class="flex-1"
              rateClass={hasWork() ? "@max-[480px]:hidden [@media(max-height:480px)]:inline" : undefined}
            />
          </Show>
          <Show when={hasWork()}>
            <div
              class={[
                "ml-auto flex justify-end gap-2 [@media(max-height:480px)]:hidden",
                active() ? "shrink-0" : "flex-wrap",
              ]}
            >
              <Show when={agents().length > 0}>
                <Pill
                  icon="icon-[carbon--bot]"
                  label={countLabel(agents(), "subagent")}
                  count={shownCount(agents())}
                  compact={active()}
                  running={agents().some(isRunning)}
                  onClick={() => props.session.showPanel({ kind: "agents" })}
                />
              </Show>
              <Show when={tasks()}>
                {label => (
                  <Pill
                    icon="icon-[carbon--terminal]"
                    label={label()}
                    count={shownCount(jobs())}
                    compact={active()}
                    running={jobs().some(isRunning)}
                    onClick={() => props.session.showPanel({ kind: "jobs" })}
                  />
                )}
              </Show>
            </div>
          </Show>
        </div>
      </Show>
      <WorkSheet session={props.session} />
    </>
  );
}

function Pill(props: {
  icon: string;
  label: string;
  /** Stands for the label in a narrow row, unless it is 0. */
  count: number;
  /** Leaves room for the activity in a narrow row. */
  compact: boolean;
  running: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-haspopup="dialog"
      aria-label={props.label}
      title={props.label}
      class={[
        "inline-flex h-7 items-center gap-1.5 rounded-full border border-line bg-raised px-2.5 text-xs whitespace-nowrap hover:bg-control touch:h-11 touch:px-4",
        { "text-muted": !props.running },
      ]}
      onClick={() => props.onClick()}
    >
      <Show when={props.running}>
        <span
          class="icon-[carbon--circle-dash] size-3.5 shrink-0 animate-spin text-status-working"
          aria-hidden="true"
        />
      </Show>
      {/* Without the label, the icon tells the buttons apart. */}
      <span class={!props.running ? "flex" : props.compact ? "hidden @max-[640px]:flex" : "hidden"} aria-hidden="true">
        <span class={["size-3.5 shrink-0", props.icon]} />
      </span>
      <span class={{ "@max-[640px]:hidden": props.compact }}>{props.label}</span>
      <Show when={props.compact && props.count > 0}>
        <span class="hidden tabular-nums @max-[640px]:inline">{props.count}</span>
      </Show>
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
