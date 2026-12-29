import { createEffect, createMemo, createSignal, createUniqueId, For, Show } from "solid-js";
import type { CommandsResult, SlashCommand } from "../../protocol.gen";
import type { Session } from "../../state/host";
import { closeOnBack } from "../../ui/close-on-back";
import { Spinner } from "../../ui/spinner";

interface Option {
  label: string;
  /** Aliases or the argument hint. */
  detail?: string;
  description?: string;
  /** The draft after choosing it. */
  text: string;
}

/** The state of the list, for the text box and the list itself. */
export interface Completion {
  listId: string;
  optionId: (index: number) => string;
  open: () => boolean;
  loading: () => boolean;
  failed: () => boolean;
  /** The command to show arguments of: its name is typed and they follow. */
  usage: () => SlashCommand | undefined;
  options: () => Option[];
  /** Index of the highlighted option, -1 for none. */
  active: () => number;
  choose: (option: Option) => void;
  /** Lists messages to put into the draft, until it changes. */
  pick: (messages: string[]) => void;
  picking: () => boolean;
  focused: () => boolean;
  setFocused: (focused: boolean) => void;
  /** Handles a key of the text box; true when it was meant for the list. */
  onKeyDown: (event: KeyboardEvent) => boolean;
}

/** Best first: the exact name, then names starting with the query, then the rest. */
function rank(names: string[], query: string): number {
  const at = Math.min(
    ...names.map(name => (name === query ? 0 : name.startsWith(query) ? 1 : name.includes(query) ? 2 : 3)),
  );
  return at === 3 ? -1 : at;
}

function search<T>(list: T[], names: (entry: T) => string[], query: string): T[] {
  return list
    .map(entry => ({
      entry,
      at: rank(
        names(entry).map(name => name.toLowerCase()),
        query.toLowerCase(),
      ),
    }))
    .filter(({ at }) => at >= 0)
    .sort((a, b) => a.at - b.at)
    .map(({ entry }) => entry);
}

const namesOf = (command: SlashCommand) => [command.name, ...(command.aliases ?? [])];

/** Completes a slash command, and its subcommand, while it is the only text of the draft. */
export function createCompletion(session: () => Session): Completion {
  const id = createUniqueId();
  const isCommand = createMemo(() => session().draft().startsWith("/"));
  const [focused, setFocused] = createSignal(false);
  // These start over with another session or command.
  const [commands, setCommands] = createSignal<SlashCommand[] | undefined>(() => void session());
  const [failed, setFailed] = createSignal<boolean>(() => (isCommand(), false));
  const [dismissed, setDismissed] = createSignal<boolean>(() => (isCommand(), false));
  const [picks, setPicks] = createSignal<string[] | undefined>(() => void session().draft());

  const query = createMemo(() => {
    const [, name, space, sub] = /^\/(\S*)( ?)(\S*)$/.exec(session().draft()) ?? [];
    return name === undefined ? undefined : { name, sub: space ? sub! : undefined };
  });
  const listening = () => focused() && !dismissed() && query() !== undefined;
  const missing = createMemo(() =>
    listening() && !commands() && !failed() && session().host.connection.status() === "online" ? session() : undefined,
  );
  createEffect(missing, from => {
    from?.call<CommandsResult>("commands").then(
      ({ commands }) => {
        if (session() === from) setCommands(commands);
      },
      () => {
        if (session() === from) setFailed(true);
      },
    );
  });

  /** The command whose name is complete. */
  const command = createMemo(() => {
    const typed = query();
    return typed?.sub === undefined ? undefined : commands()?.find(entry => namesOf(entry).includes(typed.name));
  });
  const options = createMemo((): Option[] => {
    const messages = picks();
    if (messages) return messages.map(text => ({ label: text, text }));
    const typed = query();
    if (!typed) return [];
    if (typed.sub === undefined) {
      return search(commands() ?? [], namesOf, typed.name).map(entry => ({
        label: `/${entry.name}`,
        detail: [...(entry.aliases ?? []).map(alias => `/${alias}`), entry.hint].filter(Boolean).join(" "),
        description: entry.description,
        text: `/${entry.name} `,
      }));
    }
    return search(command()?.subcommands ?? [], entry => [entry.name], typed.sub).map(entry => ({
      label: entry.name,
      description: entry.description,
      text: `/${typed.name} ${entry.name} `,
    }));
  });
  const [active, setActive] = createSignal<number>(() => {
    if (picks()) return options().findIndex(option => option.text === session().draft());
    // A finished command name may be sent as it is, so no subcommand is chosen for the user.
    return options().length > 0 && query()?.sub !== "" ? 0 : -1;
  });

  const loading = () => listening() && missing() !== undefined;
  const open = () => (picks() ? focused() : listening()) && options().length > 0;
  const choose = (option: Option) => {
    setPicks(undefined);
    session().setDraft(option.text);
  };

  const dismissible = () => open() || loading();
  const dismiss = () => {
    if (picks()) setPicks(undefined);
    else setDismissed(true);
  };
  closeOnBack(dismissible, dismiss);

  const onKeyDown = (event: KeyboardEvent): boolean => {
    if (event.key === "Escape" && dismissible()) {
      dismiss();
    } else if (!open() || event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) {
      return false;
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      const count = options().length;
      setActive(at => (event.key === "ArrowDown" ? (at + 1) % count : at <= 0 ? count - 1 : at - 1));
    } else if (event.key === "Tab") {
      choose(options()[Math.max(0, active())]!);
    } else if (event.key === "Enter") {
      const option = options()[active()];
      if (!option || (!picks() && option.text.trim() === session().draft())) return false;
      choose(option);
    } else {
      return false;
    }
    event.preventDefault();
    return true;
  };

  return {
    listId: id,
    optionId: (index: number) => `${id}-${index}`,
    open,
    loading,
    failed: () => listening() && failed(),
    usage: () =>
      listening() && query()?.sub === "" && options().length === 0 && command()?.hint ? command() : undefined,
    options,
    active,
    choose,
    pick: messages => setPicks(messages),
    picking: () => picks() !== undefined,
    focused,
    setFocused,
    onKeyDown,
  };
}

