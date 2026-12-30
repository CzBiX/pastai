import {
  createEffect,
  createMemo,
  createSignal,
  For,
  Match,
  onSettled,
  Show,
  Switch,
  untrack,
  useContext,
} from "solid-js";
import type { Block, Item } from "../../protocol.gen";
import { openFile } from "../../state/app";
import { IconButton } from "../../ui/button";
import { Menu } from "../../ui/menu";
import { Spinner } from "../../ui/spinner";
import { AgentRow } from "../work/agent-row";
import { WaitedJobs, WaitedServices } from "../work/waited-jobs";
import { waitedServices } from "../work/work";
import { Command } from "./command";
import { TranscriptContext } from "./context";
import { imageRefs, Images } from "./images";
import { Elapsed, isCut, Output, ShowAll, Toggle } from "./parts";
import { blockText } from "./rows";
import { type DiffLine, diffStat, parseDiff, parsePartial, plainText, took } from "./text";
import { type ToolFile, toolFiles, toolLook, waitedLabel } from "./tools";

/** Enough of streamed arguments to say what the call is about. */
const HEAD = 2048;

type ToolState = "waiting" | "running" | "writing" | "done" | "failed" | "interrupted";

/** A tool call on one line; it opens to its arguments and output. `latest`: the call may still run. */
export function ToolCard(props: {
  block: Block;
  /** Absent while the message streams. */ itemId?: string;
  latest: boolean;
}) {
  const transcript = useContext(TranscriptContext);
  const id = () => props.block.toolCallId ?? "";
  const data = () => transcript.session.data;
  const result = (): Item | undefined => {
    const item = data().results[id()];
    return item && (transcript.full[item.id] ?? item);
  };
  const run = () => (result() ? undefined : data().tools[id()]);
  const state = createMemo((): ToolState => {
    const item = result();
    if (item) return item.isError ? "failed" : "done";
    if (data().requests.some(request => request.toolCallId === id() && id())) return "waiting";
    if (run()) return "running";
    return props.latest && (transcript.busy() || data().state.heldElsewhere) ? "writing" : "interrupted";
  });
  const head = createMemo(() => (props.block.args ? "" : (props.block.text ?? "").slice(0, HEAD)));
  const args = createMemo((): Record<string, unknown> => props.block.args ?? parsePartial(head()));
  const look = () => toolLook(props.block.toolName ?? "");
  const intent = () => props.block.intent || (typeof args().i === "string" ? (args().i as string) : "");
  const waitsFor = () => (result() ?? run())?.waitsFor ?? [];
  /** Known only while it waits: the result does not name them. */
  const services = createMemo(() =>
    props.block.toolName === "wait" && state() === "running" && waitsFor().length === 0
      ? waitedServices(data().services, transcript.session.id, run()?.startedAt ?? 0)
      : [],
  );
  const waited = createMemo(() => waitedLabel(waitsFor(), !!result(), services()));
  const main = () => (waited()?.text ?? look().main(args())).replaceAll(`${data().state.cwd}/`, "").trim();
  const stat = () => (result()?.diff ? diffStat(result()!.diff!) : undefined);
  /** The subagents this call started. */
  const agents = () => (id() ? data().agents.filter(agent => agent.toolCallId === id()) : []);
  const newest = () => !!id() && id() === transcript.latestCall();
  const open = () => transcript.isOpen(id(), newest());
  return (
    <div data-call={id()}>
      <div class="group/call -mx-2 flex items-center">
        <Toggle id={id()} initial={newest()} class="min-h-8 min-w-0 flex-1 rounded-md px-2 text-muted hover:text-fg">
          <span class={["size-4 shrink-0", look().icon]} aria-hidden="true" />
          <span class="flex min-w-0 flex-1 items-baseline gap-2">
            <Show when={intent()}>
              {/* A phone has room for one: what a wait is for says more than its intent. */}
              <span class={["min-w-0 truncate font-medium text-fg", { "max-sm:hidden": !!waited() }]}>{intent()}</span>
            </Show>
            <span class="shrink-0">{look().label}</span>
            <Show when={main()}>
              {/* Gives way before the intent does. */}
              <span
                class={[
                  "min-w-0 shrink-[9999] truncate",
                  { "font-mono text-xs": waited()?.command ?? true },
                  !intent() ? "text-fg" : waited() ? "text-muted max-sm:text-fg" : "text-muted max-sm:hidden",
                ]}
              >
                {main()}
              </span>
            </Show>
            <Show when={waited()?.more}>{more => <span class="shrink-0 text-xs">+{more()}</span>}</Show>
          </span>
          <span class="flex shrink-0 items-center gap-1.5 text-xs text-muted">
            <Show when={stat()}>
              {count => (
                <span class="tabular-nums">
                  <span class="text-accent-text">+{count().added}</span>{" "}
                  <span class="text-danger">−{count().removed}</span>
                </span>
              )}
            </Show>
            <Switch>
              <Match when={state() === "waiting"}>
                <span class="text-warning">Waiting for approval</span>
              </Match>
              <Match when={state() === "running"}>
                <Show when={run()?.startedAt}>{since => <Elapsed since={since()} />}</Show>
                <Spinner class="size-3.5" />
              </Match>
              <Match when={state() === "writing"}>
                <Spinner class="size-3.5" />
              </Match>
              <Match when={state() === "failed"}>
                <span class="text-danger">{failure(result()!) ?? "Failed"}</span>
              </Match>
              <Match when={state() === "interrupted"}>Interrupted</Match>
            </Switch>
          </span>
        </Toggle>
        <OpenFile files={toolFiles(props.block.toolName ?? "", args())} />
      </div>
      <Show when={open()}>
        <div class="my-1 flex flex-col divide-y divide-line overflow-hidden rounded-lg border border-line bg-raised empty:hidden">
          <Show when={agents().length > 0}>
            <ul class="p-1" aria-label="Subagents">
              <For each={agents()} keyed={agent => agent.id}>
                {agent => (
                  <li>
                    <AgentRow
                      agent={agent()}
                      onOpen={() => transcript.session.showPanel({ kind: "agents", agentId: agent().id })}
                    />
                  </li>
                )}
              </For>
            </ul>
          </Show>
          <Show when={waitsFor().length > 0}>
            <WaitedJobs session={transcript.session} jobs={waitsFor()} over={!!result()} />
          </Show>
          <Show when={services().length > 0}>
            <WaitedServices session={transcript.session} services={services()} />
          </Show>
          <Input
            block={props.block}
            diff={result()?.diff}
            step={result()?.id ?? `${run()?.step ?? 0}`}
            cutItemId={props.block.truncated ? props.itemId : undefined}
          />
          <Show when={props.block.truncated && props.block.toolName !== "bash" ? props.itemId : undefined}>
            {itemId => (
              <div class="flex px-3">
                <ShowAll itemId={itemId()} cut />
              </div>
            )}
          </Show>
          <Show when={!result() && run()?.text}>{text => <Output tail text={plainText(text())} />}</Show>
          <Show when={result()}>
            {item => (
              <>
                <Show when={(!item().diff || item().isError) && plainText(blockText(item())).trimEnd()}>
                  {text => <Output text={text()} danger={item().isError} />}
                </Show>
                <Images refs={imageRefs(item().blocks)} source={id()} class="p-3" />
                <Show when={isCut(item())}>
                  <div class="flex px-3">
                    <ShowAll itemId={item().id} cut />
                  </div>
                </Show>
                <Outcome item={item()} />
              </>
            )}
          </Show>
        </div>
      </Show>
    </div>
  );
}

