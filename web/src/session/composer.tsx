import { createEffect, createMemo, createSignal, onSettled, Show } from "solid-js";
import { layout, tabOf } from "../state/app";
import type { Session } from "../state/host";
import { tabKey } from "../state/layout";
import { isBusy } from "../state/session-data";
import { attempt, showToast } from "../state/toast";
import { isTouch } from "../state/ui";
import { Button, IconButton } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { BtwCard, dismissBtw } from "./btw/card";
import { BtwHistory } from "./btw/history";
import { createStop, send as sendDraft } from "./composer/actions";
import { addImages, Attachments, hasFiles, IMAGE_TYPES } from "./composer/attachments";
import { CompletionList, createCompletion } from "./composer/completion";
import { ContextUsage } from "./composer/context-usage";
import { createGhost } from "./composer/ghost";
import { ModelPicker } from "./composer/model-picker";
import { QueueList } from "./composer/queue";
import { ThinkingMenu } from "./composer/thinking-menu";
import { TodoStrip } from "./composer/todo";
import { dollars } from "./figures";

/** The input of a session, with what waits to be sent and the settings of the next turn. */
export function Composer(props: { session: Session }) {
  return (
    <Show
      when={!props.session.data.state.heldElsewhere}
      fallback={
        <p class="flex items-center gap-2 rounded-lg bg-control p-3 text-muted" role="status">
          <span class="icon-[carbon--locked] size-4 shrink-0" aria-hidden="true" />
          In use elsewhere, read-only here
        </p>
      }
    >
      <Editor session={props.session} />
    </Show>
  );
}

const PICKER =
  "inline-flex h-7 items-center gap-1 rounded-md px-1.5 text-muted hover:bg-control hover:text-fg touch:h-11";
const AUTOSIZES = CSS.supports("field-sizing", "content");

