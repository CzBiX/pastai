import { createMemo, createUniqueId, For, Match, Show, Switch } from "solid-js";
import { type ChoiceField, type Field, type FieldInput, nameText, type Span, type TextField } from "../../lib/form";
import { FIELD } from "../../ui/field";
import { Spans } from "./form-block";

interface FieldProps<F extends Field> {
  field: F;
  index: number;
  /** The text that asks the question, when the field has no label of its own. */
  caption: Span[];
  /** Names a field without any text of its own: the title of its section. */
  question: string;
  input: FieldInput;
  warning: string | undefined;
  /** `touched`: the user finished an answer, so its warning may show. */
  onChange: (update: (input: FieldInput) => void, touched: boolean) => void;
}

export function FieldView(props: FieldProps<Field>) {
  return (
    <div data-field={props.index} class="min-w-0">
      <Switch>
        <Match when={props.field.kind === "text"}>
          <TextFieldView {...(props as FieldProps<TextField>)} />
        </Match>
        <Match when={props.field.kind === "choice" && props.field.select && !props.field.multi}>
          <SelectView {...(props as FieldProps<ChoiceField>)} />
        </Match>
        <Match when={props.field.kind === "choice"}>
          <ChoiceView {...(props as FieldProps<ChoiceField>)} />
        </Match>
      </Switch>
    </div>
  );
}

function Required(props: { when: boolean }) {
  return (
    <Show when={props.when}>
      <span class="ml-1.5 text-xs font-normal whitespace-nowrap text-muted">Required</span>
    </Show>
  );
}

function Warning(props: { id: string; text: string | undefined }) {
  return (
    <Show when={props.text}>
      <p id={props.id} class="mt-1 flex items-center gap-1.5 text-xs text-warning">
        <span class="icon-[carbon--warning-alt] size-3.5 shrink-0" aria-hidden="true" />
        {props.text}
      </p>
    </Show>
  );
}

const NATIVE = new Set(["date", "datetime-local", "email", "month", "password", "tel", "time", "url", "week"]);

/** The input type to use: a plain one where the browser has none or would drop the given value. */
function inputType(field: TextField): string {
  if (!NATIVE.has(field.type)) return "text";
  const probe = document.createElement("input");
  probe.type = field.type;
  probe.value = field.value;
  return probe.type === field.type && probe.value === field.value ? field.type : "text";
}

function TextFieldView(props: FieldProps<TextField>) {
  const id = createUniqueId();
  const type = createMemo(() => inputType(props.field));
  const described = () => (props.warning ? `${id}-warning` : undefined);
  const invalid = () => (props.warning ? "true" : "false");
  const set = (text: string) => props.onChange(input => void (input.text = text), false);
  const touch = () => props.onChange(() => {}, true);
  return (
    <>
      <label for={id} class="mb-1 block break-words whitespace-pre-line">
        <Show
          when={props.field.label.length > 0 || props.caption.length > 0}
          fallback={nameText(props.field) || props.question || "Answer"}
        >
          <Spans spans={props.field.label.length > 0 ? props.field.label : props.caption} />
        </Show>
        <Required when={props.field.required} />
      </label>
      <Switch
        fallback={
          <input
            id={id}
            type={type()}
            // Not a number input: that one drops what it does not understand without a word.
            inputmode={props.field.type === "number" && (props.field.min ?? -1) >= 0 ? "decimal" : undefined}
            autocomplete="off"
            required={props.field.required}
            aria-invalid={invalid()}
            aria-describedby={described()}
            placeholder={props.field.placeholder}
            class={[
              FIELD,
              {
                "max-w-60": type() !== "text" || props.field.type === "number",
                "max-w-full": type() === "url" || type() === "email",
              },
            ]}
            value={props.input.text}
            onInput={event => set(event.currentTarget.value)}
            onChange={touch}
          />
        }
      >
        <Match when={props.field.type === "textarea"}>
          <textarea
            id={id}
            rows="3"
            required={props.field.required}
            aria-invalid={invalid()}
            aria-describedby={described()}
            placeholder={props.field.placeholder}
            class={[FIELD, "field-sizing-content max-h-72 min-h-20! resize-y"]}
            value={props.input.text}
            onInput={event => set(event.currentTarget.value)}
            onChange={touch}
          />
        </Match>
        <Match when={props.field.type === "range"}>
          <div class="flex items-center gap-3">
            <input
              id={id}
              type="range"
              min={props.field.min ?? 0}
              max={props.field.max ?? 100}
              step={props.field.step ?? 1}
              aria-invalid={invalid()}
              aria-describedby={described()}
              class="h-8 min-w-0 flex-1 touch:h-10"
              value={props.input.text}
              onInput={event => set(event.currentTarget.value)}
              onChange={touch}
            />
            <output for={id} class="min-w-12 text-right tabular-nums">
              {props.input.text || <span class="text-muted">Not selected</span>}
            </output>
          </div>
        </Match>
      </Switch>
      <Warning id={`${id}-warning`} text={props.warning} />
    </>
  );
}

