import { createEffect, createMemo, createSignal, createUniqueId, For, onSettled, Show } from "solid-js";
import type { ModelProvider, ModelRow, ModelsResult } from "../../protocol.gen";
import type { Session } from "../../state/host";
import { attempt } from "../../state/toast";
import { isTouch } from "../../state/ui";
import { Button } from "../../ui/button";
import { Sheet } from "../../ui/sheet";
import { Spinner } from "../../ui/spinner";
import { ThinkingLevels } from "./thinking-level";

interface PickerProps {
  session: Session;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

const number = new Intl.NumberFormat();
const compact = new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 1 });
const price = new Intl.NumberFormat(undefined, { maximumSignificantDigits: 3 });

/** omp's model picker: recent models first, filters by provider and capability; `@` in the search lists the roles.
 * It stays open after a choice, for the thinking level of the new model; choosing the current model closes it. */
export function ModelPicker(props: PickerProps) {
  return (
    <Sheet
      open={props.open}
      onOpenChange={props.onOpenChange}
      title="Model and thinking level"
      class="h-[600px] w-[720px]!"
    >
      <Picker session={props.session} onDone={() => props.onOpenChange(false)} />
    </Sheet>
  );
}

function Picker(props: { session: Session; onDone: () => void }) {
  const id = createUniqueId();
  const [query, setQuery] = createSignal("");
  const [provider, setProvider] = createSignal("");
  const [reasoning, setReasoning] = createSignal(false);
  const [images, setImages] = createSignal(false);
  const [result, setResult] = createSignal<ModelsResult>();
  const [error, setError] = createSignal<string>();
  const [loading, setLoading] = createSignal(true);
  const [choosing, setChoosing] = createSignal<ModelRow>();
  /** Chosen from this result, which still marks the model before it. */
  const [chosen, setChosen] = createSignal<ModelRow | undefined>(() => (result(), undefined));
  const isCurrent = (row: ModelRow) => (chosen() ? row === chosen() : row.current === true);
  const [active, setActive] = createSignal(() => (result(), 0));
  let root!: HTMLDivElement;
  let input!: HTMLInputElement;
  let list: HTMLDivElement | undefined;
  let asked = 0;
  let searched = "";

  const params = createMemo(() => ({
    query: query().trim(),
    provider: provider(),
    reasoning: reasoning(),
    images: images(),
  }));
  /** The roles are a short list of their own, without filters. */
  const roles = () => params().query.startsWith("@");
  const filtered = () => !roles() && (provider() !== "" || reasoning() || images());
  const clearFilters = () => {
    setProvider("");
    setReasoning(false);
    setImages(false);
    // The button that had the focus goes.
    if (!isTouch()) input.focus();
  };

  const load = async (search: ReturnType<typeof params>) => {
    const ask = ++asked;
    setLoading(true);
    try {
      const answer = await props.session.call<ModelsResult>("models", search);
      if (ask !== asked) return;
      setResult(answer);
      setError(undefined);
    } catch (failure) {
      if (ask !== asked) return;
      setError((failure as Error).message);
    }
    setLoading(false);
  };
  createEffect(
    () => params(),
    search => {
      // Only typing waits for more.
      const typing = search.query !== "" && search.query !== searched;
      searched = search.query;
      const timer = setTimeout(() => void load(search), typing ? 200 : 0);
      return () => {
        clearTimeout(timer);
        asked++;
      };
    },
  );
  // On a phone the keyboard would cover the list. The sheet leaves a focus inside it alone.
  onSettled(() => (isTouch() ? root : input).focus());

  const choose = async (row: ModelRow) => {
    if (choosing()) return;
    const close = isCurrent(row);
    setChoosing(row);
    const done = await attempt(
      props.session.call<object>("setModel", { provider: row.provider, modelId: row.id, role: row.role }),
    );
    setChoosing(undefined);
    if (!done) return;
    if (close) props.onDone();
    else setChosen(row);
  };

  const rows = () => result()?.rows ?? [];
  const groups = createMemo(() => {
    const recent = result()?.recent ?? 0;
    return [
      { label: "Recent", from: 0, rows: rows().slice(0, recent) },
      {
        label: rows()[0]?.role ? "Roles" : recent > 0 ? (searched ? "Matches" : "All") : "Models",
        from: recent,
        rows: rows().slice(recent),
      },
    ].filter(group => group.rows.length > 0);
  });
  createEffect(
    // A new list starts at its top, also when its first row was active before.
    () => [active(), result()] as const,
    ([at]) => {
      list?.querySelector(`[data-index="${at}"]`)?.scrollIntoView({ block: "nearest" });
    },
  );

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.isComposing || event.keyCode === 229) return;
    const count = rows().length;
    if (count === 0) return;
    if (event.key === "ArrowDown") setActive(at => (at + 1) % count);
    else if (event.key === "ArrowUp") setActive(at => (at + count - 1) % count);
    else if (event.key === "Enter") void choose(rows()[active()]!);
    else return;
    event.preventDefault();
  };

  return (
    <div
      ref={el => (root = el)}
      tabindex="-1"
      class="outline-none max-sm:min-h-[60dvh] sm:grid sm:h-full sm:grid-cols-[11rem_minmax(0,1fr)] sm:grid-rows-[auto_auto_minmax(0,1fr)_auto] sm:gap-x-3"
    >
      {/* Stays above the list on a phone, where the whole sheet scrolls. */}
      <div class="max-sm:sticky max-sm:top-0 max-sm:z-10 max-sm:bg-raised max-sm:pb-1 sm:contents">
        <div class="relative sm:col-span-2 sm:mb-2">
          <span
            class="absolute top-1/2 left-2.5 icon-[carbon--search] size-4 -translate-y-1/2 text-muted"
            aria-hidden="true"
          />
          <input
            ref={el => (input = el)}
            type="text"
            role="combobox"
            aria-label="Search models"
            aria-expanded="true"
            aria-autocomplete="list"
            aria-controls={id}
            aria-activedescendant={rows().length > 0 ? `${id}-${active()}` : undefined}
            autocomplete="off"
            autocapitalize="off"
            spellcheck="false"
            placeholder="Search models, @ for roles"
            class="h-9 w-full rounded-md border border-line bg-bg pr-9 pl-8 placeholder:text-muted touch:h-9"
            value={query()}
            onInput={event => setQuery(event.currentTarget.value)}
            onKeyDown={onKeyDown}
          />
          <Show when={loading()}>
            <span class="absolute top-1/2 right-2.5 flex -translate-y-1/2 text-muted">
              <Spinner />
            </span>
          </Show>
        </div>
        <Providers providers={result()?.providers ?? []} value={provider()} disabled={roles()} onChange={setProvider} />
        <div class="flex items-center gap-1.5 max-sm:pt-1.5" role="group" aria-label="Capabilities">
          <Toggle icon="icon-[carbon--idea]" on={reasoning()} disabled={roles()} onChange={setReasoning}>
            Reasoning
          </Toggle>
          <Toggle icon="icon-[carbon--image]" on={images()} disabled={roles()} onChange={setImages}>
            Image input
          </Toggle>
        </div>
      </div>
      <div class="sm:min-h-0 sm:overflow-y-auto">
        <Show when={error()}>
          {message => (
            <div class="flex flex-col items-center gap-3 py-8 text-center text-muted">
              <p>{message()}</p>
              <Button onClick={() => void load(params())}>Retry</Button>
            </div>
          )}
        </Show>
        <Show when={!error() && result()}>
          <Show
            when={rows().length > 0}
            fallback={
              <div class="flex flex-col items-center gap-3 py-8 text-center text-muted">
                <p>No matching models</p>
                <Show when={filtered()}>
                  <Button onClick={clearFilters}>Clear filters</Button>
                </Show>
              </div>
            }
          >
            <div ref={el => (list = el)} id={id} role="listbox" aria-label="Models" class="max-sm:-mx-2">
              <For each={groups()} keyed={group => group.label}>
                {group => (
                  <div role="group" aria-label={group().label}>
                    <p class="px-2 pt-2 pb-1 text-xs text-muted" aria-hidden="true">
                      {group().label}
                    </p>
                    <For each={group().rows}>
                      {(row, index) => (
                        <Row
                          id={id}
                          row={row}
                          index={group().from + index()}
                          active={active() === group().from + index()}
                          current={isCurrent(row)}
                          busy={choosing() === row}
                          onChoose={() => void choose(row)}
                        />
                      )}
                    </For>
                  </div>
                )}
              </For>
            </div>
            <Show when={result()!.total > rows().length}>
              <p class="py-3 text-center text-xs text-muted">
                {result()!.total - rows().length} more, type a name to narrow the list
              </p>
            </Show>
          </Show>
        </Show>
      </div>
      {/* The negative margin and offset cover the padding of the sheet, where the list would show. */}
      <ThinkingLevels
        session={props.session}
        class="max-sm:sticky max-sm:-bottom-4 max-sm:z-10 max-sm:-mb-4 max-sm:bg-raised max-sm:py-2 sm:col-span-2 sm:mt-2 sm:flex sm:min-w-0 sm:items-center sm:gap-3 sm:border-t sm:border-line sm:pt-2"
      />
    </div>
  );
}

