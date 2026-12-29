import { createEffect, createSignal, For, Match, Show, Switch } from "solid-js";
import type { BtwHistoryResult, BtwTopic } from "../../protocol.gen";
import { timeAgo } from "../../shell/text";
import type { Session } from "../../state/host";
import { attempt } from "../../state/toast";
import { Sheet } from "../../ui/sheet";
import { Spinner } from "../../ui/spinner";

/** The side questions of a session, to show one again. */
export function BtwHistory(props: { session: Session; open: boolean; onOpenChange: (open: boolean) => void }) {
  return (
    <Sheet open={props.open} onOpenChange={props.onOpenChange} title="Side questions">
      <Topics session={props.session} onClose={() => props.onOpenChange(false)} />
    </Sheet>
  );
}

const preview = (topic: BtwTopic) =>
  topic.turns
    .at(-1)!
    .answer.replace(/<\/?inject\s*\/?>/g, "")
    .trim() || "No answer";

function Topics(props: { session: Session; onClose: () => void }) {
  const [topics, setTopics] = createSignal<BtwTopic[]>();
  const [failure, setFailure] = createSignal("");
  createEffect(
    () => props.session,
    session => {
      let current = true;
      session.call<BtwHistoryResult>("btw.history").then(
        result => current && setTopics(result.topics),
        (error: Error) => current && setFailure(error.message),
      );
      return () => {
        current = false;
      };
    },
  );
  const show = (topicId: string) => {
    props.onClose();
    void attempt(props.session.call("btw.open", { topicId }));
  };
  return (
    <Switch
      fallback={
        <p class="flex items-center gap-2 text-muted" role="status">
          <Spinner />
          Loading
        </p>
      }
    >
      <Match when={failure()}>
        <p class="break-words text-danger" role="alert">
          {failure()}
        </p>
      </Match>
      <Match when={topics()?.length === 0}>
        <p class="text-muted">None yet. Type /btw and a question to ask about this session without interrupting it.</p>
      </Match>
      <Match when={topics()}>
        {list => (
          <ul class="-mx-2 flex flex-col">
            <For each={list()} keyed={topic => topic.id}>
              {topic => (
                <li>
                  <button
                    type="button"
                    class="flex w-full flex-col gap-0.5 rounded-md px-2 py-2 text-left hover:bg-control touch:min-h-11"
                    onClick={() => show(topic().id)}
                  >
                    <span class="line-clamp-2 w-full font-medium [overflow-wrap:anywhere]">
                      {topic().turns[0]!.question}
                    </span>
                    <span class="flex w-full gap-2 text-xs text-muted">
                      <span class="min-w-0 flex-1 truncate">{preview(topic())}</span>
                      <Show when={topic().turns.length > 1}>
                        <span class="shrink-0">{topic().turns.length} questions</span>
                      </Show>
                      <span class="shrink-0">{timeAgo(topic().turns.at(-1)!.time)}</span>
                    </span>
                  </button>
                </li>
              )}
            </For>
          </ul>
        )}
      </Match>
    </Switch>
  );
}
