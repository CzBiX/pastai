import { createSignal, Show, useContext } from "solid-js";
import type { Item } from "../../protocol.gen";
import { isTouch } from "../../state/ui";
import { IconButton } from "../../ui/button";
import { rewind } from "../composer/actions";
import { BranchSwitches } from "./branch-switch";
import { TranscriptContext } from "./context";
import { imageRefs, Images } from "./images";
import { Files } from "./notes";
import { CopyButton } from "./parts";
import { blockText, type Row } from "./rows";
import { fullTime, shortTime } from "./text";

export function UserMessage(props: { row: Row }) {
  const transcript = useContext(TranscriptContext);
  const item = () => props.row.item!;
  const text = () => blockText(item());
  const long = () => text().length > 1500 || text().split("\n").length > 16;
  const open = () => transcript.isOpen(item().id);
  return (
    <div class="flex flex-col items-end gap-1">
      <Images refs={imageRefs(item().blocks)} source={item().id} class="max-w-[85%] justify-end" />
      <Show when={text()}>
        <div class="flex max-w-[85%] flex-col items-start rounded-xl bg-control px-3 py-2 text-base">
          <p class={["w-full [overflow-wrap:anywhere] whitespace-pre-wrap", { "line-clamp-12": long() && !open() }]}>
            {text()}
          </p>
          <Show when={long()}>
            <button
              type="button"
              aria-expanded={open() ? "true" : "false"}
              class="h-7 text-xs text-accent-text hover:underline touch:h-9"
              onClick={event => transcript.setOpen(item().id, !open(), event.currentTarget.parentElement!)}
            >
              {open() ? "Show less" : "Show more"}
            </button>
          </Show>
        </div>
      </Show>
      <div class="flex max-w-full items-start gap-2">
        <Show when={props.row.files.length > 0}>
          <Files items={props.row.files} />
        </Show>
        <div class="flex shrink-0 items-center text-xs text-muted touch:-my-1">
          <time class="pr-1" title={fullTime(item().time)}>
            {shortTime(item().time)}
          </time>
          <Show when={text()}>
            <CopyButton text={text} />
          </Show>
          <Show when={!transcript.session.data.state.subagent}>
            <Restart item={item()} />
          </Show>
          <BranchSwitches items={props.row.forks} />
        </div>
      </div>
    </div>
  );
}

/** Goes back to before a message, which returns to the composer; what followed it stays as a branch. */
function Restart(props: { item: Item }) {
  const { session, locked } = useContext(TranscriptContext);
  const [rewinding, setRewinding] = createSignal(false);
  const restart = async (button: HTMLElement) => {
    // The button leaves the page with its message.
    const composer = button.closest("[data-session]")?.querySelector<HTMLElement>("[data-composer]");
    setRewinding(true);
    const done = await rewind(session, props.item.id);
    setRewinding(false);
    if (done && !isTouch()) composer?.focus();
  };
  return (
    <IconButton
      icon="icon-[carbon--restart]"
      label="Restart from here"
      disabled={rewinding() || locked()}
      onClick={event => void restart(event.currentTarget)}
    />
  );
}
