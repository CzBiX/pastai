import { createMemo, createSignal, For, Match, Show, Switch } from "solid-js";
import type { BtwTopic, BtwTurn } from "../../protocol.gen";
import type { Session } from "../../state/host";
import { attempt } from "../../state/toast";
import { Button, IconButton } from "../../ui/button";
import { FIELD } from "../../ui/field";
import { Spinner } from "../../ui/spinner";
import { Markdown } from "../transcript/markdown";
import { CopyButton } from "../transcript/parts";
import { splitInject } from "./inject";

const isRunning = (topic: BtwTopic) => topic.turns.at(-1)?.status === "running";

/** Stops the answer of the side question on screen, or puts the question away; false without one. */
export function dismissBtw(session: Session): boolean {
  const topic = session.data.btw;
  if (!topic) return false;
  void attempt(session.call(isRunning(topic) ? "btw.cancel" : "btw.close", { topicId: topic.id }));
  return true;
}

/** A side question (/btw) with its answer and follow-ups, beside the conversation. */
export function BtwCard(props: { session: Session; topic: BtwTopic; onHistory: () => void }) {
  const running = () => isRunning(props.topic);
  const answer = () => props.topic.turns.findLast(turn => turn.answer.trim())?.answer;
  // Starts over with another topic.
  const [draft, setDraft] = createSignal<string>(() => (props.topic.id, ""));
  const [asking, setAsking] = createSignal(false);
  const ask = async () => {
    const question = draft().trim();
    if (!question || running() || asking()) return;
    setAsking(true);
    const done = await attempt(
      props.session.call("btw.ask", { topicId: props.topic.id, question }).then(() => true as const),
    );
    if (done) setDraft("");
    setAsking(false);
  };
  return (
    <section
      aria-label="Side question"
      class="flex max-h-[45dvh] min-h-32 shrink-[200] flex-col overflow-hidden rounded-lg border border-line bg-raised"
    >
      <header class="flex shrink-0 items-center gap-1 py-1 pr-1 pl-3">
        <span class="font-medium text-accent-text">/btw</span>
        <span class="min-w-0 flex-1 truncate text-xs text-muted">Side question, not part of the conversation</span>
        <Show when={!running() && answer()}>{text => <CopyButton label="Copy answer" text={text} />}</Show>
        <IconButton icon="icon-[carbon--recently-viewed]" label="Side question history" onClick={props.onHistory} />
        <IconButton
          icon={running() ? "icon-[carbon--stop-filled-alt]" : "icon-[carbon--close]"}
          label={running() ? "Stop answering" : "Close"}
          onClick={() => dismissBtw(props.session)}
        />
      </header>
      {/* Reversed, it stays at the end while the answer grows. */}
      <div
        class="flex min-h-0 flex-col-reverse overflow-y-auto overscroll-contain px-3"
        tabindex="0"
        role="region"
        aria-label="Answer"
      >
        <div class="flex flex-col gap-3 pb-2">
          <For each={props.topic.turns} keyed={false}>
            {(turn, index) => (
              <Turn
                session={props.session}
                topicId={props.topic.id}
                turn={turn()}
                last={index === props.topic.turns.length - 1}
              />
            )}
          </For>
        </div>
      </div>
      <form
        class="flex shrink-0 items-center gap-2 border-t border-line p-2"
        onSubmit={event => {
          event.preventDefault();
          void ask();
        }}
      >
        <input
          type="text"
          aria-label="Follow-up question"
          placeholder="Ask a follow-up"
          autocomplete="off"
          enterkeyhint="send"
          class={[FIELD, "text-base"]}
          value={draft()}
          onInput={event => setDraft(event.currentTarget.value)}
          onKeyDown={event => {
            if (event.key !== "Escape" || event.isComposing) return;
            event.preventDefault();
            dismissBtw(props.session);
          }}
        />
        <Button type="submit" disabled={running() || asking() || !draft().trim()}>
          Ask
        </Button>
      </form>
    </section>
  );
}

function Turn(props: { session: Session; topicId: string; turn: BtwTurn; last: boolean }) {
  const running = () => props.turn.status === "running";
  const parts = createMemo(() => {
    const split = splitInject(props.turn.answer);
    return split && (split.closed || running()) ? split : undefined;
  });
  return (
    <div class="flex flex-col gap-1">
      <p class="font-medium [overflow-wrap:anywhere] whitespace-pre-wrap">{props.turn.question}</p>
      <Show when={parts()} fallback={<Prose text={props.turn.answer} />}>
        {split => (
          <>
            <Prose text={split().before} />
            <Draft session={props.session} topicId={props.topicId} turn={props.turn} last={props.last}>
              {split().inject || (split().closed ? props.turn.question : "")}
            </Draft>
            <Prose text={split().after} />
          </>
        )}
      </Show>
      <Switch>
        <Match when={running() && !props.turn.answer.trim()}>
          <p class="flex items-center gap-2 text-muted" role="status">
            <Spinner />
            Waiting for the answer
          </p>
        </Match>
        <Match when={props.turn.status === "error"}>
          <p class="[overflow-wrap:anywhere] whitespace-pre-wrap text-danger" role="alert">
            {props.turn.error || "The question failed"}
          </p>
        </Match>
        <Match when={props.turn.status === "cancelled"}>
          <p class="text-muted">Stopped</p>
        </Match>
        <Match when={props.turn.status === "interrupted"}>
          <p class="text-muted">Interrupted</p>
        </Match>
        <Match when={props.turn.status === "complete" && !props.turn.answer.trim()}>
          <p class="text-muted">No text returned</p>
        </Match>
      </Switch>
    </div>
  );
}

function Prose(props: { text: string }) {
  return (
    <Show when={props.text.trim()}>
      <Markdown text={props.text} />
    </Show>
  );
}

/** The message an answer drafted for the conversation; only the user sends it. */
function Draft(props: { session: Session; topicId: string; turn: BtwTurn; last: boolean; children: string }) {
  const [sending, setSending] = createSignal(false);
  const send = async () => {
    setSending(true);
    await attempt(props.session.call("btw.send", { topicId: props.topicId }));
    setSending(false);
  };
  return (
    <div class="my-1 flex flex-col items-start gap-2 rounded-lg bg-control px-3 py-2">
      <p class="w-full [overflow-wrap:anywhere] whitespace-pre-wrap">{props.children}</p>
      <Switch>
        <Match when={props.turn.sent}>
          <p class="flex items-center gap-1.5 text-xs text-muted" role="status">
            <span class="icon-[carbon--checkmark] size-3.5" aria-hidden="true" />
            Sent to the conversation
          </p>
        </Match>
        <Match when={props.turn.inject && props.last}>
          <Button variant="primary" disabled={sending()} onClick={() => void send()}>
            Send as steer
          </Button>
        </Match>
      </Switch>
    </div>
  );
}