/** Opens the file a call is about, or offers its files. */
function OpenFile(props: { files: ToolFile[] }) {
  const { session } = useContext(TranscriptContext);
  const show = ({ path, line }: ToolFile) => {
    const home = session.host.connection.hello()?.homeDir;
    const full = home && /^~(?:\/|$)/.test(path) ? home + path.slice(1) : path;
    openFile(session.host.id, session.data.state.cwd, full, undefined, line);
  };
  const button = "shrink-0 can-hover:not-focus-visible:opacity-0 can-hover:group-hover/call:opacity-100";
  return (
    <Show
      when={props.files.length > 1}
      fallback={
        <Show when={props.files[0]}>
          {file => (
            <IconButton icon="icon-[carbon--launch]" label="Open file" class={button} onClick={() => show(file())} />
          )}
        </Show>
      }
    >
      <Menu
        label="Open file"
        items={props.files.map(file => ({ label: file.path, onSelect: () => show(file) }))}
        class={`${button} inline-flex size-7 items-center justify-center rounded-md text-muted hover:bg-hover hover:text-fg aria-expanded:opacity-100! touch:size-9`}
      >
        <span class="icon-[carbon--launch] size-4 touch:size-5" aria-hidden="true" />
      </Menu>
    </Show>
  );
}

/** Why a command failed, if omp says so. */
const failure = (item: Item): string | undefined =>
  item.timedOut ? "Timed out" : item.exitCode ? `Exit code ${item.exitCode}` : undefined;

