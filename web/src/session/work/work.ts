import type { Job, Service, Subagent } from "../../protocol.gen";

export type Status = (Subagent | Job | Service)["status"];

const LIVE: ReadonlySet<Status> = new Set<Status>([
  "pending",
  "running",
  "starting",
  "ready",
  "restarting",
  "stopping",
]);

export const isRunning = ({ status }: { status: Status }): boolean => LIVE.has(status);

/** How many run, or else how many there are. */
export const shownCount = (list: readonly { status: Status }[]): number => list.filter(isRunning).length || list.length;

/** What a button that opens a list says about it. */
export function countLabel(list: readonly Pick<Subagent | Job, "status">[], noun: string): string {
  const count = shownCount(list);
  return `${count} ${noun}${count === 1 ? "" : "s"}${list.some(isRunning) ? " running" : ""}`;
}

/**
 * What the button to the background tasks says. Services are not counted, and those of other sessions not mentioned.
 * `servicesError` is why there may be more services than known.
 */
export function tasksLabel(
  jobs: readonly Pick<Job, "status">[],
  services: readonly Service[],
  servicesError?: string,
): string | undefined {
  if (jobs.length > 0) return countLabel(jobs, "background task");
  if (services.some(service => !service.other)) return "Services";
  return servicesError ? "Services unavailable" : undefined;
}

/**
 * The services that a call of the wait tool, running since `since`, waits for when it names no tasks: omp does not
 * report them, but takes those that this very session started, ready or not. One that ended meanwhile stays: omp may
 * go on waiting after it was stopped from outside.
 */
export const waitedServices = (services: readonly Service[], sessionId: string, since: number): Service[] =>
  services.filter(service => service.owner === sessionId && (isRunning(service) || (service.endedAt ?? 0) >= since));

/** The status to show of a service: one that exited with an error has failed. */
export const serviceStatus = ({ status, exitCode }: Pick<Service, "status" | "exitCode">): Service["status"] =>
  status === "exited" && exitCode ? "failed" : status;

/** What to know of a service at a glance. `starter` is what the other session that started it is called, if known. */
export function serviceFacts(service: Service, starter?: string): string {
  const { status, exitCode, restarts } = service;
  return [
    isRunning(service) && status !== "running" && status !== "ready" && status,
    // While it runs, the code is that of an earlier run.
    !isRunning(service) && exitCode && `exit code ${exitCode}`,
    restarts && `${restarts} restart${restarts === 1 ? "" : "s"}`,
    starter && `started by ${starter}`,
  ]
    .filter(Boolean)
    .join(" · ");
}

/** How many subagents are above one: omp names them "Parent.Child". */
export const depth = ({ id }: Pick<Subagent, "id">): number => id.split(".").length - 1;

/** A model without its provider. */
export const modelName = (model: string): string => model.slice(model.indexOf("/") + 1);