/** One provider or all of them: a list beside the models, on a phone a row that scrolls. */
function Providers(props: {
  providers: ModelProvider[];
  value: string;
  disabled: boolean;
  onChange: (id: string) => void;
}) {
  const options = () => [
    { id: "", label: "All", count: props.providers.reduce((sum, provider) => sum + provider.count, 0) },
    ...props.providers.map(provider => ({ ...provider, label: provider.id })),
  ];
  const onKeyDown = (event: KeyboardEvent & { currentTarget: HTMLElement }) => {
    const count = options().length;
    const at = options().findIndex(option => option.id === props.value);
    let next: number;
    if (event.key === "ArrowDown" || event.key === "ArrowRight") next = (at + 1) % count;
    else if (event.key === "ArrowUp" || event.key === "ArrowLeft") next = (at + count - 1) % count;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = count - 1;
    else return;
    event.preventDefault();
    props.onChange(options()[next]!.id);
    (event.currentTarget.children[next] as HTMLElement).focus();
  };
  return (
    <div
      role="radiogroup"
      aria-label="Provider"
      class="flex gap-1.5 overflow-x-auto overscroll-x-contain max-sm:-mx-4 max-sm:scrollbar-none max-sm:px-4 max-sm:pt-1.5 sm:row-span-2 sm:min-h-0 sm:flex-col sm:gap-0.5 sm:overflow-x-hidden"
      onKeyDown={onKeyDown}
    >
      <For each={options()} keyed={option => option.id}>
        {option => (
          <button
            type="button"
            role="radio"
            aria-checked={option().id === props.value ? "true" : "false"}
            tabindex={option().id === props.value ? 0 : -1}
            disabled={props.disabled}
            title={option().label}
            // The search keeps the focus, for the arrow keys and more typing.
            onMouseDown={event => event.preventDefault()}
            onClick={() => props.onChange(option().id)}
            class={[
              "flex h-8 shrink-0 items-center gap-2 rounded-md px-2.5 text-left -outline-offset-2 disabled:opacity-50 touch:h-9",
              option().id === props.value ? "bg-control-strong font-medium" : "max-sm:bg-control hover:bg-hover",
            ]}
          >
            <span class="min-w-0 flex-1 truncate">{option().label}</span>
            <Show when={!props.disabled}>
              <span class="shrink-0 text-xs font-normal text-muted tabular-nums">{number.format(option().count)}</span>
            </Show>
          </button>
        )}
      </For>
    </div>
  );
}