function SelectView(props: FieldProps<ChoiceField>) {
  const id = createUniqueId();
  const labelled = () => props.field.label.length > 0 || props.caption.length > 0;
  return (
    <>
      <label for={id} class={["mb-1 block break-words whitespace-pre-line", { "sr-only": !labelled() }]}>
        <Show when={labelled()} fallback={props.question || "Choose"}>
          <Spans spans={props.field.label.length > 0 ? props.field.label : props.caption} />
        </Show>
        <Required when={props.field.required} />
      </label>
      <div class="relative w-fit max-w-full min-w-48">
        <select
          id={id}
          required={props.field.required}
          aria-invalid={props.warning ? "true" : "false"}
          aria-describedby={props.warning ? `${id}-warning` : undefined}
          class={[FIELD, "appearance-none pr-8"]}
          onChange={event => {
            const index = Number(event.currentTarget.value);
            props.onChange(input => void (input.checked = [index]), true);
          }}
        >
          <Show when={props.input.checked.length === 0}>
            <option value="" disabled selected>
              Choose an option
            </option>
          </Show>
          <For each={props.field.options}>
            {(option, index) => (
              <option value={index()} disabled={option.disabled} selected={props.input.checked[0] === index()}>
                {option.label.map(span => span.text).join("") || option.value}
              </option>
            )}
          </For>
        </select>
        <span
          class="pointer-events-none absolute top-1/2 right-2.5 icon-[carbon--chevron-down] size-4 -translate-y-1/2 text-muted"
          aria-hidden="true"
        />
      </div>
      <Warning id={`${id}-warning`} text={props.warning} />
    </>
  );
}

const ROW = "flex gap-2 rounded-md px-2 touch:min-h-10";
const MARK = "mt-[3px] size-3.5 shrink-0 touch:size-4 touch:mt-0.5";

/** Radios, checkboxes, or a multiple select shown as checkboxes. */
function ChoiceView(props: FieldProps<ChoiceField>) {
  const id = createUniqueId();
  const type = () => (props.field.multi ? "checkbox" : "radio");
  const labelled = () => props.field.label.length > 0 || props.caption.length > 0;
  const invalid = () => (props.warning ? "true" : "false");
  const described = () => (props.warning ? `${id}-warning` : undefined);
  const pick = (index: number, on: boolean) =>
    props.onChange(input => {
      if (!props.field.multi) {
        input.checked = [index];
        input.other = false;
      } else if (on) input.checked.push(index);
      else input.checked = input.checked.filter(other => other !== index);
    }, true);
  const pickOther = (on: boolean) =>
    props.onChange(input => {
      input.other = on;
      if (on && !props.field.multi) input.checked = [];
    }, false);
  let otherText!: HTMLInputElement;
  return (
    <fieldset class="min-w-0" aria-describedby={described()}>
      <legend class={["mb-1 break-words whitespace-pre-line", { "sr-only": !labelled() }]}>
        <Show when={labelled()} fallback={props.question || "Choose"}>
          <Spans spans={props.field.label.length > 0 ? props.field.label : props.caption} />
        </Show>
        <Show when={labelled()}>
          <Required when={props.field.required} />
        </Show>
      </legend>
      <Show when={!labelled() && props.field.required}>
        <p class="-ml-1.5 mb-1">
          <Required when />
        </p>
      </Show>
      <div class="-mx-2 flex flex-col">
        <For each={props.field.options}>
          {(option, index) => (
            <label
              class={[
                ROW,
                "items-start py-1.5 touch:py-2.5",
                option.disabled ? "opacity-50" : "cursor-pointer hover:bg-hover",
              ]}
            >
              <input
                type={type()}
                name={id}
                class={MARK}
                disabled={option.disabled}
                aria-invalid={invalid()}
                checked={props.input.checked.includes(index())}
                onChange={event => pick(index(), event.currentTarget.checked)}
              />
              <span class="min-w-0 flex-1 break-words whitespace-pre-line">
                <Spans spans={option.label} />
              </span>
            </label>
          )}
        </For>
        <Show when={props.field.other}>
          <div class={[ROW, "items-center py-0.5 touch:py-0"]}>
            <label class="flex shrink-0 cursor-pointer items-center gap-2 self-stretch">
              <input
                type={type()}
                name={id}
                class="size-3.5 shrink-0 touch:size-4"
                checked={props.input.other}
                onChange={event => {
                  pickOther(event.currentTarget.checked);
                  if (event.currentTarget.checked) otherText.focus();
                }}
              />
              Other
            </label>
            <input
              ref={otherText}
              type="text"
              aria-label="Other answer"
              aria-invalid={invalid()}
              placeholder="Write your own"
              autocomplete="off"
              class={[FIELD, "flex-1"]}
              value={props.input.text}
              onInput={event => {
                const text = event.currentTarget.value;
                props.onChange(input => {
                  input.text = text;
                  if (!text || input.other) return;
                  input.other = true;
                  if (!props.field.multi) input.checked = [];
                }, false);
              }}
              onChange={() => props.onChange(() => {}, true)}
            />
          </div>
        </Show>
      </div>
      <Warning id={`${id}-warning`} text={props.warning} />
    </fieldset>
  );
}