/** How a command ended, below its output. */
function Outcome(props: { item: Item }) {
  return (
    <Show when={props.item.durationMs || props.item.job || failure(props.item)}>
      <p class="flex flex-wrap gap-x-3 px-3 py-1.5 text-xs text-muted tabular-nums">
        <Show when={props.item.durationMs}>{ms => <span>{took(ms())}</span>}</Show>
        <Show when={failure(props.item)}>{text => <span class="text-danger">{text()}</span>}</Show>
        <Show when={props.item.job}>{job => <span>Background job {job()}</span>}</Show>
      </p>
    </Show>
  );
}

/** What the call does: the command, the change, or its arguments. */
function Input(props: { block: Block; diff?: string; /** How far the call is. */ step: string; cutItemId?: string }) {
  const streamed = throttled(() => (props.block.args ? "" : (props.block.text ?? "")), 200);
  const args = createMemo((): Record<string, unknown> => props.block.args ?? parsePartial(streamed()));
  const name = () => props.block.toolName ?? "";
  const text = (key: string) => (typeof args()[key] === "string" ? (args()[key] as string) : "");
  const rest = () => Object.entries(args()).filter(([key]) => key !== "i");
  // Lines that stay the same stay the same objects, so they are not drawn again.
  const written = createMemo<DiffLine[]>((before = []) =>
    name() !== "write"
      ? []
      : text("content")
          .replace(/\n$/, "")
          .split("\n")
          .map((line, index) =>
            before[index]?.text === line ? before[index] : { sign: "+", number: index + 1, text: line },
          ),
  );
  return (
    <Switch
      fallback={
        <Show when={rest().length > 0}>
          <dl class="grid max-h-80 grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 overflow-y-auto px-3 py-2 text-xs">
            <For each={rest()} keyed={entry => entry[0]}>
              {entry => (
                <>
                  <dt class="text-muted">{entry()[0]}</dt>
                  <dd class="font-mono [overflow-wrap:anywhere] whitespace-pre-wrap">
                    {typeof entry()[1] === "string" ? (entry()[1] as string) : JSON.stringify(entry()[1], null, 2)}
                  </dd>
                </>
              )}
            </For>
          </dl>
        </Show>
      }
    >
      <Match when={props.diff}>{diff => <Diff lines={parseDiff(diff())} />}</Match>
      <Match when={name() === "bash"}>
        <Command
          toolCallId={props.block.toolCallId ?? ""}
          text={text("command")}
          version={props.block.args && props.step}
          cutItemId={props.cutItemId}
        />
      </Match>
      <Match when={name() === "write" && text("content")}>
        <Diff lines={written()} />
      </Match>
      <Match when={name() === "edit" && text("input")}>
        <Output label="Edit" text={text("input")} />
      </Match>
      <Match when={name() === "eval" && text("code")}>
        <Output label="Code" text={text("code")} />
      </Match>
      {/* The form is shown while it waits; afterwards the answer says enough. */}
      <Match when={name() === "ask"}>{null}</Match>
    </Switch>
  );
}

/** Follows a value that changes all the time, at most once per `interval` ms. */
function throttled(source: () => string, interval: number): () => string {
  const [value, setValue] = createSignal(untrack(source));
  let latest = "";
  let timer: number | undefined;
  createEffect(source, next => {
    latest = next;
    timer ??= window.setTimeout(() => {
      timer = undefined;
      setValue(latest);
    }, interval);
  });
  onSettled(() => () => clearTimeout(timer));
  return value;
}

function Diff(props: { lines: DiffLine[] }) {
  const lines = createMemo(() => props.lines);
  const digits = createMemo(() => String(lines().reduce((max, line) => Math.max(max, line.number), 0)).length);
  return (
    <div
      class="max-h-96 overflow-y-auto py-1 font-mono text-xs leading-[1.6]"
      tabindex="0"
      role="region"
      aria-label="Changes"
      style={{ "--number": `calc(${digits()}ch + 12px)` }}
    >
      <For each={lines()} keyed={false}>
        {line => (
          <Show when={line().number > 0} fallback={<div class="px-3 text-muted select-none">⋯</div>}>
            <div class={["flex pr-3", { "bg-added": line().sign === "+", "bg-removed": line().sign === "-" }]}>
              <span class="w-(--number) shrink-0 pl-3 text-right text-muted select-none">{line().number}</span>
              <span class="w-6 shrink-0 text-center text-muted select-none">{line().sign}</span>
              <span class="min-w-0 flex-1 [overflow-wrap:anywhere] whitespace-pre-wrap">{line().text}</span>
            </div>
          </Show>
        )}
      </For>
    </div>
  );
}
