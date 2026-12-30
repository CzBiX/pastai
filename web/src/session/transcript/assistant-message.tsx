import { createMemo, createSignal, For, Match, Show, Switch, useContext } from "solid-js";
import type { Item } from "../../protocol.gen";
import { IconButton } from "../../ui/button";
import { fork } from "../composer/actions";
import { BranchSwitches } from "./branch-switch";
import { TranscriptContext } from "./context";
import { imageRefs, Images } from "./images";
import { Markdown } from "./markdown";
import { CopyButton } from "./parts";
import { blockText, buildParts, type Row, shownBlocks } from "./rows";
import { Rest, ToolGroup } from "./tool-group";
import { TurnStats, TurnTime } from "./turn-footer";

/** Messages of the agent that show as one; the last can be the one being streamed. */
export function AssistantMessage(props: { row: Row }) {
  const transcript = useContext(TranscriptContext);
  const parts = createMemo(() =>
    buildParts(props.row.messages, ({ item }) =>
      item ? shownBlocks((transcript.full[item.id] ?? item).blocks) : transcript.liveBlocks(),
    ),
  );
  const ended = () => props.row.last && props.row.item && !(props.row.latest && transcript.busy());
  /** All images of the row: an agent often reads several with one call each. */
  const gallery = () =>
    parts()
      .flat()
      .flatMap(({ id, block }) =>
        imageRefs(block.type === "tool" ? transcript.session.data.results[id]?.blocks : [block]),
      );
  return (
    <div class="flex flex-col">
      <For each={parts()} keyed={false}>
        {part => (
          <Switch fallback={<ToolGroup pieces={part()} latest={props.row.latest} gallery={gallery()} />}>
            <Match when={part()[0]!.block.type === "text"}>
              <Markdown text={part()[0]!.block.text ?? ""} class="py-1 text-base" />
              <Rest piece={part()[0]!} />
            </Match>
            <Match when={part()[0]!.block.type === "image"}>
              <Images refs={imageRefs([part()[0]!.block])} gallery={gallery()} class="py-1" />
            </Match>
          </Switch>
        )}
      </For>
      <Show when={props.row.item}>{item => <Outcome item={item()} />}</Show>
      <Show when={ended() || props.row.forks.length > 0}>
        <div class="flex items-center mt-1 text-xs text-muted touch:mt-0 touch:-mb-1">
          <Show when={ended()}>
            <Show when={props.row.answer}>
              {answer => (
                <CopyButton label="Copy reply" class="-ml-1.5 touch:-ml-2.5" text={() => blockText(answer())} />
              )}
            </Show>
            <Show when={!transcript.session.data.state.subagent}>
              <Fork item={props.row.item!} class={props.row.answer ? undefined : "-ml-1.5 touch:-ml-2.5"} />
            </Show>
            <Show when={props.row.end}>
              {end => (
                <>
                  <TurnStats end={end()} />
                  <TurnTime end={end()} />
                </>
              )}
            </Show>
          </Show>
          <BranchSwitches items={props.row.forks} />
        </div>
      </Show>
    </div>
  );
}

/** Copies the session up to the end of this turn into a new one. */
function Fork(props: { item: Item; class?: string }) {
  const { session, locked } = useContext(TranscriptContext);
  const [forking, setForking] = createSignal(false);
  const start = async () => {
    setForking(true);
    await fork(session.host, session.id, props.item.id);
    setForking(false);
  };
  return (
    <IconButton
      icon="icon-[carbon--fork]"
      label="Fork from here"
      class={props.class}
      disabled={forking() || locked()}
      onClick={() => void start()}
    />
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
