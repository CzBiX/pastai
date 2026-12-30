import { createEffect, createMemo, createSignal, createUniqueId, For, Show } from "solid-js";
import { mentionQuery, SCOPES } from "../../lib/mention";
import { type ShellDraft, shellDraft } from "../../lib/shell";
import type { CommandsResult, SlashCommand } from "../../protocol.gen";
import type { Session } from "../../state/host";
import { byLastUse } from "../../state/recent-commands";
import { closeOnBack } from "../../ui/close-on-back";
import { Spinner } from "../../ui/spinner";
import { createMentions } from "./mentions";
import type { TextBox } from "./text-box";

interface Option {
  key: string;
  label: string;
  /** Aliases or the argument hint, or where a mention is. */
  detail?: string;
  description?: string;
  icon?: string;
  /** Said at the end of the row. */
  note?: string;
  /** Said above it. */
  heading?: string;
  /** The text box has it already, so Enter sends. */
  typed: boolean;
  choose: () => void;
}

/** The state of the list, for the text box and the list itself. */
export interface Completion {
  listId: string;
  optionId: (index: number) => string;
  open: () => boolean;
  /** Said in place of the list. */
  status: () => { text: string; loading?: boolean } | undefined;
  /** The command to show arguments of: its name is typed and they follow. */
  usage: () => SlashCommand | undefined;
  /** What to explain: the draft runs in the shell. */
  shell: () => ShellDraft | undefined;
  options: () => Option[];
  /** Index of the highlighted option, -1 for none. */
  active: () => number;
  /** Set while an `@` or `^` is completed. */
  mentions: () => ReturnType<typeof createMentions> | undefined;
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

/**
 * Completes a slash command, and its subcommand, while it is the only text of the
 * draft, and what is mentioned with an `@` or `^` anywhere in it.
 */
export function createCompletion(session: () => Session, box: TextBox): Completion {
  const id = createUniqueId();
  const isCommand = createMemo(() => session().draft().startsWith("/"));
  const [focused, setFocused] = createSignal(false);
  // These start over with another session or command.
  const [commands, setCommands] = createSignal<SlashCommand[] | undefined>(() => void session());
  const [failed, setFailed] = createSignal<boolean>(() => (isCommand(), false));
  const [picks, setPicks] = createSignal<string[] | undefined>(() => void session().draft());
  const shell = createMemo(() => shellDraft(session().draft()));
  // An @ in a shell command is no mention.
  const typed = createMemo(() => (shell() ? undefined : mentionQuery(session().draft(), box.caret())));
  const mentionStart = createMemo(() => typed()?.from);
  // Another command or mention is offered again.
  const [dismissed, setDismissed] = createSignal<boolean>(() => (session(), isCommand(), mentionStart(), false));
  const mentions = createMentions(session, box, typed, () => focused() && !dismissed() && !picks());

  const query = createMemo(() => {
    const [, name, space, sub] = /^\/(\S*)( ?)(\S*)$/.exec(session().draft()) ?? [];
    return name === undefined ? undefined : { name, sub: space ? sub! : undefined };
  });
  const listening = () => focused() && !dismissed() && !mentions.active() && query() !== undefined;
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
    const inDraft = (text: string) => ({
      key: text,
      typed: !picks() && text.trim() === session().draft(),
      choose: () => {
        setPicks(undefined);
        session().setDraft(text);
      },
    });
    const messages = picks();
    if (messages) return messages.map(text => ({ label: text, ...inDraft(text) }));
    if (mentions.active()) {
      return mentions.items().map(mention => ({
        ...mention,
        typed: mentions.isTyped(mention),
        choose: () => mentions.choose(mention),
      }));
    }
    const typed = query();
    if (!typed) return [];
    if (typed.sub === undefined) {
      return search(byLastUse(commands() ?? [], namesOf), namesOf, typed.name).map(entry => ({
        label: `/${entry.name}`,
        detail: [...(entry.aliases ?? []).map(alias => `/${alias}`), entry.hint].filter(Boolean).join(" "),
        description: entry.description,
        ...inDraft(`/${entry.name} `),
      }));
    }
    return search(command()?.subcommands ?? [], entry => [entry.name], typed.sub).map(entry => ({
      label: entry.name,
      description: entry.description,
      ...inDraft(`/${typed.name} ${entry.name} `),
    }));
  });
  /** The option the user moved to; it stays while more are found for the same text. */
  const [moved, setMoved] = createSignal<string | undefined>(() => (session().draft(), picks(), undefined));
  const active = createMemo(() => {
    const at = options().findIndex(option => option.key === moved());
    if (at >= 0) return at;
    if (picks()) return options().findIndex(option => option.key === session().draft());
    // A finished command name may be sent as it is, so no subcommand is chosen for the user.
    return options().length > 0 && (mentions.active() || query()?.sub !== "") ? 0 : -1;
  });

  const open = () => (picks() ? focused() : mentions.active() || listening()) && options().length > 0;
  const status = () => {
    if (mentions.active()) return mentions.note();
    if (listening() && failed()) return { text: "Could not load the commands; you can still type and send one" };
    return listening() && missing() ? { text: "Loading commands", loading: true } : undefined;
  };

  const dismissible = () => open() || status() !== undefined;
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
      const at = active();
      setMoved(options()[event.key === "ArrowDown" ? (at + 1) % count : at <= 0 ? count - 1 : at - 1]!.key);
    } else if (event.key === "Tab") {
      options()[Math.max(0, active())]!.choose();
    } else if (event.key === "Enter") {
      const option = options()[active()];
      if (!option || option.typed) return false;
      option.choose();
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
    status,
    usage: () =>
      listening() && query()?.sub === "" && options().length === 0 && command()?.hint ? command() : undefined,
    shell: () => (focused() && !picks() ? shell() : undefined),
    options,
    active,
    mentions: () => (mentions.active() ? mentions : undefined),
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
    () => [props.completion.active(), props.completion.options()] as const,
    ([active]) => {
      const option = list?.querySelectorAll('[role="option"]')[active];
      // With its heading, which is above it.
      (active === 0 ? option?.parentElement?.firstElementChild : option)?.scrollIntoView({ block: "nearest" });
    },
  );
  const status = () => (
    <Show when={props.completion.status()}>
      {status => (
        <p class="flex items-center gap-2 px-3 py-2 text-muted" role="status">
          <Show when={status().loading}>
            <Spinner />
          </Show>
          {status().text}
        </p>
      )}
    </Show>
  );
  const options = () => (
    <Show when={props.completion.open()}>
      <div
        ref={el => (list = el)}
        id={props.completion.listId}
        role="listbox"
        aria-label={
          props.completion.picking() ? "Suggested messages" : props.completion.mentions() ? "Mentions" : "Commands"
        }
        class="max-h-[min(40dvh,320px)] overflow-y-auto overscroll-contain p-1"
      >
        <For each={props.completion.options()} keyed={option => option.key}>
          {(option, index) => (
            <>
              <Show when={option().heading}>
                <p class="px-2 pt-1.5 pb-0.5 text-xs text-muted" role="presentation">
                  {option().heading}
                </p>
              </Show>
              <div
                id={props.completion.optionId(index())}
                role="option"
                aria-selected={props.completion.active() === index() ? "true" : "false"}
                class={[
                  "flex cursor-default flex-col justify-center rounded-md px-2 py-1.5 select-none can-hover:hover:bg-hover touch:min-h-11",
                  { "bg-hover": props.completion.active() === index() },
                ]}
                onClick={() => option().choose()}
              >
                <span class="flex min-w-0 items-center gap-2">
                  <Show when={option().icon}>
                    {icon => <span class={[icon(), "size-4 shrink-0 text-muted"]} aria-hidden="true" />}
                  </Show>
                  <span
                    class={
                      props.completion.picking()
                        ? "min-w-0 break-words"
                        : option().icon
                          ? "max-w-full min-w-0 shrink-[0.2] truncate"
                          : "shrink-0 font-medium"
                    }
                  >
                    {option().label}
                  </span>
                  <span class="min-w-0 flex-1 truncate text-muted">{option().detail}</span>
                  <Show when={option().note}>
                    <span class="shrink-0 text-xs text-muted">{option().note}</span>
                  </Show>
                </span>
                <Show when={option().description}>
                  <span class="truncate text-xs text-muted">{option().description}</span>
                </Show>
              </div>
            </>
          )}
        </For>
      </div>
    </Show>
  );
  return (
    <>
      <Show when={props.completion.usage()}>
        {command => (
          <p class={[PANEL, "px-3 py-2 text-muted"]}>
            <span class="font-medium text-fg">/{command().name}</span> {command().hint}
          </p>
        )}
      </Show>
      <Show when={props.completion.shell()}>
        {shell => (
          <p class={[PANEL, "px-3 py-2 text-muted"]}>
            <Show
              when={shell().excluded}
              fallback={
                <>
                  Runs in your shell, and the agent sees the output. Start with{" "}
                  <span class="font-mono font-medium text-fg">!!</span> to keep it from the agent.
                </>
              }
            >
              Runs in your shell. The agent does not see it.
            </Show>
          </p>
        )}
      </Show>
      <Show when={props.completion.open() || props.completion.status()}>
        <div
          class={PANEL}
          // The text box keeps the focus.
          onMouseDown={event => event.preventDefault()}
        >
          <Show when={props.completion.mentions()}>
            {mentions => (
              <div
                class="flex gap-1 overflow-x-auto border-b border-line p-1"
                role="group"
                aria-label="What to mention"
              >
                <For each={SCOPES}>
                  {scope => (
                    <button
                      type="button"
                      tabindex="-1"
                      class={[
                        "h-7 shrink-0 rounded-md px-2 text-xs touch:h-11 touch:px-3",
                        mentions().scope() === scope.id
                          ? "bg-control-strong text-fg"
                          : "text-muted hover:bg-hover hover:text-fg",
                      ]}
                      aria-pressed={mentions().scope() === scope.id ? "true" : "false"}
                      title={scope.namespace && `@${scope.namespace}:`}
                      onClick={() => mentions().setScope(scope.id)}
                    >
                      {scope.label}
                    </button>
                  )}
                </For>
              </div>
            )}
          </Show>
          {status()}
          {options()}
        </div>
      </Show>
    </>
  );
}
