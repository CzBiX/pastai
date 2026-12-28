import { createEffect, createMemo, createSignal, createUniqueId, For, onSettled, Show } from "solid-js";
import type { DirListResult } from "../protocol.gen";
import type { Host } from "../state/host";
import { isTouch } from "../state/ui";
import { FIELD } from "../ui/field";
import { shortPath } from "./text";

interface DirectoryFieldProps {
  host: Host;
  label: string;
  value: string;
  onInput: (value: string) => void;
  /** Known directories to choose from; choosing one calls `onChoose`. */
  workspaces?: string[];
  onChoose?: (path: string) => void;
}

interface Option {
  path: string;
  workspace: boolean;
}

/** A path field that completes directories of the daemon's machine. */
export function DirectoryField(props: DirectoryFieldProps) {
  const id = createUniqueId();
  const [dirs, setDirs] = createSignal<string[]>([]);
  const [active, setActive] = createSignal(-1);
  let input!: HTMLInputElement;
  let list!: HTMLUListElement;
  const short = (path: string) => shortPath(path, props.host.connection.hello()?.homeDir);
  const typedPath = () => /^[/~]/.test(props.value);

  createEffect(
    () => (typedPath() ? props.value : ""),
    prefix => {
      if (!prefix) return;
      let current = true;
      const timer = setTimeout(() => {
        props.host.request<DirListResult>("dirs.list", { prefix }).then(
          result => {
            if (current) setDirs(result.dirs);
          },
          () => {},
        );
      }, 100);
      return () => {
        current = false;
        clearTimeout(timer);
      };
    },
  );
  const options = createMemo<Option[]>(() => {
    const query = props.value.trim().toLowerCase();
    const known = (props.workspaces ?? []).filter(
      path => path.toLowerCase().includes(query) || short(path).toLowerCase().includes(query),
    );
    return [
      ...known.map(path => ({ path, workspace: true })),
      ...(typedPath() ? dirs() : []).filter(path => !known.includes(path)).map(path => ({ path, workspace: false })),
    ];
  });
  // A dialog focuses its first control. Typing is the way in on a PC; on a phone the keyboard would cover the list.
  onSettled(() => {
    requestAnimationFrame(() => (isTouch() ? list : input).focus());
  });

  const choose = (option: Option) => {
    if (option.workspace) return props.onChoose!(option.path);
    // Go on inside the directory.
    props.onInput(`${short(option.path)}/`);
    setActive(-1);
    input.focus();
  };
  const move = (step: number) => {
    const count = options().length;
    if (count === 0) return;
    const next = active() < 0 ? (step > 0 ? 0 : count - 1) : (active() + step + count) % count;
    setActive(next);
    list.children[next]?.scrollIntoView({ block: "nearest" });
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.isComposing || event.keyCode === 229) return;
    const option = options()[active()];
    if (event.key === "ArrowDown") move(1);
    else if (event.key === "ArrowUp") move(-1);
    else if (option && (event.key === "Enter" || (event.key === "Tab" && !event.shiftKey && !option.workspace)))
      choose(option);
    else return;
    event.preventDefault();
  };

  return (
    <div class="flex flex-col gap-2">
      <label class="text-muted" for={`${id}-input`}>
        {props.label}
      </label>
      <input
        ref={input}
        id={`${id}-input`}
        type="text"
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={options().length > 0 ? "true" : "false"}
        aria-controls={`${id}-list`}
        aria-activedescendant={active() >= 0 ? `${id}-${active()}` : undefined}
        autocomplete="off"
        autocapitalize="off"
        spellcheck="false"
        class={FIELD}
        placeholder="~/projects/app"
        value={props.value}
        onInput={event => {
          setActive(-1);
          props.onInput(event.currentTarget.value);
        }}
        onKeyDown={onKeyDown}
      />
      <ul
        ref={list}
        id={`${id}-list`}
        role="listbox"
        aria-label="Directory"
        tabindex="-1"
        class="h-60 outline-none overflow-y-auto rounded-md border border-line bg-bg p-1 touch:h-[38dvh]"
      >
        <For
          each={options()}
          keyed={option => option.path}
          fallback={
            <li class="p-3 text-center text-muted" role="presentation">
              {typedPath() ? "No matching subdirectories" : "Enter a path starting with / or ~"}
            </li>
          }
        >
          {(option, index) => (
            <li
              id={`${id}-${index()}`}
              role="option"
              aria-selected={active() === index() ? "true" : "false"}
              class={[
                "flex min-h-8 items-center gap-2 rounded-md px-2 hover:bg-control touch:min-h-11",
                { "bg-control": active() === index() },
              ]}
              title={option().path}
              onClick={() => choose(option())}
            >
              <span
                class={[
                  "size-4 shrink-0 text-muted",
                  option().workspace ? "icon-[carbon--folder]" : "icon-[carbon--chevron-right]",
                ]}
                aria-hidden="true"
              />
              <span class="min-w-0 truncate">{short(option().path)}</span>
              <Show when={option().workspace}>
                <span class="ml-auto shrink-0 text-xs text-muted">Workspace</span>
              </Show>
            </li>
          )}
        </For>
      </ul>
    </div>
  );
}
