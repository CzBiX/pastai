import type { Job, Subagent } from "../../protocol.gen";

export const isRunning = ({ status }: Pick<Subagent | Job, "status">): boolean =>
  status === "running" || status === "pending";

/** What a button that opens a list says about it: how many run, or else how many there are. */
export function countLabel(list: readonly Pick<Subagent | Job, "status">[], noun: string): string {
  const running = list.filter(isRunning).length;
  const count = running || list.length;
  return `${count} ${noun}${count === 1 ? "" : "s"}${running ? " running" : ""}`;
}

/** How many subagents are above one: omp names them "Parent.Child". */
export const depth = ({ id }: Pick<Subagent, "id">): number => id.split(".").length - 1;

/** A model without its provider. */
export const modelName = (model: string): string => model.slice(model.indexOf("/") + 1);
