import { createEffect, createSignal, For, onSettled, Show, untrack } from "solid-js";
import type { Service, ServiceLogsResult } from "../../protocol.gen";
import { sessionTitle } from "../../state/app";
import type { Session } from "../../state/host";
import { Output } from "../transcript/parts";
import { plainText } from "../transcript/text";
import { LogFollower } from "./log-follower";
import { isRunning, serviceFacts, serviceStatus } from "./work";
import { WorkGroup, WorkRow } from "./work-list";

/** Named processes that omp runs for the session. */
export function ServiceList(props: { session: Session; services: Service[]; single: boolean }) {
  return (
    <WorkGroup heading="Services" error={props.session.data.servicesError}>
      <For each={props.services} keyed={service => service.id}>
        {service => <ServiceRow session={props.session} service={service()} initial={props.single} />}
      </For>
    </WorkGroup>
  );
}

/** What other sessions of the project left running, which may be in the way here. */
export function OtherServices(props: { session: Session; services: Service[] }) {
  const [open, setOpen] = createSignal(false);
  return (
    <div class="flex flex-col gap-2">
      <button
        type="button"
        aria-expanded={open() ? "true" : "false"}
        class="-mx-1 flex items-center gap-1 self-start rounded-md px-1 text-xs font-medium text-muted hover:bg-hover hover:text-fg touch:min-h-11"
        onClick={() => setOpen(!open())}
      >
        <span
          class={[
            "icon-[carbon--chevron-right] size-4 shrink-0 transition-transform duration-100",
            { "rotate-90": open() },
          ]}
          aria-hidden="true"
        />
        Services of other sessions ({props.services.length})
      </button>
      <Show when={open()}>
        <WorkGroup>
          <For each={props.services} keyed={service => service.id}>
            {service => <ServiceRow session={props.session} service={service()} initial={false} />}
          </For>
        </WorkGroup>
      </Show>
    </div>
  );
}

function ServiceRow(props: { session: Session; service: Service; initial: boolean }) {
  const ownerTitle = () => {
    const { owner } = props.service;
    const session = owner && owner !== props.session.id && props.session.host.list.sessions[owner];
    return session ? sessionTitle(session) : undefined;
  };
  return (
    <WorkRow
      of={props.service}
      status={serviceStatus(props.service)}
      name={props.service.name}
      facts={serviceFacts(props.service, ownerTitle())}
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
