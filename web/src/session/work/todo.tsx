import { createMemo, createSignal, createUniqueId, For, Show } from "solid-js";
import type { TodoPhase, TodoTask } from "../../protocol.gen";

const STATUS: Record<TodoTask["status"], { label: string; icon: string }> = {
  pending: { label: "Not started", icon: "icon-[carbon--radio-button] text-muted" },
  in_progress: { label: "In progress", icon: "icon-[carbon--in-progress] text-accent-text" },
  completed: { label: "Completed", icon: "icon-[carbon--checkmark-outline] text-muted" },
  abandoned: { label: "Abandoned", icon: "icon-[carbon--close-outline] text-muted" },
};

const isClosed = (task: TodoTask) => task.status === "completed" || task.status === "abandoned";

/** The agent's plan of work: the current task, and all of them when opened. */
export function TodoStrip(props: { phases: TodoPhase[] }) {
  const id = createUniqueId();
  const [open, setOpen] = createSignal(false);
  const tasks = createMemo(() => props.phases.flatMap(phase => phase.tasks));
  const current = () =>
    tasks().find(task => task.status === "in_progress") ?? tasks().find(task => task.status === "pending");
  return (
    <Show when={tasks().length > 0}>
      {/* A phone's open keyboard leaves no room for it. */}
      <section
        class="flex min-h-8 shrink-[100] flex-col overflow-hidden rounded-lg border border-line touch:min-h-11 [@media(max-height:480px)]:hidden"
        aria-label="Tasks"
      >
        <button
          type="button"
          aria-expanded={open() ? "true" : "false"}
          aria-controls={id}
          class="flex h-8 w-full shrink-0 items-center gap-2 px-3 text-left can-hover:hover:bg-control touch:h-11"
          onClick={() => setOpen(value => !value)}
        >
          <span class={["size-4 shrink-0", STATUS[current()?.status ?? "completed"].icon]} aria-hidden="true" />
          <span class={["min-w-0 flex-1 truncate", { "text-muted": !current() }]}>
            {current()?.content ?? "All tasks finished"}
          </span>
          <span class="shrink-0 text-xs text-muted tabular-nums">
            {tasks().filter(isClosed).length}/{tasks().length}
          </span>
          <span
            class={["size-4 shrink-0 text-muted", open() ? "icon-[carbon--chevron-down]" : "icon-[carbon--chevron-up]"]}
            aria-hidden="true"
          />
        </button>
        <div id={id} hidden={!open()} class="max-h-[30dvh] min-h-0 overflow-y-auto border-t border-line px-3 py-2">
          <For each={props.phases} keyed={false}>
            {phase => (
              <>
                <Show when={props.phases.length > 1}>
                  <p class="pt-1 pb-0.5 text-xs text-muted">{phase().name}</p>
                </Show>
                <ul>
                  <For each={phase().tasks} keyed={false}>
                    {task => (
                      <li class="flex items-start gap-2 py-0.5">
                        <span
                          class={["mt-0.5 size-4 shrink-0", STATUS[task().status].icon]}
                          role="img"
                          aria-label={STATUS[task().status].label}
                        />
                        <span
                          class={[
                            "min-w-0 break-words",
                            { "text-muted": isClosed(task()), "line-through": task().status === "abandoned" },
                          ]}
                        >
                          {task().content}
                        </span>
                      </li>
                    )}
                  </For>
                </ul>
              </>
            )}
          </For>
        </div>
      </section>
    </Show>
  );
}
