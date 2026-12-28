import { createMemo, createSignal, createUniqueId, onSettled, Show } from "solid-js";
import { isTouch } from "../../state/ui";
import { Button, IconButton } from "../../ui/button";
import { createAnswering, type RequestProps } from "./answer";
import { createDraft } from "./draft";
import { FIELD } from "../../ui/field";
import { Context, Frame, splitQuestion } from "./frame";

export function ConfirmRequest(props: RequestProps) {
  const answering = createAnswering(props);
  const busy = () => answering.sent() !== undefined;
  return (
    <Frame
      session={props.session}
      request={props.request}
      icon="icon-[carbon--help]"
      title={props.request.title}
      actions={
        <>
          <Button
            class="min-w-20 border border-line max-sm:flex-1"
            disabled={busy()}
            onClick={() => answering.send({ confirmed: false })}
          >
            No
          </Button>
          <Button
            class="min-w-20 max-sm:flex-1"
            variant="primary"
            disabled={busy()}
            onClick={() => answering.send({ confirmed: true })}
          >
            Yes
          </Button>
        </>
      }
    >
      <Context text={props.request.message} />
    </Frame>
  );
}

/** A line of text (`input`) or a longer one (`editor`). */
export function TextRequest(props: RequestProps) {
  const id = createUniqueId();
  const answering = createAnswering(props);
  const draft = createDraft(props, () => createSignal(props.request.prefill ?? ""));
  const text = () => draft()[0]();
  const setText = (value: string) => draft()[1](value);
  const title = createMemo(() => splitQuestion(props.request.title ?? ""));
  const [revealed, setRevealed] = createSignal(false);
  const multiline = () => props.request.kind === "editor";
  const busy = () => answering.sent() !== undefined;
  const submit = () => answering.send({ value: text() });

  let field: HTMLInputElement | HTMLTextAreaElement | undefined;
  // Take the focus only when nobody types elsewhere; on a phone the keyboard would cover the question.
  onSettled(() => {
    if (!isTouch() && document.activeElement === document.body) field?.focus({ preventScroll: true });
  });

  return (
    <Frame
      session={props.session}
      request={props.request}
      icon="icon-[carbon--edit]"
      title={<label for={id}>{title().question}</label>}
      onSubmit={submit}
      onKeyDown={event => {
        if (multiline() && event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
          event.preventDefault();
          submit();
        }
      }}
      actions={
        <>
          <Button variant="ghost" disabled={busy()} onClick={() => answering.send({ cancelled: true })}>
            Cancel
          </Button>
          <Button
            type="submit"
            variant="primary"
            disabled={busy()}
            title={multiline() ? "Submit (Ctrl/⌘ + Enter)" : undefined}
          >
            Submit
          </Button>
        </>
      }
    >
      <Context text={title().context} />
      <Show
        when={multiline()}
        fallback={
          <div class="flex items-center gap-1">
            <input
              ref={element => (field = element)}
              id={id}
              type={props.request.secret && !revealed() ? "password" : "text"}
              autocomplete="off"
              autocapitalize="off"
              spellcheck={props.request.secret ? "false" : undefined}
              placeholder={props.request.placeholder}
              class={FIELD}
              value={text()}
              onInput={event => setText(event.currentTarget.value)}
            />
            <Show when={props.request.secret}>
              <IconButton
                icon={revealed() ? "icon-[carbon--view-off]" : "icon-[carbon--view]"}
                label={revealed() ? "Hide" : "Show"}
                onClick={() => setRevealed(!revealed())}
              />
            </Show>
          </div>
        }
      >
        <textarea
          ref={element => (field = element)}
          id={id}
          rows="5"
          placeholder={props.request.placeholder}
          class={[FIELD, "field-sizing-content max-h-80 min-h-28! resize-y"]}
          value={text()}
          onInput={event => setText(event.currentTarget.value)}
        />
      </Show>
    </Frame>
  );
}
