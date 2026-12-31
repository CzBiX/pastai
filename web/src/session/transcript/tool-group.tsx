import { createMemo, For, Show, useContext } from "solid-js";
import { Spinner } from "../../ui/spinner";
import { TranscriptContext } from "./context";
import { Markdown } from "./markdown";
import { ShowAll, Toggle } from "./parts";
import type { Piece } from "./rows";
import { ToolCard } from "./tool-card";
import { groupTitle } from "./tools";

/** Names a group by its first piece. */
export const groupId = (piece: Piece) => `group:${piece.id}`;

/**
 * Tool calls in a row, with the thoughts among them, below a line that sums them up, or names the only call;
 * a call without thoughts stands alone. `latest`: the calls may still run.
 */
export function ToolGroup(props: { pieces: Piece[]; latest: boolean }) {
  const transcript = useContext(TranscriptContext);
  const grouped = () => props.pieces.length > 1;
  /** Open for the newest call, and for whatever was opened in it. */
  const initial = createMemo(() =>
    // Older messages can add pieces before the one the group was toggled by.
    props.pieces.reduceRight(
      (open, piece) => transcript.isOpen(groupId(piece), open),
      props.pieces.some(({ id }) => id === transcript.latestCall() || transcript.isOpen(id)),
    ),
  );
  const open = () => !grouped() || initial();
  const title = createMemo(() =>
    grouped()
      ? groupTitle(
          props.pieces.map(piece => piece.block),
          transcript.session.data.state.cwd,
        )
      : "",
  );
  const running = () =>
    props.latest &&
    transcript.busy() &&
    props.pieces.some(({ id, block }) => block.type === "tool" && !transcript.session.data.results[id]);
  return (
    <div>
      <Show when={grouped()}>
        <Toggle
          id={groupId(props.pieces[0]!)}
          initial={initial()}
          class="-mx-2 min-h-8 w-[calc(100%+16px)] rounded-md px-2 text-muted hover:text-fg"
        >
          <span class="icon-[carbon--tool-kit] size-4 shrink-0" aria-hidden="true" />
          <span class="min-w-0 flex-1 truncate">{title()}</span>
          <Show when={!open() && running()}>
            <Spinner class="size-3.5 shrink-0 text-muted" />
          </Show>
        </Toggle>
      </Show>
      <Show when={open()}>
        <div class={["flex flex-col", { "ml-2 border-l border-line pl-4": grouped() }]}>
          <For each={props.pieces} keyed={false}>
            {piece => (
              <Show when={piece().block.type === "tool"} fallback={<Thinking piece={piece()} />}>
                <ToolCard block={piece().block} itemId={piece().message.item?.id} latest={props.latest} />
              </Show>
            )}
          </For>
        </div>
      </Show>
    </div>
  );
}

/** Loads what was cut off a text. */
export function Rest(props: { piece: Piece }) {
  return (
    <Show when={props.piece.block.truncated ? props.piece.message.item?.id : undefined}>
      {itemId => <ShowAll itemId={itemId()} cut />}
    </Show>
  );
}

function Thinking(props: { piece: Piece }) {
  const transcript = useContext(TranscriptContext);
  const active = createMemo(() => !props.piece.message.item && props.piece.last);
  const open = () => transcript.isOpen(props.piece.id, active());
  return (
    <div class="text-muted">
      <Toggle id={props.piece.id} initial={active()} class="-mx-2 min-h-8 rounded-md px-2">
        <span class="icon-[carbon--idea] size-4 shrink-0" aria-hidden="true" />
        {active() ? "Thinking" : "Thoughts"}
      </Toggle>
      <Show when={open()}>
        <div
          class={[
            "ml-2 flex border-l border-line pl-4",
            active() ? "max-h-60 flex-col-reverse overflow-y-auto" : "flex-col",
          ]}
        >
          <Markdown text={props.piece.block.text ?? ""} class="py-1" />
          <Rest piece={props.piece} />
        </div>
      </Show>
    </div>
  );
}