function Toggle(props: {
  icon: string;
  on: boolean;
  disabled: boolean;
  onChange: (on: boolean) => void;
  children: string;
}) {
  return (
    <button
      type="button"
      aria-pressed={props.on ? "true" : "false"}
      disabled={props.disabled}
      onMouseDown={event => event.preventDefault()}
      onClick={() => props.onChange(!props.on)}
      class={[
        "flex h-8 shrink-0 items-center gap-1.5 rounded-md border px-2.5 hover:bg-hover disabled:opacity-50 touch:h-9",
        props.on ? "border-accent-text text-accent-text" : "border-line text-muted hover:text-fg",
      ]}
    >
      <span class={["size-4 shrink-0", props.icon]} aria-hidden="true" />
      {props.children}
    </button>
  );
}

function Row(props: {
  id: string;
  row: ModelRow;
  index: number;
  active: boolean;
  current: boolean;
  busy: boolean;
  onChoose: () => void;
}) {
  const badges = () => (props.row.role ? [props.row.role] : (props.row.roles ?? []));
  const facts = () => {
    const { intelligence, window, price: cost } = props.row;
    return [
      ...(intelligence ? [{ text: `Int ${intelligence}`, title: `Intelligence ${intelligence}` }] : []),
      ...(window ? [{ text: compact.format(window), title: `${number.format(window)} tokens of context` }] : []),
      ...(cost
        ? [
            {
              text: `$${price.format(cost.input)}/${price.format(cost.output)}`,
              title: `$${price.format(cost.input)} in, $${price.format(cost.output)} out per million tokens`,
            },
          ]
        : []),
    ];
  };
  return (
    <div
      id={`${props.id}-${props.index}`}
      data-index={props.index}
      role="option"
      aria-selected={props.current ? "true" : "false"}
      class={[
        "flex cursor-default scroll-mt-8 max-sm:scroll-mt-48 max-sm:scroll-mb-20 items-center gap-2 rounded-md px-2 py-1.5 select-none hover:bg-hover touch:min-h-9",
        { "can-hover:bg-hover": props.active },
      ]}
      onClick={() => props.onChoose()}
    >
      <span class="min-w-0 flex-1">
        {/* The check sits with the name, so the facts keep the right edge of the row in every state. */}
        <span class="flex min-w-0 items-center gap-2">
          <span class="flex min-w-0 flex-1 flex-wrap items-center gap-x-1.5 gap-y-0.5">
            <span class="max-w-full truncate">{props.row.name}</span>
            <For each={badges()}>
              {badge => <span class="shrink-0 rounded-sm bg-control-strong px-1 text-xs">{badge}</span>}
            </For>
          </span>
          <Show
            when={props.busy}
            fallback={
              <Show when={props.current}>
                <span class="icon-[carbon--checkmark] size-4 shrink-0 text-accent-text" aria-hidden="true" />
              </Show>
            }
          >
            <Spinner />
          </Show>
        </span>
        <span class="flex items-baseline gap-3 text-xs text-muted">
          <span class="min-w-0 flex-1 truncate">
            {props.row.provider}/{props.row.id}
          </span>
          <span
            class="shrink-0 tabular-nums"
            title={facts()
              .map(fact => fact.title)
              .join(" · ")}
          >
            {facts()
              .map(fact => fact.text)
              .join(" · ")}
          </span>
        </span>
      </span>
      <Show when={props.row.overContext}>
        <span class="flex shrink-0 items-center gap-1 text-xs text-warning">
          <span class="icon-[carbon--warning-alt] size-4" aria-hidden="true" />
          Conversation exceeds context
        </span>
      </Show>
    </div>
  );
}