function Editor(props: { session: Session }) {
  const session = () => props.session;
  const state = () => props.session.data.state;
  const { stopping, stop } = createStop();
  const completion = createCompletion(session);
  const ghost = createGhost(session, completion, () => input);
  const [picking, setPicking] = createSignal(false);
  const [browsingBtw, setBrowsingBtw] = createSignal(false);
  const [dropping, setDropping] = createSignal(false);
  let input!: HTMLTextAreaElement;
  let files!: HTMLInputElement;
  let shade: HTMLDivElement | undefined;

  const working = createMemo(() => isBusy(state()));
  const hasContent = createMemo(() => props.session.draft().trim() !== "" || props.session.attachments().length > 0);
  /** Why nothing can be sent now. */
  const blocked = () => {
    if (props.session.host.connection.status() !== "online") return "Not connected to the host, cannot send";
    if (state().modelMissing) return "Choose an available model first";
    if (props.session.sending()) return "The previous message is still being sent";
    return undefined;
  };

  // Written only when it differs, so typing keeps the caret and an input method its text.
  createEffect(
    () => props.session.draft(),
    draft => {
      if (input.value !== draft) {
        input.value = draft;
        ghost.onCaret();
      }
      if (!AUTOSIZES) {
        input.style.height = "auto";
        input.style.height = `${input.scrollHeight}px`;
      }
    },
  );
  // The text box makes room for what is shown behind the caret.
  createEffect(
    () => [ghost.text(), ghost.before()],
    ([text]) => {
      if (text === undefined || !shade) {
        input.style.minHeight = "";
        return;
      }
      shade.style.right = `${input.offsetWidth - input.clientWidth}px`;
      input.style.minHeight = `min(${shade.scrollHeight}px, 35dvh, 320px)`;
      shade.scrollTop = input.scrollTop;
    },
  );
  onSettled(() => {
    const pane = layout.panes[layout.focused];
    const shown = pane?.tabs[pane.active];
    const typing = document.activeElement?.matches("input, textarea, [contenteditable]");
    if (!isTouch() && !typing && shown && tabKey(shown) === tabKey(tabOf(props.session))) input.focus();
  });

  // After the draft is in the text box, and after a menu gave the focus back.
  createEffect(
    () => props.session.focusWanted(),
    wanted => {
      if (!wanted) return;
      props.session.wantFocus(false);
      setTimeout(() => {
        input.focus();
        input.setSelectionRange(input.value.length, input.value.length);
        input.scrollTop = input.scrollHeight;
      }, 60);
    },
  );

  const send = (followUp: boolean) => {
    if (!hasContent()) return;
    if (props.session.draft().trim() === "/btw" && props.session.attachments().length === 0) {
      props.session.setDraft("");
      setBrowsingBtw(true);
      return;
    }
    const reason = blocked();
    if (reason) showToast("warning", reason);
    else void sendDraft(props.session, followUp && working());
  };
  const sendByButton = (followUp: boolean) => {
    send(followUp);
    // On a phone the keyboard makes room for the answer.
    if (isTouch()) input.blur();
    else input.focus();
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.isComposing || event.keyCode === 229 || completion.onKeyDown(event) || ghost.onKeyDown(event)) return;
    if (event.key === "Escape") {
      // As in omp, a side question takes the key before the turn does.
      if (dismissBtw(props.session)) {
        event.preventDefault();
      } else if (working()) {
        event.preventDefault();
        void stop(props.session);
      }
    }
    if (event.key !== "Enter" || event.shiftKey) return;
    if (isTouch() && !event.altKey && !event.ctrlKey && !event.metaKey) return;
    event.preventDefault();
    if (!event.repeat) send(event.altKey);
  };
  const onPaste = (event: ClipboardEvent) => {
    const data = event.clipboardData;
    // Office programs add a picture of the copied text.
    if (!data?.files.length || data.types.includes("text/plain")) return;
    event.preventDefault();
    addImages(props.session, data.files);
  };

  return (
    <div class="flex min-h-0 flex-col gap-2">
      <Show when={props.session.data.btw}>
        {topic => <BtwCard session={props.session} topic={topic()} onHistory={() => setBrowsingBtw(true)} />}
      </Show>
      <Show when={state().todo}>{phases => <TodoStrip phases={phases()} />}</Show>
      <QueueList session={props.session} onEdit={() => input.focus()} />
      <Show when={state().modelMissing}>
        {message => (
          <div class="flex shrink-0 items-center gap-2 rounded-lg bg-control p-2 pl-3" role="alert">
            <span class="icon-[carbon--warning-alt] size-4 shrink-0 text-warning" aria-hidden="true" />
            <span class="min-w-0 flex-1 break-words">{message()}. Choose another model to continue.</span>
            <Button variant="primary" onClick={() => setPicking(true)}>
              Choose model
            </Button>
          </div>
        )}
      </Show>
      <div
        data-composer-box
        class={[
          "@container relative flex flex-col rounded-xl border bg-raised",
          // Room for the toolbar and a line of text when the text box has to shrink.
          props.session.attachments().length > 0
            ? "min-h-39 touch:min-h-43 [@media(max-height:480px)]:min-h-39"
            : "min-h-20 touch:min-h-24",
          dropping() ? "border-accent-text" : "border-line focus-within:border-control-strong",
        ]}
        onDragOver={event => {
          if (!hasFiles(event)) return;
          event.preventDefault();
          setDropping(true);
        }}
        onDragLeave={event => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDropping(false);
        }}
        onDrop={event => {
          setDropping(false);
          if (!hasFiles(event)) return;
          event.preventDefault();
          addImages(props.session, event.dataTransfer!.files);
        }}
      >
        <CompletionList completion={completion} />
        <Attachments session={props.session} />
        <div class="flex min-h-9 items-start touch:min-h-10">
          <div class="relative flex max-h-full min-w-0 flex-1 flex-col">
            <textarea
              ref={el => (input = el)}
              rows="1"
              data-composer
              aria-label="Message"
              role={completion.open() ? "combobox" : undefined}
              aria-expanded={completion.open() ? "true" : undefined}
              aria-autocomplete="list"
              aria-controls={completion.open() ? completion.listId : undefined}
              aria-activedescendant={
                completion.open() && completion.active() >= 0 ? completion.optionId(completion.active()) : undefined
              }
              enterkeyhint={isTouch() ? "enter" : "send"}
              placeholder={
                ghost.text() !== undefined ? "" : working() ? "Steer the current turn" : "Message omp, / for commands"
              }
              class="field-sizing-content min-h-9 touch:min-h-10 max-h-[min(35dvh,320px)] w-full resize-none overflow-y-auto bg-transparent px-3 pt-3 pb-1 text-base outline-none placeholder:text-muted"
              onInput={() => ghost.onInput()}
              onKeyDown={onKeyDown}
              onKeyUp={() => ghost.onCaret()}
              onSelect={() => ghost.onCaret()}
              onPointerUp={() => ghost.onCaret()}
              onScroll={() => shade && (shade.scrollTop = input.scrollTop)}
              onCompositionStart={() => ghost.setComposing(true)}
              onCompositionEnd={() => {
                ghost.setComposing(false);
                ghost.onCaret();
              }}
              onPaste={onPaste}
              onFocus={() => {
                completion.setFocused(true);
                ghost.onCaret();
              }}
              onBlur={() => completion.setFocused(false)}
            />
            <Show when={ghost.text() !== undefined}>
              <div
                ref={el => (shade = el)}
                class="pointer-events-none absolute inset-0 overflow-hidden px-3 pt-3 pb-1 text-base break-words whitespace-pre-wrap text-muted select-none"
                aria-hidden="true"
              >
                <span class="invisible">{ghost.before()}</span>
                {ghost.text()}
              </div>
            </Show>
          </div>
          <Show when={ghost.offer()}>
            <button
              type="button"
              // On touch it reaches into the toolbar's padding: the row must not grow with it.
              class="mt-2 mr-2 inline-flex h-7 shrink-0 items-center rounded-md border border-line px-1.5 text-xs text-muted hover:bg-control hover:text-fg touch:mt-0 touch:mr-0 touch:-mb-1 touch:size-11 touch:justify-center touch:border-0"
              title={ghost.offer()}
              aria-label={ghost.offer()}
              // The text box keeps the focus.
              onMouseDown={event => event.preventDefault()}
              onClick={() => ghost.takePrediction()}
            >
              <Show when={isTouch()} fallback="Tab">
                <span class="icon-[carbon--arrow-down-left] size-5" aria-hidden="true" />
              </Show>
            </button>
          </Show>
        </div>
        <div class="flex shrink-0 items-center gap-1 p-1.5 touch:gap-0 touch:p-1">
          <input
            ref={el => (files = el)}
            type="file"
            accept={IMAGE_TYPES.join(",")}
            multiple
            hidden
            onChange={event => {
              addImages(props.session, event.currentTarget.files!);
              event.currentTarget.value = "";
            }}
          />
          <IconButton icon="icon-[carbon--image]" label="Add images" onClick={() => files.click()} />
          <button
            type="button"
            title="Choose model"
            // The model name gives way first, then the thinking level.
            class={[PICKER, "min-w-0 shrink-[99] touch:min-w-11 touch:justify-center"]}
            aria-haspopup="dialog"
            onClick={() => setPicking(true)}
          >
            <span class="truncate">{state().model?.name || "Choose model"}</span>
          </button>
          <ThinkingMenu session={props.session} class={`${PICKER} min-w-7 touch:min-w-11`} />
          <Show when={state().planMode}>
            <span class="inline-flex shrink-0 items-center gap-1 px-1.5 text-accent-text" title="Plan mode">
              <span class="icon-[carbon--plan] size-4" role="img" aria-label="Plan mode" />
              <span class="hidden @min-[520px]:inline" aria-hidden="true">
                Plan mode
              </span>
            </span>
          </Show>
          <span class="flex-1" />
          <Show when={state().usage?.cost}>
            {cost => (
              <span
                class={[
                  "shrink-0 px-1 text-[10px]/3 whitespace-nowrap text-muted tabular-nums @max-[340px]:hidden @min-[520px]:text-xs",
                  { "@max-[420px]:hidden": working() && hasContent() },
                ]}
                title="Cost at list prices, including subagents"
              >
                <span class="sr-only">Cost </span>
                {dollars(cost())}
              </span>
            )}
          </Show>
          <Show when={state().context || state().usage}>
            <ContextUsage
              session={props.session}
              class={{ "@max-[420px]:hidden": working() && hasContent() }}
              canCompact={!working() && !blocked()}
              onCompact={() => void attempt(props.session.call("prompt", { text: "/compact" }))}
            />
          </Show>
          <Show when={working()}>
            <Show when={hasContent()}>
              <Button
                variant="ghost"
                // As high as the icon buttons, or the toolbar grows once something is typed.
                class="h-7! px-2! font-normal touch:h-11!"
                title="Send after the current turn ends (Alt+Enter)"
                disabled={blocked() !== undefined}
                onClick={() => sendByButton(true)}
              >
                <span class="@max-[420px]:hidden">Queue for later</span>
                <span class="hidden @max-[420px]:inline" aria-hidden="true">
                  Queue
                </span>
              </Button>
            </Show>
            <IconButton
              icon="icon-[carbon--stop-filled-alt]"
              label="Stop"
              variant="danger"
              disabled={stopping() || props.session.host.connection.status() !== "online"}
              onClick={() => void stop(props.session)}
            />
          </Show>
          <Show
            when={!props.session.sending()}
            fallback={
              <span class="flex size-7 shrink-0 items-center justify-center text-muted touch:size-11">
                <Spinner />
              </span>
            }
          >
            <IconButton
              icon="icon-[carbon--arrow-up]"
              label={blocked() ?? (working() ? "Steer now" : "Send")}
              variant="primary"
              class="ml-1"
              disabled={!hasContent() || blocked() !== undefined}
              onClick={() => sendByButton(false)}
            />
          </Show>
        </div>
      </div>
      <BtwHistory session={props.session} open={browsingBtw()} onOpenChange={setBrowsingBtw} />
      <ModelPicker session={props.session} open={picking()} onOpenChange={setPicking} />
    </div>
  );
}
