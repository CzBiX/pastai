import { createEffect, createSignal, Show, untrack } from "solid-js";
import type { Subagent } from "../../protocol.gen";
import type { Session } from "../../state/host";
import { isReadOnly } from "../../state/session-data";
import { IconButton } from "../../ui/button";
import { closeOnBack } from "../../ui/close-on-back";
import { Spinner } from "../../ui/spinner";
import { Activity, isActive } from "../activity";
import { Transcript } from "../transcript";
import { agentFacts } from "./agent-row";
import { WorkStatus, WorkTime } from "./status";
import { StopButton } from "./stop-button";
import { isRunning } from "./work";

/** The conversation of a subagent, which goes on while it is watched. */
export function AgentView(props: { session: Session; agent: Subagent; onBack: () => void }) {
  // To the list first; another Back closes the sheet.
  closeOnBack(
    () => true,
    () => props.onBack(),
  );
  const [conversation, setConversation] = createSignal<Session>();
  createEffect(
    () => `${props.session.id}/${props.agent.id}`,
    id => {
      const { host } = untrack(() => props.session);
      setConversation(host.session(id));
      return () => host.release(id);
    },
  );
  return (
    <div class="-mx-4 -mb-4 flex h-[75dvh] flex-col">
      <header class="flex shrink-0 items-start gap-2 border-b border-line px-4 pb-2">
        <IconButton
          icon="icon-[carbon--arrow-left]"
          label="All subagents"
          class="-ml-1.5"
          ref={button => requestAnimationFrame(() => button.focus())}
          onClick={() => props.onBack()}
        />
        <div class="flex min-w-0 flex-1 flex-col self-center">
          <p class="flex min-w-0 items-start gap-2">
            <WorkStatus status={props.agent.status} />
            <span class="line-clamp-2 min-w-0 [overflow-wrap:anywhere]">{props.agent.task || props.agent.id}</span>
          </p>
          <p class="flex gap-2 text-xs text-muted tabular-nums">
            <span class="min-w-0 truncate">{agentFacts(props.agent)}</span>
            <WorkTime of={props.agent} />
          </p>
        </div>
        <Show when={isRunning(props.agent) && !isReadOnly(props.session.data.state)}>
          <StopButton
            label={`Stop ${props.agent.id}`}
            onStop={() => props.session.call("agent.stop", { agentId: props.agent.id })}
          />
        </Show>
      </header>
      <Show
        when={conversation()?.data.cursor && conversation()}
        fallback={
          <div class="flex flex-1 items-center justify-center p-6 text-center text-muted">
            <Show when={conversation()?.error()} fallback={<Spinner />}>
              {error => <p role="alert">{error().message}</p>}
            </Show>
          </div>
        }
      >
        {shown => (
          <>
            <Transcript session={shown()} />
            <Show when={isActive(shown())}>
              <div class="mx-auto mb-1 w-full max-w-chat shrink-0 px-3">
                <Activity session={shown()} class="h-10 border-t border-line" />
              </div>
            </Show>
          </>
        )}
      </Show>
    </div>
  );
}
