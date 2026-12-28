import { createSignal, Show, useContext } from "solid-js";
import type { Item } from "../../protocol.gen";
import { isTouch } from "../../state/ui";
import { IconButton } from "../../ui/button";
import { rewind } from "../composer/actions";
import { BranchSwitches } from "./branch-switch";
import { TranscriptContext } from "./context";
import { imageRefs, Images } from "./images";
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
    <div class="group/user flex flex-col items-end gap-1">
      <Images refs={imageRefs(item().blocks)} class="max-w-[85%] justify-end" />
      <Show when={text()}>
        <div class="flex max-w-[85%] flex-col items-start rounded-xl bg-control px-3 py-2 text-base">
          <p class={["w-full [overflow-wrap:anywhere] whitespace-pre-wrap", { "line-clamp-12": long() && !open() }]}>
            {text()}
          </p>
          <Show when={long()}>
            <button
              type="button"
              aria-expanded={open() ? "true" : "false"}
              class="h-7 text-xs text-accent-text hover:underline touch:h-11"
              onClick={event => transcript.setOpen(item().id, !open(), event.currentTarget.parentElement!)}
            >
              {open() ? "Show less" : "Show more"}
            </button>
          </Show>
        </div>
      </Show>
      <div class="flex items-center can-hover:-mb-2 touch:-my-2">
        <div class="flex items-center text-xs text-muted transition-opacity duration-100 group-focus-within/user:opacity-100 can-hover:opacity-0 can-hover:group-hover/user:opacity-100">
          <time class="pr-1" title={fullTime(item().time)}>
            {shortTime(item().time)}
          </time>
          <Show when={text()}>
            <CopyButton text={text} />
          </Show>
          <Restart item={item()} />
        </div>
        <BranchSwitches items={props.row.forks} />
      </div>
    </div>
  );
}

/** Goes back to before a message, which returns to the composer; what followed it stays as a branch. */
function Restart(props: { item: Item }) {
  const { session, busy } = useContext(TranscriptContext);
  const [rewinding, setRewinding] = createSignal(false);
  const state = () => session.data.state;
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
      disabled={
        rewinding() ||
        busy() ||
        session.sending() !== undefined ||
        state().status === "starting" ||
        state().heldElsewhere === true
      }
      onClick={event => void restart(event.currentTarget)}
    />
  );
}
