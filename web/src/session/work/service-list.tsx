import { createEffect, createMemo, createSignal, For, onSettled, Show, untrack } from "solid-js";
import type { Service, ServiceLogsResult } from "../../protocol.gen";
import { sessionTitle } from "../../state/app";
import type { Session } from "../../state/host";
import { Output } from "../transcript/parts";
import { plainText } from "../transcript/text";
import { isRunning, serviceFacts, serviceStatus } from "./work";
import { WorkGroup, WorkRow } from "./work-list";

const LOGS_INTERVAL = 2000;

/** Named processes that omp runs for the project of the session. */
export function ServiceList(props: { session: Session; single: boolean }) {
  return (
    <WorkGroup heading="Services in this project" note="Shared by all sessions of this project.">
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
  const live = createMemo(() => isRunning(props.service));
  let loading = false;
  let again = false;
  let closed = false;
  onSettled(() => () => {
    closed = true;
  });
  const load = async () => {
    loading = true;
    try {
      const { session, id } = untrack(() => ({ session: props.session, id: props.service.id }));
      const logs = await session.call<ServiceLogsResult>("service.logs", { serviceId: id });
      if (closed) return;
      setText(logs.text);
      setError(undefined);
    } catch (reason) {
      if (closed) return;
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      loading = false;
    }
    if (again) {
      again = false;
      void load();
    }
  };
  createEffect(
    () => [live(), props.session.host.connection.status() === "online"] as const,
    ([running, online]) => {
      if (!online) return;
      const check = () => {
        if (!document.hidden && !loading) void load();
      };
      // What is on its way may miss the last lines of a service that just ended.
      if (loading) again = true;
      else check();
      const timer = running ? setInterval(check, LOGS_INTERVAL) : undefined;
      document.addEventListener("visibilitychange", check);
      return () => {
        clearInterval(timer);
        document.removeEventListener("visibilitychange", check);
      };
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
