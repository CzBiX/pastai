import type { Block, Service, WaitedJob } from "../../protocol.gen";
import { parsePartial } from "./text";

interface ToolLook {
  icon: string;
  label: string;
  /** What the call is about, from its arguments. */
  main: (args: Record<string, unknown>) => string;
}

const text = (value: unknown): string => (typeof value === "string" ? value : "");
const argument = (name: string) => (args: Record<string, unknown>) => text(args[name]);

/** Files named by the section headers of an edit. */
const editedFiles = (args: Record<string, unknown>): string[] =>
  args.path ? [text(args.path)] : [...text(args.input).matchAll(/^\[(.+?)(?:#[^\]]*)?\]$/gm)].map(match => match[1]!);

const taskNames = (args: Record<string, unknown>) =>
  Array.isArray(args.tasks)
    ? args.tasks
        .map(task => text(task?.name) || text(task?.description))
        .filter(Boolean)
        .join("、")
    : text(args.description);

const TOOLS: Record<string, ToolLook> = {
  bash: { icon: "icon-[carbon--terminal]", label: "Bash", main: argument("command") },
  read: { icon: "icon-[carbon--document]", label: "Read", main: argument("path") },
  edit: { icon: "icon-[carbon--edit]", label: "Edit", main: args => editedFiles(args).join("、") },
  write: { icon: "icon-[carbon--document-add]", label: "Write", main: argument("path") },
  grep: {
    icon: "icon-[carbon--search]",
    label: "Grep",
    main: args => [text(args.pattern), text(args.path)].filter(Boolean).join("  "),
  },
  glob: { icon: "icon-[carbon--folder]", label: "Glob", main: argument("path") },
  eval: { icon: "icon-[carbon--code]", label: "Eval", main: args => text(args.title) || text(args.code).trim() },
  web_search: { icon: "icon-[carbon--earth]", label: "Web search", main: argument("query") },
  task: { icon: "icon-[carbon--bot]", label: "Task", main: taskNames },
  todo: { icon: "icon-[carbon--list-checked]", label: "Todo", main: args => text(args.task) || text(args.op) },
  ask: { icon: "icon-[carbon--help]", label: "Ask", main: () => "" },
  wait: { icon: "icon-[carbon--hourglass]", label: "Wait", main: () => "" },
  learn: { icon: "icon-[carbon--idea]", label: "Learn", main: argument("memory") },
};

export function toolLook(name: string): ToolLook {
  return (
    TOOLS[name] ?? {
      icon: "icon-[carbon--tool-kit]",
      label: name || "Tool",
      main: args => text(Object.entries(args).find(([key, value]) => key !== "i" && typeof value === "string")?.[1]),
    }
  );
}

/** Enough of streamed arguments to say what a call is about. */
const HEAD = 2048;

/** The start of the arguments of a call that is still being written. */
export const callHead = (block: Block): string => (block.args ? "" : (block.text ?? "").slice(0, HEAD));

/** The arguments of a call; of one still being written, those at the start. */
export const callArgs = (block: Block): Record<string, unknown> => block.args ?? parsePartial(callHead(block));

export const callIntent = (block: Block, args: Record<string, unknown>): string => block.intent || text(args.i);

/** Text of a call with the paths in the working directory made relative to it. */
export const shortPaths = (value: string, cwd: string): string => value.replaceAll(`${cwd}/`, "").trim();

/**
 * What a wait is for, on one line: what still runs, or what ended it when it is `over`. `more` counts the others.
 * `command`: the agent did not say what the task is for. `services` are named when there are no tasks.
 */
export function waitedLabel(
  jobs: readonly WaitedJob[],
  over: boolean,
  services: readonly Pick<Service, "name">[] = [],
): { text: string; command: boolean; more: number } | undefined {
  const job = jobs.find(({ status }) => (status === "running") !== over) ?? jobs[0];
  if (!job) {
    const service = services[0];
    return service && { text: `service ${service.name}`, command: false, more: services.length - 1 };
  }
  const command = !job.title && job.kind !== "task";
  const text = job.title || job.command || job.id;
  return { text: text.replace(/\s+/g, " ").trim(), command, more: jobs.length - 1 };
}

/** Parts of a file are chosen by a suffix, like ":10-20". */
const PARTS = /(?::(?:raw|[-+,\d]+))+$/;

export interface ToolFile {
  /** As the call names it. */
  path: string;
  /** The first line it is about. */
  line?: number;
}

/** The files on disk that a call reads or changes. */
export function toolFiles(name: string, args: Record<string, unknown>): ToolFile[] {
  if (!["read", "edit", "write"].includes(name)) return [];
  const paths = name === "read" ? [text(args.path)] : editedFiles(args);
  return [...new Set(paths)].flatMap(named => {
    // Others are addresses of omp or the web, like "local://plan.md".
    if (!named || /^[a-z][\w+.-]*:\/\//i.test(named)) return [];
    const parts = PARTS.exec(named)?.[0] ?? "";
    // ":-60" counts from the end.
    const line = Number(/:(\d+)/.exec(parts)?.[1] ?? 0);
    const path = named.slice(0, named.length - parts.length);
    return line > 0 ? [{ path, line }] : [{ path }];
  });
}

/** Names a group of tool calls and thoughts: by the call if there is only one, else by what the calls did. */
export function groupTitle(blocks: readonly Block[], cwd: string): string {
  const [call, ...others] = blocks.filter(({ type }) => type === "tool");
  if (!call || others.length > 0) return summarize(blocks);
  const args = callArgs(call);
  const { label, main } = toolLook(call.toolName ?? "");
  return callIntent(call, args) || `${label} ${shortPaths(main(args), cwd)}`.trim();
}

/** What tool calls did, like "Edited 2 files and ran 3 commands". */
export function summarize(blocks: readonly Block[]): string {
  const edited = new Set<string>();
  const read = new Set<string>();
  let commands = 0;
  let searches = 0;
  let others = 0;
  for (const [index, { type, toolName, args }] of blocks.entries()) {
    if (type !== "tool") continue;
    // A call whose file is not known yet counts as one more.
    const unknown = `\0${index}`;
    switch (toolName) {
      case "edit":
      case "write": {
        const files = args ? editedFiles(args) : [];
        for (const file of files.length > 0 ? files : [unknown]) edited.add(file);
        break;
      }
      case "read":
        read.add(text(args?.path).replace(PARTS, "") || unknown);
        break;
      case "bash":
        commands++;
        break;
      case "grep":
      case "glob":
      case "web_search":
        searches++;
        break;
      default:
        others++;
    }
  }
  const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? "" : "s"}`;
  const did: string[] = [];
  if (edited.size > 0) did.push(`edited ${count(edited.size, "file")}`);
  if (commands > 0) did.push(`ran ${count(commands, "command")}`);
  if (read.size > 0) did.push(`read ${count(read.size, "file")}`);
  if (searches > 0) did.push(`searched ${count(searches, "time")}`);
  if (others > 0) did.push(`used ${count(others, did.length > 0 ? "other tool" : "tool")}`);
  const last = did.pop() ?? "";
  const all = did.length > 1 ? `${did.join(", ")}, and ${last}` : did.length > 0 ? `${did[0]} and ${last}` : last;
  return all.charAt(0).toUpperCase() + all.slice(1);
}
