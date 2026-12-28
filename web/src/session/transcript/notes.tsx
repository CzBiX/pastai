import type { JSX } from "@solidjs/web";
import { For, Match, Show, Switch, useContext } from "solid-js";
import type { Item } from "../../protocol.gen";
import { TranscriptContext } from "./context";
import { imageRefs, Images } from "./images";
import { Markdown } from "./markdown";
import { Divider, isCut, Output, ShowAll, Toggle } from "./parts";
import { blockText } from "./rows";
import { plainText, tokens } from "./text";

/** Everything in a transcript that neither side said. */
export function Note(props: { item: Item }) {
  const transcript = useContext(TranscriptContext);
  const item = () => transcript.full[props.item.id] ?? props.item;
  return (
    <Switch>
      <Match when={item().kind === "shell"}>
        <Shell item={item()} />
      </Match>
      <Match when={item().kind === "files"}>
        <Files item={item()} />
      </Match>
      <Match when={item().kind === "custom"}>
        <Custom item={item()} />
      </Match>
      <Match when={item().kind === "continue"}>
        <Divider icon="icon-[carbon--play]">Continued</Divider>
      </Match>
      <Match when={item().kind === "compaction"}>
        <Summary item={item()} icon="icon-[carbon--minimize]">
          Context compacted
          <Show when={item().tokensBefore}>
            {before => (
              <span class="tabular-nums">
                {tokens(before())}
                <Show when={item().tokensAfter}>{after => <> → {tokens(after())}</>}</Show>
              </span>
            )}
          </Show>
        </Summary>
      </Match>
      <Match when={item().kind === "branch_summary"}>
        <Summary item={item()} icon="icon-[carbon--branch]">
          Summary of another branch
        </Summary>
      </Match>
      <Match when={item().kind === "clear"}>
        <Clear item={item()} />
      </Match>
    </Switch>
  );
}

function Shell(props: { item: Item }) {
  const transcript = useContext(TranscriptContext);
  const open = () => transcript.isOpen(props.item.id, true);
  const output = () => plainText(blockText(props.item)).trimEnd();
  return (
    <div class="overflow-hidden rounded-lg border border-line bg-raised">
      <Toggle id={props.item.id} initial class="min-h-9 w-full px-3">
        <span class="icon-[carbon--terminal] size-4 shrink-0 text-muted" aria-hidden="true" />
        <span class="min-w-0 flex-1 truncate font-mono text-xs">{props.item.label}</span>
        <Show when={props.item.exitCode}>
          {code => <span class="shrink-0 text-xs text-danger">Exit code {code()}</span>}
        </Show>
      </Toggle>
      <Show when={open()}>
        <div class="flex flex-col divide-y divide-line border-t border-line">
          <Show when={props.item.label?.includes("\n")}>
            <Output label="Command" text={props.item.label!} />
          </Show>
          <Show when={output()} fallback={<p class="px-3 py-2 text-xs text-muted">No output</p>}>
            {text => <Output text={text()} />}
          </Show>
          <Show when={isCut(props.item)}>
            <div class="flex px-3">
              <ShowAll itemId={props.item.id} cut />
            </div>
          </Show>
        </div>
      </Show>
    </div>
  );
}

function Files(props: { item: Item }) {
  return (
    <ul class="flex flex-wrap justify-end gap-1.5" aria-label="Attached files">
      <For each={props.item.blocks}>
        {block => (
          <li class="flex max-w-full items-center gap-1.5 rounded-md border border-line px-2 py-1 font-mono text-xs text-muted">
            <span class="icon-[carbon--document] size-3.5 shrink-0" aria-hidden="true" />
            <span class="truncate" title={block.text}>
              {block.text}
            </span>
          </li>
        )}
      </For>
    </ul>
  );
}

const CUSTOM_LABELS: Record<string, string> = {
  advisor: "Advisor",
  "async-result": "Background job",
  "fleet-receipt": "Subagent",
};

/** Messages between omp's parts are wrapped in tags such as <advisory …>. */
const customText = (item: Item) => {
  const text = plainText(blockText(item));
  const advice = text.indexOf("<advisory");
  return (advice < 0 ? text : text.slice(advice)).replace(/^<\/?[a-z][\w-]*(?: [^<>\n]*)?>\n?/gm, "").trim();
};

function Custom(props: { item: Item }) {
  const transcript = useContext(TranscriptContext);
  const open = () => transcript.isOpen(props.item.id);
  const text = () => customText(props.item);
  return (
    <div>
      <Toggle id={props.item.id} class="-mx-2 min-h-8 w-[calc(100%+16px)] rounded-md px-2">
        <span class="icon-[carbon--information] size-4 shrink-0 text-muted" aria-hidden="true" />
        <span class="shrink-0 font-medium">
          {CUSTOM_LABELS[props.item.label ?? ""] ?? props.item.label ?? "Message"}
        </span>
        <span class="min-w-0 flex-1 truncate text-muted">{text().split("\n", 1)[0]}</span>
      </Toggle>
      <Show when={open()}>
        <div class="my-1 flex flex-col overflow-hidden rounded-lg border border-line bg-raised">
          <Output label="Content" text={text()} />
          <Images refs={imageRefs(props.item.blocks)} class="p-3" />
          <div class="flex px-3">
            <ShowAll itemId={props.item.id} cut={isCut(props.item)} />
          </div>
        </div>
      </Show>
    </div>
  );
}

function Summary(props: { item: Item; icon: string; children: JSX.Element }) {
  const transcript = useContext(TranscriptContext);
  const open = () => transcript.isOpen(props.item.id);
  return (
    <div>
      <Divider icon={props.icon}>
        <Toggle id={props.item.id} class="min-h-7 rounded-md px-1.5">
          {props.children}
        </Toggle>
      </Divider>
      <Show when={open()}>
        <div class="mt-1 flex flex-col rounded-lg border border-line bg-raised px-3 py-2">
          <Markdown text={blockText(props.item)} />
          <ShowAll itemId={props.item.id} cut={isCut(props.item)} />
        </div>
      </Show>
    </div>
  );
}

function Clear(props: { item: Item }) {
  const transcript = useContext(TranscriptContext);
  const data = () => transcript.session.data;
  const last = () => data().items.findLast(item => item.kind === "clear")?.id === props.item.id;
  const earlier = () => data().hasMore || data().items[0]?.id !== props.item.id;
  return (
    <Divider icon="icon-[carbon--clean]">
      Context cleared
      <Show when={last() && earlier()}>
        <button
          type="button"
          class="h-7 rounded-md px-1 text-accent-text hover:underline touch:h-11"
          onClick={() => transcript.reveal(transcript.revealed() ? undefined : props.item.id)}
        >
          {transcript.revealed() ? "Hide earlier content" : "Show earlier content"}
        </button>
      </Show>
    </Divider>
  );
}
