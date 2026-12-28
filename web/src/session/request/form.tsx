import { createMemo, createStore, For, Show } from "solid-js";
import {
  type Card,
  fieldWarning,
  type Form,
  formData,
  type FieldInput,
  initialInput,
  parseForm,
  type Section,
  sectionParts,
  spansText,
} from "../../lib/form";
import { Button } from "../../ui/button";
import { createAnswering, type RequestProps } from "./answer";
import { createDraft } from "./draft";
import { FieldView } from "./form-field";
import { BlockView, Spans } from "./form-block";
import { Frame } from "./frame";

export interface FormDraft {
  /** By field index. */
  inputs: FieldInput[];
  /** Fields whose answer the user changed: only they show warnings before a submit. */
  touched: boolean[];
  attempted: boolean;
  /** By card name; a card without an answer is skipped. */
  cards: Record<string, boolean>;
}

/** The HTML form of omp's `ask` tool. */
export function FormRequest(props: RequestProps) {
  const answering = createAnswering(props);
  const html = createMemo(() => props.request.html ?? "");
  const form = createMemo<Form>(() => parseForm(html()));
  const draft = createDraft(props, () =>
    createStore<FormDraft>({ inputs: form().fields.map(initialInput), touched: [], attempted: false, cards: {} }),
  );
  const data = () => draft()[0];
  const change = (update: (draft: FormDraft) => void) =>
    draft()[1](state => {
      update(state);
    });
  const warnings = createMemo(() => form().fields.map((field, index) => fieldWarning(field, data().inputs[index]!)));
  const warned = () => data().attempted && warnings().some(Boolean);
  const answeredCards = () => form().cards.filter(card => card.name in data().cards).length;

  const submit = (element?: HTMLFormElement) => {
    // omp takes answers that break a hint, so the second submit sends them.
    if (!data().attempted && warnings().some(Boolean)) {
      change(state => void (state.attempted = true));
      element
        ?.querySelector<HTMLElement>(
          `[data-field="${warnings().findIndex(Boolean)}"] :is(input, select, textarea):not(:disabled)`,
        )
        ?.focus();
      return;
    }
    answering.send({ data: { ...formData(form(), data().inputs, data().cards) } });
  };

  const onKeyDown = (event: KeyboardEvent & { currentTarget: HTMLFormElement }) => {
    if (event.key !== "Enter" || event.isComposing || event.keyCode === 229) return;
    if (event.metaKey || event.ctrlKey) {
      event.preventDefault();
      submit(event.currentTarget);
    } else if (event.target instanceof HTMLInputElement) {
      // As in omp, Enter goes to the next question; it submits only when there is no other.
      event.preventDefault();
      if (form().fields.length === 1 && form().cards.length === 0) submit(event.currentTarget);
      else focusNext(event.currentTarget, event.target);
    }
  };

  let root: HTMLDivElement | undefined;
  return (
    <Frame
      session={props.session}
      request={props.request}
      icon="icon-[carbon--help]"
      title="omp has a question for you"
      onSubmit={() => submit(root?.closest("form") ?? undefined)}
      onKeyDown={onKeyDown}
      actions={
        <>
          <span class="min-w-0 flex-1 text-xs text-muted">
            {warned() ? (
              <span class="text-warning">Some answers do not meet the requirements. Change them or submit anyway</span>
            ) : (
              form().cards.length > 0 && `${answeredCards()}/${form().cards.length} answered, the rest are skipped`
            )}
          </span>
          <Button
            variant="ghost"
            disabled={answering.sent() !== undefined}
            onClick={() => answering.send({ cancelled: true })}
          >
            Cancel
          </Button>
          <Button type="submit" variant="primary" disabled={answering.sent() !== undefined}>
            {warned() ? "Submit anyway" : "Submit"}
          </Button>
        </>
      }
    >
      <div ref={root} class="flex min-w-0 flex-col gap-5">
        <For each={form().sections}>
          {section => (
            <SectionView
              section={section}
              form={form()}
              session={props.session}
              draft={data()}
              warnings={warnings()}
              change={change}
            />
          )}
        </For>
        <Show when={form().cards.length > 0}>
          <ul class="flex flex-col gap-2">
            <For each={form().cards}>
              {card => <CardView card={card} session={props.session} draft={data()} change={change} />}
            </For>
          </ul>
        </Show>
      </div>
    </Frame>
  );
}

function focusNext(form: HTMLFormElement, from: HTMLElement): void {
  const current = from.closest("[data-field]");
  const fields = [...form.querySelectorAll("[data-field]")];
  const next = fields[fields.indexOf(current!) + 1];
  const target = next
    ? (next.querySelector<HTMLElement>("input:checked") ??
      next.querySelector<HTMLElement>(":is(input, select, textarea):not(:disabled)"))
    : form.querySelector<HTMLElement>("button[type=submit]");
  target?.focus();
}

interface PartProps {
  session: RequestProps["session"];
  draft: FormDraft;
  change: (update: (draft: FormDraft) => void) => void;
}

function SectionView(props: PartProps & { section: Section; form: Form; warnings: (string | undefined)[] }) {
  const parts = createMemo(() => sectionParts(props.section));
  return (
    <section class="flex min-w-0 flex-col gap-3">
      <Show when={props.section.title.length > 0}>
        <h3 class="font-medium break-words whitespace-pre-wrap">
          <Spans spans={props.section.title} />
        </h3>
      </Show>
      <For each={parts()}>
        {part => {
          const { block } = part;
          if (block.kind !== "field") return <BlockView block={block} session={props.session} />;
          const index = createMemo(() => props.form.fields.indexOf(block.field));
          return (
            <FieldView
              field={block.field}
              index={index()}
              caption={part.caption}
              question={spansText(props.section.title)}
              input={props.draft.inputs[index()]!}
              warning={props.draft.attempted || props.draft.touched[index()] ? props.warnings[index()] : undefined}
              onChange={(update, touched) =>
                props.change(state => {
                  update(state.inputs[index()]!);
                  if (touched) state.touched[index()] = true;
                })
              }
            />
          );
        }}
      </For>
    </section>
  );
}

/** A yes/no question. Picking the same side again skips the card. */
function CardView(props: PartProps & { card: Card }) {
  const answer = () => props.draft.cards[props.card.name];
  const pick = (value: boolean) =>
    props.change(state => {
      if (state.cards[props.card.name] === value) delete state.cards[props.card.name];
      else state.cards[props.card.name] = value;
    });
  const side = (value: boolean) => (
    <button
      type="button"
      aria-pressed={answer() === value ? "true" : "false"}
      class={[
        "flex min-h-8 min-w-0 flex-1 items-center justify-center gap-1.5 rounded-md border px-3 py-1 font-medium break-words touch:min-h-11",
        answer() === value ? "border-accent-text bg-control-strong" : "border-line bg-bg hover:bg-control",
      ]}
      onClick={() => pick(value)}
    >
      <span
        class={[
          "size-4 shrink-0",
          value ? "icon-[carbon--checkmark]" : "icon-[carbon--close]",
          answer() === value ? "text-accent-text" : "text-muted",
        ]}
        aria-hidden="true"
      />
      {value ? props.card.yes : props.card.no}
    </button>
  );
  return (
    <li class="flex min-w-0 flex-col gap-2 rounded-lg border border-line p-3">
      <For each={props.card.blocks}>{block => <BlockView block={block} session={props.session} />}</For>
      <div class="flex gap-2">
        {side(false)}
        {side(true)}
      </div>
    </li>
  );
}
