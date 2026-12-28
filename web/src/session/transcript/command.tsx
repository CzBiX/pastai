import { createEffect, createSignal, For, onSettled, Show, untrack, useContext } from "solid-js";
import type { ShellRow, ShellSegment, ShellView } from "../../protocol.gen";
import { IconButton } from "../../ui/button";
import { TranscriptContext } from "./context";
import { Output, ShowAll } from "./parts";

/** The command of a bash call, as omp's shell engine reads it or as it was written. */
export function Command(props: {
  toolCallId: string;
  /** What the call's arguments hold of the command so far. */
  text: string;
  /** Changes when the call got further; undefined until its arguments are complete. */
  version: string | undefined;
  /** The message whose arguments are cut. */
  cutItemId?: string;
}) {
  const transcript = useContext(TranscriptContext);
  const { commands } = transcript.session;
  const [view, setView] = createSignal<ShellView | undefined>(untrack(() => commands.get(props.toolCallId)?.view));
  const rawKey = () => `${props.toolCallId}:raw`;
  const raw = () => transcript.isOpen(rawKey());
  const command = () => view()?.command ?? props.text;

  // One request at a time, then the newest version: a slow connection still sees progress.
  let wanted: string | undefined;
  let loading = false;
  const load = async (id: string) => {
    if (loading) return;
    loading = true;
    while (wanted !== undefined && commands.get(id)?.version !== wanted) {
      const version = wanted;
      // Without omp's reading the command is shown as written.
      const next = await transcript.session
        .call<ShellView>("command", { toolCallId: id })
        .catch((): ShellView | undefined => undefined);
      if (!next) break;
      commands.set(id, { version, view: next });
      setView(next);
    }
    loading = false;
  };
  createEffect(
    () => ({ id: props.toolCallId, version: props.version }),
    ({ id, version }) => {
      wanted = version;
      void load(id);
    },
  );
  onSettled(() => () => void (wanted = undefined));

  return (
    <>
      <Output
        label="Command"
        text={command()}
        action={
          <Show when={view()}>
            <IconButton
              icon={raw() ? "icon-[carbon--view]" : "icon-[carbon--code]"}
              label={raw() ? "Show readable command" : "Show original command"}
              onClick={event => transcript.setOpen(rawKey(), !raw(), event.currentTarget)}
            />
          </Show>
        }
      >
        <Show when={!raw() && view()}>{shown => <Rows view={shown()} />}</Show>
      </Output>
      <Show when={!view() ? props.cutItemId : undefined}>
        {itemId => (
          <div class="flex px-3">
            <ShowAll itemId={itemId()} cut />
          </div>
        )}
      </Show>
    </>
  );
}

function Rows(props: { view: ShellView }) {
  return (
    <>
      <Show when={props.view.cwd}>
        <span class="block pl-[2ch] text-muted">
          cwd <span class="text-accent-text">{props.view.cwd}</span>
        </span>
      </Show>
      <For each={props.view.rows} keyed={false}>
        {row => <Row row={row()} />}
      </For>
      <Show when={props.view.omitted}>
        {count => <span class="block pl-[2ch] text-muted">… {count()} more lines in the original command</span>}
      </Show>
    </>
  );
}

function Row(props: { row: ShellRow }) {
  return (
    <span class="flex" style={{ "padding-left": `${Math.min(props.row.depth, 8) * 2}ch` }}>
      <span class="w-[2ch] shrink-0">
        <Show when={props.row.failed} fallback={props.row.active && <span class="text-accent-text">▶</span>}>
          <Failed />
        </Show>
      </span>
      <span class="min-w-0 flex-1">
        <For each={props.row.effects} keyed={false}>
          {effect => (
            <span
              class={[
                "mr-1 size-3 align-[-1.5px] text-warning",
                EFFECTS[effect().kind] ?? "icon-[carbon--warning-alt]",
              ]}
              role="img"
              title={`${effect().label}: ${effect().why}`}
              aria-label={effect().label}
            />
          )}
        </For>
        <For each={props.row.segments} keyed={false}>
          {segment => <Segment segment={segment()} />}
        </For>
        <For each={props.row.values} keyed={false}>
          {value => (
            <span class="text-muted">
              {"  "}
              <span class="text-warning">{value().name}</span> = <span class="text-accent-text">{value().value}</span>
            </span>
          )}
        </For>
        <Show when={props.row.meta}>
          <span class={["ml-[2ch] inline-block whitespace-nowrap", props.row.failed ? "text-danger" : "text-muted"]}>
            {props.row.meta}
          </span>
        </Show>
      </span>
    </span>
  );
}

const Failed = () => (
  <span class="text-danger" role="img" aria-label="Failed">
    ×
  </span>
);

const EFFECTS: Record<string, string> = {
  network: "icon-[carbon--earth]",
  write: "icon-[carbon--edit]",
  destructive: "icon-[carbon--trash-can]",
  secret: "icon-[carbon--password]",
  privilege: "icon-[carbon--security]",
  background: "icon-[carbon--continue]",
};

/** Colors by omp's token names; the first that is present counts. */
const COLORS: [tokens: string[], color: string][] = [
  [["comment"], "text-muted italic"],
  [["kw"], "font-semibold"],
  [["var", "secret"], "text-warning"],
  [["str", "path"], "text-accent-text"],
  [["num"], "text-warning"],
  [["op", "flag"], "text-muted"],
  [["cmd", "fn"], "text-info"],
  [["chip", "badge"], "text-muted"],
];

function color(style: string | undefined): string | undefined {
  const tokens = style?.split(" ");
  return tokens && COLORS.find(([names]) => names.some(name => tokens.includes(name)))?.[1];
}

function Segment(props: { segment: ShellSegment }) {
  return (
    <>
      <Show when={props.segment.failed}>
        <Failed />{" "}
      </Show>
      <span
        class={[color(props.segment.style), { "opacity-50": props.segment.dim === true }]}
        title={props.segment.title}
      >
        <Show when={props.segment.style?.includes("badge-discard")} fallback={props.segment.text}>
          {" "}
          <span class="icon-[carbon--volume-mute] size-3 align-[-1.5px]" role="img" aria-label="discards" />
          {props.segment.text.replace(/^\s*🔇/u, "")}
        </Show>
      </span>
    </>
  );
}
