import { For, Show } from "solid-js";
import type { Job } from "../../protocol.gen";
import type { Session } from "../../state/host";
import { Output } from "../transcript/parts";
import { plainText } from "../transcript/text";
import { OtherServices, ServiceList } from "./service-list";
import { WorkGroup, WorkRow } from "./work-list";

/**
 * What goes on in the background: tool calls and services of the session, and what other sessions left running in
 * the project. A single one of the session is open.
 */
export function BackgroundTasks(props: { session: Session }) {
  const jobs = () => props.session.data.jobs;
  const services = () => props.session.data.services.filter(service => !service.other);
  const others = () => props.session.data.services.filter(service => service.other);
  const hasServices = () => services().length > 0 || !!props.session.data.servicesError;
  const single = () => jobs().length + services().length === 1;
  return (
    <div class="flex flex-col gap-4">
      <Show when={jobs().length === 0 && !hasServices()}>
        <p class="text-muted">No background tasks</p>
      </Show>
      <Show when={jobs().length > 0}>
        <WorkGroup heading={hasServices() ? "Tasks" : undefined}>
          <For each={jobs()} keyed={job => job.id}>
            {job => <JobRow session={props.session} job={job()} initial={single()} />}
          </For>
        </WorkGroup>
      </Show>
      <Show when={hasServices()}>
        <ServiceList session={props.session} services={services()} single={single()} />
      </Show>
      <Show when={others().length > 0}>
        <OtherServices session={props.session} services={others()} />
      </Show>
    </div>
  );
}

function JobRow(props: { session: Session; job: Job; initial: boolean }) {
  const output = () => plainText(props.job.output ?? "").trimEnd();
  const facts = () =>
    [
      props.job.kind,
      props.job.owner && `by ${props.job.owner}`,
      props.job.exitCode && `exit code ${props.job.exitCode}`,
    ]
      .filter(Boolean)
      .join(" · ");
  return (
    <WorkRow
      of={props.job}
      status={props.job.status}
      name={props.job.title || props.job.command || props.job.id}
      facts={facts()}
      initial={props.initial}
      onStop={() => props.session.call("job.stop", { jobId: props.job.id })}
    >
      <Show when={props.job.command}>{command => <Output label="Command" text={command()} />}</Show>
      <Show when={output()} fallback={<p class="px-3 py-2 text-xs text-muted">No output</p>}>
        {text => <Output tail text={text()} />}
      </Show>
    </WorkRow>
  );
}