const PANEL = "absolute inset-x-0 bottom-full z-20 mb-2 rounded-lg border border-line bg-raised shadow-lg";

export function CompletionList(props: { completion: Completion }) {
  let list: HTMLDivElement | undefined;
  createEffect(
    () => props.completion.active(),
    active => {
      list?.children[active]?.scrollIntoView({ block: "nearest" });
    },
  );
  return (
    <>
      <Show when={props.completion.loading()}>
        <p class={[PANEL, "flex items-center gap-2 px-3 py-2 text-muted"]} role="status">
          <Spinner />
          Loading commands
        </p>
      </Show>
      <Show when={props.completion.failed()}>
        <p class={[PANEL, "px-3 py-2 text-muted"]} role="status">
          Could not load the commands; you can still type and send one
        </p>
      </Show>
      <Show when={props.completion.usage()}>
        {command => (
          <p class={[PANEL, "px-3 py-2 text-muted"]}>
            <span class="font-medium text-fg">/{command().name}</span> {command().hint}
          </p>
        )}
      </Show>
      <Show when={props.completion.open()}>
        <div
          ref={el => (list = el)}
          id={props.completion.listId}
          role="listbox"
          aria-label={props.completion.picking() ? "Suggested messages" : "Commands"}
          class={[PANEL, "max-h-[min(40dvh,320px)] overflow-y-auto overscroll-contain p-1"]}
          // The text box keeps the focus.
          onMouseDown={event => event.preventDefault()}
        >
          <For each={props.completion.options()} keyed={option => option.text}>
            {(option, index) => (
              <div
                id={props.completion.optionId(index())}
                role="option"
                aria-selected={props.completion.active() === index() ? "true" : "false"}
                class={[
                  "flex cursor-default flex-col justify-center rounded-md px-2 py-1.5 select-none can-hover:hover:bg-control touch:min-h-11",
                  { "bg-control": props.completion.active() === index() },
                ]}
                onClick={() => props.completion.choose(option())}
              >
                <span class="flex min-w-0 gap-2">
                  <span class={props.completion.picking() ? "min-w-0 break-words" : "shrink-0 font-medium"}>
                    {option().label}
                  </span>
                  <span class="truncate text-muted">{option().detail}</span>
                </span>
                <Show when={option().description}>
                  <span class="truncate text-xs text-muted">{option().description}</span>
                </Show>
              </div>
            )}
          </For>
        </div>
      </Show>
    </>
  );
}
