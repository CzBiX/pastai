import { createMemo, For, onSettled, Show } from "solid-js";
import { isTouch } from "../../state/ui";
import { Button } from "../../ui/button";
import { Spinner } from "../../ui/spinner";
import { createAnswering, type RequestProps } from "./answer";
import { Context, Frame, splitQuestion } from "./frame";

/**
 * One of several options. omp's own semantics: every pick is an answer by its
 * label. With checkboxes a pick toggles, and omp asks again until the action
 * after the choices is picked.
 */
export function SelectRequest(props: RequestProps) {
  const answering = createAnswering(props);
  const text = createMemo(() => splitQuestion(props.request.title ?? ""));
  const options = () => props.request.options ?? [];
  const marker = () => props.request.marker;
  const choices = () => (marker() ? options().filter(option => option.marked) : options());
  const actions = () => (marker() ? options().filter(option => !option.marked) : []);
  const initial = () => props.request.initial ?? 0;
  const sentValue = () => {
    const sent = answering.sent();
    return sent && "value" in sent ? sent.value : undefined;
  };
  const isOn = (index: number) => {
    const option = choices()[index]!;
    if (marker() === "radio") return sentValue() === undefined ? index === initial() : sentValue() === option.label;
    return (option.checked === true) !== (sentValue() === option.label);
  };
  const icon = (index: number) => {
    if (marker() === "radio")
      return isOn(index) ? "icon-[carbon--radio-button-checked]" : "icon-[carbon--radio-button]";
    return isOn(index) ? "icon-[carbon--checkbox-checked-filled]" : "icon-[carbon--checkbox]";
  };

  let list!: HTMLUListElement;
  // Each toggle brings a new request; go on where the keyboard was.
  onSettled(() => {
    if (!isTouch() && marker() === "checkbox" && document.activeElement === document.body) {
      list.querySelectorAll("button")[initial()]?.focus({ preventScroll: true });
    }
  });

  return (
    <Frame
      session={props.session}
      request={props.request}
      icon="icon-[carbon--help]"
      title={text().question}
      actions={
        <>
          <Button
            variant="ghost"
            disabled={answering.sent() !== undefined}
            onClick={() => answering.send({ cancelled: true })}
          >
            Cancel
          </Button>
          <For each={actions()} keyed={option => option.label}>
            {(option, index) => (
              <Button
                variant={index() === 0 ? "primary" : "secondary"}
                title={option().description}
                disabled={answering.sent() !== undefined}
                onClick={() => answering.send({ value: option().label })}
              >
                {option().label}
              </Button>
            )}
          </For>
        </>
      }
    >
      <Context text={text().context} />
      <ul ref={list} class="-mx-1 flex flex-col gap-0.5">
        <For each={choices()} keyed={false}>
          {(option, index) => (
            <li>
              <button
                type="button"
                role={marker() === "checkbox" ? "checkbox" : undefined}
                aria-checked={marker() === "checkbox" ? (isOn(index) ? "true" : "false") : undefined}
                aria-current={marker() === "radio" && isOn(index) ? "true" : undefined}
                disabled={answering.sent() !== undefined}
                class={[
                  "flex w-full items-start gap-2 rounded-md px-2 py-1.5 text-left hover:bg-control active:bg-control-strong touch:min-h-11 touch:py-3",
                  { "bg-control": marker() === undefined && initial() > 0 && index === initial() },
                ]}
                onClick={() => answering.send({ value: option().label })}
              >
                <Show when={marker()}>
                  <span
                    class={["mt-0.5 size-4 shrink-0", icon(index), isOn(index) ? "text-accent-text" : "text-muted"]}
                    aria-hidden="true"
                  />
                </Show>
                <span class="min-w-0 flex-1 break-words">
                  {option().label}
                  <Show when={option().description}>
                    <span class="block text-xs text-muted">{option().description}</span>
                  </Show>
                </span>
                <Show
                  when={sentValue() === option().label}
                  fallback={
                    <Show when={!marker()}>
                      <span class="mt-0.5 icon-[carbon--chevron-right] size-4 shrink-0 text-muted" aria-hidden="true" />
                    </Show>
                  }
                >
                  <Spinner class="mt-0.5 shrink-0" />
                </Show>
              </button>
            </li>
          )}
        </For>
      </ul>
    </Frame>
  );
}
