import { createMemo, createSignal, For, Show } from "solid-js";
import type { QueueParams } from "../../protocol.gen";
import type { Session } from "../../state/host";
import { attempt } from "../../state/toast";
import { IconButton } from "../../ui/button";
import { editQueued, removeQueued } from "./actions";

interface Queued {
  text: string;
  queue: QueueParams["queue"];
}

/** Messages the agent has not taken yet. */
export function QueueList(props: { session: Session; onEdit: () => void }) {
  const [busy, setBusy] = createSignal(false);
  const entries = createMemo((): Queued[] => {
    const { steering, followUp, liveSteered } = props.session.data.state.queue;
    return [
      ...steering.slice(liveSteered ?? 0).map(text => ({ text, queue: "steering" as const })),
      ...followUp.map(text => ({ text, queue: "followUp" as const })),
    ];
  });
  const run = async (action: () => Promise<unknown>) => {
    setBusy(true);
    await action();
    setBusy(false);
  };
  const edit = async (session: Session, { text, queue }: Queued) => {
    if (await editQueued(session, text, queue)) props.onEdit();
  };
  return (
    <Show when={entries().length > 0}>
      <ul
        class="min-h-8 shrink-[100] overflow-y-auto rounded-lg border border-line touch:min-h-11"
        aria-label="Messages waiting to be sent"
      >
        <For each={entries()} keyed={false}>
          {entry => (
            <li class="flex items-center gap-1 border-line py-0.5 pr-1 pl-3 not-first:border-t">
              <span class="mr-1 shrink-0 text-xs text-muted">
                {entry().queue === "steering" ? "Steering" : "Queued"}
              </span>
              <span class="my-1 line-clamp-2 min-w-0 flex-1 break-words">{entry().text}</span>
              <Show when={entry().queue === "followUp"}>
                <IconButton
                  icon="icon-[carbon--arrow-up]"
                  label="Steer now"
                  disabled={busy()}
                  onClick={() => {
                    const { text, queue } = entry();
                    void run(() => attempt(props.session.call("queue.promote", { message: text, queue })));
                  }}
                />
              </Show>
              <IconButton
                icon="icon-[carbon--edit]"
                label="Edit"
                disabled={busy()}
                onClick={() => void run(() => edit(props.session, entry()))}
              />
              <IconButton
                icon="icon-[carbon--close]"
                label="Remove"
                disabled={busy()}
                onClick={() => void run(() => removeQueued(props.session, entry().text, entry().queue))}
              />
            </li>
          )}
        </For>
      </ul>
    </Show>
  );
}
