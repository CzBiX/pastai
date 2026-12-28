import { createEffect, createMemo, For, Match, Show, Switch, useContext } from "solid-js";
import type { Block, Item, Live } from "../../protocol.gen";
import { BranchSwitches } from "./branch-switch";
import { TranscriptContext } from "./context";
import { imageRefs, Images } from "./images";
import { Markdown } from "./markdown";
import { CopyButton, isCut, ShowAll, Toggle } from "./parts";
import { blockText, type Row, shownBlocks } from "./rows";
import { fullTime, shortTime } from "./text";
import { ToolCard } from "./tool-card";

/** A message of the agent: the one being streamed, or a recorded one. */
export function AssistantMessage(props: { row: Row }) {
  const transcript = useContext(TranscriptContext);
  const message = (): Item | Live | null => {
    const item = props.row.item;
    return item ? (transcript.full[item.id] ?? item) : transcript.session.data.live;
  };
  const blocks = createMemo(() => shownBlocks(message()?.blocks));
  const ended = () => props.row.last && props.row.item && !(props.row.latest && transcript.busy());
  return (
    <div class="flex flex-col gap-1">
      <For each={blocks()} keyed={false}>
        {(block, index) => (
          <Switch>
            <Match when={block().type === "text"}>
              <Markdown text={block().text ?? ""} class="py-1 text-base" />
            </Match>
            <Match when={block().type === "thinking"}>
              <Thinking
                block={block()}
                id={`${props.row.key}:${index}`}
                active={!props.row.item && index === blocks().length - 1}
              />
            </Match>
            <Match when={block().type === "tool"}>
              <ToolCard block={block()} itemId={props.row.item?.id} latest={props.row.latest} />
            </Match>
            <Match when={block().type === "image"}>
              <Images refs={imageRefs([block()])} />
            </Match>
          </Switch>
        )}
      </For>
      <Show when={props.row.item}>
        {item => (
          <>
            <ShowAll itemId={item().id} cut={isCut(item())} />
            <Outcome item={item()} />
          </>
        )}
      </Show>
      <Show when={ended() || props.row.forks.length > 0}>
        <div class="flex items-center text-xs text-muted touch:-my-2">
          <Show when={ended()}>
            <Show when={props.row.answer}>
              {answer => (
                <CopyButton label="Copy reply" class="-ml-1.5 touch:-ml-3.5" text={() => blockText(answer())} />
              )}
            </Show>
            <time class="pr-1" title={fullTime(props.row.item!.time)}>
              {shortTime(props.row.item!.time)}
            </time>
          </Show>
          <BranchSwitches items={props.row.forks} />
        </div>
      </Show>
    </div>
  );
}

function Thinking(props: { block: Block; id: string; active: boolean }) {
  const transcript = useContext(TranscriptContext);
  const open = () => transcript.isOpen(props.id, props.active);
  const active = createMemo(() => props.active);
  createEffect(active, (now, before) => {
    // It folds up when it is done, unless that would move what is being read.
    if (before && !now && !transcript.atEnd()) transcript.setOpen(props.id, true);
  });
  return (
    <div class="text-muted">
      <Toggle id={props.id} initial={props.active} class="-mx-2 min-h-8 rounded-md px-2">
        <span class="icon-[carbon--idea] size-4 shrink-0" aria-hidden="true" />
        {props.active ? "Thinking" : "Thoughts"}
      </Toggle>
      <Show when={open()}>
        <div
          class={[
            "ml-2 flex border-l border-line pl-4",
            props.active ? "max-h-60 flex-col-reverse overflow-y-auto" : "flex-col",
          ]}
        >
          <Markdown text={props.block.text ?? ""} class="py-1" />
        </div>
      </Show>
    </div>
  );
}

/** How a message ended when it did not end well. */
function Outcome(props: { item: Item }) {
  return (
    <Switch>
      <Match when={props.item.stopReason === "aborted"}>
        <p class="flex min-h-8 items-center gap-2 text-muted">
          <span class="icon-[carbon--stop-outline] size-4 shrink-0" aria-hidden="true" />
          Stopped
        </p>
      </Match>
      <Match when={props.item.error}>
        {error => (
          <div class="my-1 flex gap-2 rounded-lg border border-line bg-raised px-3 py-2">
            <span class="mt-0.5 icon-[carbon--error] size-4 shrink-0 text-danger" aria-hidden="true" />
            <p class="max-h-60 min-w-0 flex-1 overflow-y-auto [overflow-wrap:anywhere] whitespace-pre-wrap">
              {error()}
            </p>
          </div>
        )}
      </Match>
      <Match when={props.item.stopReason === "length"}>
        <p class="text-warning">The reply hit the length limit and was cut off</p>
      </Match>
    </Switch>
  );
}
