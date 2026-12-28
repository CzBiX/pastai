import { createEffect, createMemo, createSignal, createUniqueId, For, onSettled, Show } from "solid-js";
import type { ModelRow, ModelsResult } from "../../protocol.gen";
import type { Session } from "../../state/host";
import { attempt } from "../../state/toast";
import { isTouch } from "../../state/ui";
import { Button } from "../../ui/button";
import { Sheet } from "../../ui/sheet";
import { Spinner } from "../../ui/spinner";

interface PickerProps {
  session: Session;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/** omp's model picker: recent models first; `@` in the search lists the roles. */
export function ModelPicker(props: PickerProps) {
  return (
    <Sheet open={props.open} onOpenChange={props.onOpenChange} title="Choose model" class="h-[560px]">
      <Picker session={props.session} onDone={() => props.onOpenChange(false)} />
    </Sheet>
  );
}

function Picker(props: { session: Session; onDone: () => void }) {
  const id = createUniqueId();
  const [query, setQuery] = createSignal("");
  const [result, setResult] = createSignal<ModelsResult>();
  const [error, setError] = createSignal<string>();
  const [loading, setLoading] = createSignal(true);
  const [choosing, setChoosing] = createSignal<ModelRow>();
  const [active, setActive] = createSignal(() => (result(), 0));
  let root!: HTMLDivElement;
  let input!: HTMLInputElement;
  let list: HTMLDivElement | undefined;
  let asked = 0;

  const load = async (search: string) => {
    const ask = ++asked;
    setLoading(true);
    try {
      const answer = await props.session.call<ModelsResult>("models", { query: search });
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
    () => query().trim(),
    search => {
      const timer = setTimeout(() => void load(search), search ? 200 : 0);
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
    setChoosing(row);
    const done = await attempt(
      props.session.call<object>("setModel", { provider: row.provider, modelId: row.id, role: row.role }),
    );
    setChoosing(undefined);
    if (done) props.onDone();
  };

  const rows = () => result()?.rows ?? [];
  const groups = createMemo(() => {
    const recent = result()?.recent ?? 0;
    return [
      { label: "Recent", from: 0, rows: rows().slice(0, recent) },
      {
        label: recent > 0 ? "All models" : rows()[0]?.role ? "Roles" : "Models",
        from: recent,
        rows: rows().slice(recent),
      },
    ].filter(group => group.rows.length > 0);
  });
  createEffect(
    () => active(),
    at => {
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
    <div ref={el => (root = el)} tabindex="-1" class="outline-none max-sm:min-h-[60dvh]">
      <div class="sticky top-0 z-10 bg-raised pb-2">
        <div class="relative">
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
            class="h-9 w-full rounded-md border border-line bg-bg pr-9 pl-8 placeholder:text-muted touch:h-11"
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
      </div>
      <Show when={error()}>
        {message => (
          <div class="flex flex-col items-center gap-3 py-8 text-center text-muted">
            <p>{message()}</p>
            <Button onClick={() => void load(query().trim())}>Retry</Button>
          </div>
        )}
      </Show>
      <Show when={!error() && result()}>
        <Show when={rows().length > 0} fallback={<p class="py-8 text-center text-muted">No matching models</p>}>
          <div ref={el => (list = el)} id={id} role="listbox" aria-label="Models" class="-mx-2">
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
  );
}

function Row(props: {
  id: string;
  row: ModelRow;
  index: number;
  active: boolean;
  busy: boolean;
  onChoose: () => void;
}) {
  const badges = () => (props.row.role ? [props.row.role] : (props.row.roles ?? []));
  return (
    <div
      id={`${props.id}-${props.index}`}
      data-index={props.index}
      role="option"
      aria-selected={props.row.current ? "true" : "false"}
      class={[
        "flex cursor-default scroll-mt-14 items-center gap-2 rounded-md px-2 py-1.5 select-none can-hover:hover:bg-control touch:min-h-11",
        { "can-hover:bg-control": props.active },
      ]}
      onClick={() => props.onChoose()}
    >
      <span class="min-w-0 flex-1">
        <span class="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5">
          <span class="max-w-full truncate">{props.row.name}</span>
          <For each={badges()}>
            {badge => <span class="shrink-0 rounded-sm bg-control-strong px-1 text-xs">{badge}</span>}
          </For>
        </span>
        <span class="block truncate text-xs text-muted">
          {props.row.provider}/{props.row.id}
        </span>
      </span>
      <Show when={props.row.overContext}>
        <span class="flex shrink-0 items-center gap-1 text-xs text-warning">
          <span class="icon-[carbon--warning-alt] size-4" aria-hidden="true" />
          Conversation exceeds context
        </span>
      </Show>
      <Show
        when={props.busy}
        fallback={
          <Show when={props.row.current}>
            <span class="icon-[carbon--checkmark] size-4 shrink-0 text-accent-text" aria-hidden="true" />
          </Show>
        }
      >
        <Spinner />
      </Show>
    </div>
  );
}
