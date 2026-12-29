import { createMemo, createStore, createUniqueId, flush, For, Show } from "solid-js";
import {
  type Card,
  fieldWarning,
  type Form,
  formData,
  formQuestions,
  type FieldInput,
  initialInput,
  isAnswered,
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
import { FormTabs, panelId, tabId } from "./form-tabs";
import { Frame } from "./frame";

export interface FormDraft {
  /** By field index. */
  inputs: FieldInput[];
  /** Fields whose answer the user changed: only they show warnings before a submit. */
  touched: boolean[];
  attempted: boolean;
  /** By card name; a card without an answer is skipped. */
  cards: Record<string, boolean>;
  /** The question shown, by index. */
  question: number;
}

/** Where the focus goes in a question or field: its answer, or else its first control. */
const focusTarget = (element: Element): HTMLElement | null =>
  element.querySelector<HTMLElement>("input:checked") ??
  element.querySelector<HTMLElement>(":is(input, select, textarea, [aria-pressed]):not(:disabled)");

/** The HTML form of omp's `ask` tool. */
export function FormRequest(props: RequestProps) {
  const answering = createAnswering(props);
  const html = createMemo(() => props.request.html ?? "");
  const form = createMemo<Form>(() => parseForm(html()));
  const layout = createMemo(() => formQuestions(form()));
  const questions = () => layout().questions;
  const tabbed = () => questions().length > 1;
  const draft = createDraft(props, () =>
    createStore<FormDraft>({
      inputs: form().fields.map(initialInput),
      touched: [],
      attempted: false,
      cards: {},
      question: 0,
    }),
  );
  const data = () => draft()[0];
  const change = (update: (draft: FormDraft) => void) =>
    draft()[1](state => {
      update(state);
    });
  const warnings = createMemo(() => form().fields.map((field, index) => fieldWarning(field, data().inputs[index]!)));
  const shownWarnings = createMemo(() =>
    warnings().map((warning, index) => (data().attempted || data().touched[index] ? warning : undefined)),
  );
  const warned = () => data().attempted && warnings().some(Boolean);
  const answered = createMemo(() =>
    questions().map(question => isAnswered(form(), question, data().inputs, data().cards)),
  );
  const progress = () => {
    if (!tabbed() && form().cards.length === 0) return undefined;
    const count = `${answered().filter(Boolean).length}/${questions().length} answered`;
    return form().fields.length === 0 ? `${count}, the rest are skipped` : count;
  };

  const id = createUniqueId();
  let root!: HTMLDivElement;

  /** Shows a question from its start. */
  const show = (index: number) => {
    change(state => void (state.question = index));
    flush();
    root.querySelector("[role=tablist]")?.scrollIntoView({ block: "nearest" });
  };
  const next = () => {
    const index = data().question + 1;
    show(index);
    const panel = document.getElementById(panelId(id, index));
    if (panel) focusTarget(panel)?.focus({ preventScroll: true });
  };
  /** Goes to a field, in whichever question it is; false when it takes no input. */
  const enter = (field: number): boolean => {
    const element = root.querySelector(`[data-field="${field}"]`);
    const target = element && focusTarget(element);
    if (!target) return false;
    const question = questions().findIndex(({ fields }) => fields.includes(field));
    const moved = question !== data().question;
    if (moved) show(question);
    target.focus({ preventScroll: moved && questions()[question]!.fields[0] === field });
    return true;
  };

  const submit = () => {
    // omp takes answers that break a hint, so the second submit sends them.
    if (!data().attempted && warnings().some(Boolean)) {
      const first = warnings().findIndex(Boolean);
      change(state => void (state.attempted = true));
      enter(first);
      return;
    }
    answering.send({ data: { ...formData(form(), data().inputs, data().cards) } });
  };

  const onKeyDown = (event: KeyboardEvent & { currentTarget: HTMLFormElement }) => {
    if (event.key !== "Enter" || event.isComposing || event.keyCode === 229) return;
    if (event.metaKey || event.ctrlKey) {
      event.preventDefault();
      submit();
    } else if (event.target instanceof HTMLInputElement) {
      // As in omp, Enter goes to the next field; it submits only when there is no other.
      event.preventDefault();
      const count = form().fields.length;
      if (count === 1 && form().cards.length === 0) {
        submit();
        return;
      }
      let field = Number(event.target.closest<HTMLElement>("[data-field]")?.dataset.field) + 1;
      while (field < count && !enter(field)) field++;
      if (field >= count) event.currentTarget.querySelector<HTMLElement>("button[type=submit]")?.focus();
    }
  };

  /** As in omp, an answered card makes way for the next one. */
  const afterCard = (value: boolean) => {
    const index = data().question + 1;
    if (index >= questions().length) return;
    show(index);
    document
      .getElementById(panelId(id, index))
      ?.querySelectorAll<HTMLElement>("[aria-pressed]")
      [value ? 1 : 0]?.focus({ preventScroll: true });
  };

  const last = () => data().question >= questions().length - 1;

  const sections = (list: readonly Section[]) => (
    <For each={list}>
      {section => (
        <SectionView
          section={section}
          form={form()}
          session={props.session}
          draft={data()}
          warnings={shownWarnings()}
          change={change}
        />
      )}
    </For>
  );
  return (
    <Frame
      session={props.session}
      request={props.request}
      icon="icon-[carbon--help]"
      title="omp has a question for you"
      onSubmit={submit}
      onKeyDown={onKeyDown}
      actions={
        <>
          <span class={["min-w-0 flex-1 text-xs text-muted", { "max-sm:basis-full": warned() }]}>
            {warned() ? (
              <span class="text-warning">Some answers do not meet the requirements. Change them or submit anyway</span>
            ) : (
              progress()
            )}
          </span>
          <Button
            variant="ghost"
            disabled={answering.sent() !== undefined}
            onClick={() => answering.send({ cancelled: true })}
          >
            Cancel
          </Button>
          {/* Stays in place on the last question, so that a fast second click never hits another button. */}
          <Show when={tabbed()}>
            <Button
              variant={last() ? "secondary" : "primary"}
              disabled={last() || answering.sent() !== undefined}
              onClick={next}
            >
              Next
            </Button>
          </Show>
          <Button
            type="submit"
            variant={tabbed() && !last() ? "secondary" : "primary"}
            disabled={answering.sent() !== undefined}
          >
            {warned() ? "Submit anyway" : "Submit"}
          </Button>
        </>
      }
    >
      <div ref={root} class="flex min-w-0 flex-col gap-4">
        {sections(layout().intro)}
        <Show when={tabbed()}>
          <FormTabs
            id={id}
            tabs={questions().map((question, index) => ({
              label: question.label || `Question ${index + 1}`,
              state: question.fields.some(field => shownWarnings()[field])
                ? "warning"
                : answered()[index]
                  ? "answered"
                  : "open",
            }))}
            active={data().question}
            onShow={show}
          />
        </Show>
        <For each={questions()}>
          {(question, index) => (
            <div
              id={panelId(id, index())}
              role={tabbed() ? "tabpanel" : undefined}
              aria-labelledby={tabbed() ? tabId(id, index()) : undefined}
              hidden={index() !== data().question}
              class="flex min-w-0 flex-col gap-4"
            >
              {sections(question.sections)}
              <Show when={question.card}>
                {card => (
                  <CardView
                    card={card()}
                    session={props.session}
                    draft={data()}
                    change={change}
                    onAnswered={afterCard}
                  />
                )}
              </Show>
            </div>
          )}
        </For>
      </div>
    </Frame>
  );
}

interface PartProps {
  session: RequestProps["session"];
  draft: FormDraft;
  change: (update: (draft: FormDraft) => void) => void;
}

function SectionView(props: PartProps & { section: Section; form: Form; warnings: readonly (string | undefined)[] }) {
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
              warning={props.warnings[index()]}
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
function CardView(props: PartProps & { card: Card; onAnswered: (value: boolean) => void }) {
  const answer = () => props.draft.cards[props.card.name];
  const pick = (value: boolean) => {
    const cleared = answer() === value;
    props.change(state => {
      if (cleared) delete state.cards[props.card.name];
      else state.cards[props.card.name] = value;
    });
    if (!cleared) props.onAnswered(value);
  };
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
    <div class="flex min-w-0 flex-col gap-2 rounded-lg border border-line p-3">
      <For each={props.card.blocks}>{block => <BlockView block={block} session={props.session} />}</For>
      <div class="flex gap-2">
        {side(false)}
        {side(true)}
      </div>
    </div>
  );
}
