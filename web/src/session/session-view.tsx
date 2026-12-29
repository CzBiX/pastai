import { createEffect, createSignal, For, Show } from "solid-js";
import { closeTab, tabOf } from "../state/app";
import type { Session } from "../state/host";
import { attempt } from "../state/toast";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { Composer } from "./composer";
import { RequestPanel } from "./request-panel";
import { Transcript } from "./transcript";
import { WorkStrip } from "./work/strip";
import { TodoStrip } from "./work/todo";

/** One session: its messages, the questions omp waits on, and the composer. */
export function SessionView(props: { session: Session }) {
  const [visible, setVisible] = createSignal(document.visibilityState === "visible");
  createEffect(
    () => props.session,
    () => {
      const update = () => setVisible(document.visibilityState === "visible");
      document.addEventListener("visibilitychange", update);
      return () => document.removeEventListener("visibilitychange", update);
    },
  );
  // Seen while on screen, so it is read.
  createEffect(
    () =>
      visible() &&
      props.session.host.connection.status() === "online" &&
      props.session.host.list.sessions[props.session.id]?.unread === true
        ? props.session
        : undefined,
    session => {
      if (session) session.host.request("sessions.update", { sessionId: session.id, read: true }).catch(() => {});
    },
  );
  const state = () => props.session.data.state;
  return (
    <div data-session class="flex min-h-0 min-w-0 flex-1 flex-col">
      <Show
        when={props.session.data.cursor}
        fallback={
          <div class="flex flex-1 items-center justify-center text-muted">
            <Show when={props.session.error()} fallback={<Spinner />}>
              {error => <Failure session={props.session} message={error().message} class="flex-col p-6 text-center" />}
            </Show>
          </div>
        }
      >
        <Show when={props.session.error()}>
          {error => <Failure session={props.session} message={error().message} class="border-b border-line p-2" />}
        </Show>
        <Transcript session={props.session} />
        <div
          data-dock
          class="mx-auto flex max-h-[65%] w-full max-w-chat shrink-0 flex-col gap-2 px-3 pb-[max(12px,env(safe-area-inset-bottom))]"
        >
          <Show when={!state().heldElsewhere && state().todo}>{phases => <TodoStrip phases={phases()} />}</Show>
          <WorkStrip session={props.session} />
          <Show when={state().status === "interrupted" && !state().heldElsewhere && !state().modelMissing}>
            <div class="flex items-center gap-2 rounded-lg bg-control p-2 pl-3">
              <span class="min-w-0 flex-1">The last turn was interrupted</span>
              <Button variant="primary" onClick={() => void attempt(props.session.call("resume"))}>
                Continue
              </Button>
            </div>
          </Show>
          <Show when={props.session.data.requests.length > 0}>
            <div class="flex min-h-0 shrink-[999] flex-col gap-2 overflow-y-auto">
              <For each={props.session.data.requests} keyed={request => request.id}>
                {request => <RequestPanel session={props.session} request={request()} />}
              </For>
            </div>
          </Show>
          <Composer session={props.session} />
        </div>
      </Show>
    </div>
  );
}

/** The session could not be opened, or opened again. */
function Failure(props: { session: Session; message: string; class: string }) {
  return (
    <div role="alert" class={["flex items-center justify-center gap-3", props.class]}>
      <p>{props.message}</p>
      <div class="flex gap-2">
        <Button onClick={() => void props.session.subscribe()}>Retry</Button>
        <Button onClick={() => closeTab(tabOf(props.session))}>Close</Button>
      </div>
    </div>
  );
}
