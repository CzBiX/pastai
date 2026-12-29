import { createEffect, createSignal, For, onSettled, Show, untrack } from "solid-js";
import type { Service, ServiceLogsResult } from "../../protocol.gen";
import { sessionTitle } from "../../state/app";
import type { Session } from "../../state/host";
import { Output } from "../transcript/parts";
import { plainText } from "../transcript/text";
import { LogFollower } from "./log-follower";
import { isRunning, serviceFacts, serviceStatus } from "./work";
import { WorkGroup, WorkRow } from "./work-list";

/** Named processes that omp runs for the project of the session. */
export function ServiceList(props: { session: Session; single: boolean }) {
  return (
    <WorkGroup
      heading="Services in this project"
      note="Shared by all sessions of this project."
      error={props.session.data.servicesError}
    >
      <For each={props.session.data.services} keyed={service => service.id}>
        {service => <ServiceRow session={props.session} service={service()} initial={props.single} />}
      </For>
    </WorkGroup>
  );
}

function ServiceRow(props: { session: Session; service: Service; initial: boolean }) {
  const ownerTitle = () => {
    const owner = props.service.owner && props.session.host.list.sessions[props.service.owner];
    return owner ? sessionTitle(owner) : undefined;
  };
  return (
    <WorkRow
      of={props.service}
      status={serviceStatus(props.service)}
      name={props.service.name}
      facts={serviceFacts(props.service, props.session.id, ownerTitle())}
      initial={props.initial}
      onStop={() => props.session.call("service.stop", { serviceId: props.service.id })}
    >
      <Show when={props.service.command}>{command => <Output label="Command" text={command()} />}</Show>
      <Logs session={props.session} service={props.service} />
    </WorkRow>
  );
}

/** The end of what a service printed, followed while it runs. */
function Logs(props: { session: Session; service: Service }) {
  const [text, setText] = createSignal<string>();
  const [error, setError] = createSignal<string>();
  const output = () => plainText(text() ?? "").trimEnd();
  const follower = new LogFollower(
    cursor => {
      const { session, id } = untrack(() => ({ session: props.session, id: props.service.id }));
      return session.call<ServiceLogsResult>("service.logs", { serviceId: id, cursor });
    },
    shown => {
      setText(shown);
      setError(undefined);
    },
    reason => setError(reason instanceof Error ? reason.message : String(reason)),
  );
  onSettled(() => () => follower.close());
  createEffect(
    () => ({
      run: props.service.startedAt,
      running: isRunning(props.service),
      online: props.session.host.connection.status() === "online",
    }),
    ({ run, running, online }) => {
      const update = () => follower.update({ run, running, active: online && !document.hidden });
      update();
      document.addEventListener("visibilitychange", update);
      return () => document.removeEventListener("visibilitychange", update);
    },
  );
  return (
    <>
      <Show when={error()}>
        <p role="status" class="px-3 py-2 text-xs [overflow-wrap:anywhere] text-danger">
          {error()}
        </p>
      </Show>
      <Show
        when={output()}
        fallback={
          <Show when={text() !== undefined || !error()}>
            <p class="px-3 py-2 text-xs text-muted">{text() === undefined ? "Loading…" : "No output"}</p>
          </Show>
        }
      >
        {shown => <Output tail text={shown()} />}
      </Show>
    </>
  );
}
