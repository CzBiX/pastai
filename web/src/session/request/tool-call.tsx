import { createMemo, For, Show } from "solid-js";
import type { Block } from "../../protocol.gen";
import { Button } from "../../ui/button";
import { Spinner } from "../../ui/spinner";
import type { WholeCall } from "./whole-call";

interface Argument {
  name: string;
  text: string;
  /** Shown as a block of its own. */
  long: boolean;
  diff: boolean;
}

const LONG = new Set(["command", "content", "input", "code", "diff", "patch"]);
const DIFFS = new Set(["input", "diff", "patch"]);

function argumentsOf(call: Block): Argument[] {
  return (
    Object.entries(call.args ?? {})
      // `i` is the intent, shown above.
      .filter(([name, value]) => name !== "i" && value !== undefined && value !== null)
      .map(([name, value]) => {
        const text = typeof value === "string" ? value : JSON.stringify(value, null, 2);
        const long = LONG.has(name) || text.includes("\n");
        return { name, text, long, diff: DIFFS.has(name) };
      })
      .sort((a, b) => Number(a.long) - Number(b.long))
  );
}

/** Labels omp gives an argument in its text, when they are not the argument's name. */
const DETAIL_LABELS: Record<string, string[]> = { path: ["Path", "File"] };

/** Whether omp's `shown` is `text`, or its start with the exact count of what was left out. */
function repeats(shown: string, text: string): boolean {
  if (shown === text) return true;
  const elided = /\[…(\d+)ch elided…\]$/.exec(shown);
  return (
    elided !== null && elided.index + Number(elided[1]) === text.length && text.startsWith(shown.slice(0, elided.index))
  );
}

/** omp's text without the arguments it repeats word for word; anything else stays. */
function remainingDetails(details: string, known: Argument[]): string {
  let lines = details.split("\n");
  for (const { name, text } of known) {
    const labels = DETAIL_LABELS[name] ?? [name.charAt(0).toUpperCase() + name.slice(1)];
    const at = lines.findIndex(line => labels.some(label => line === `${label}:` || line.startsWith(`${label}: `)));
    if (at < 0) continue;
    const label = lines[at]!.slice(0, lines[at]!.indexOf(":") + 1);
    const inline = lines[at] !== label;
    const start = inline ? at : at + 1;
    // Elided text can have fewer lines than the argument.
    for (let end = Math.min(lines.length, start + text.split("\n").length); end > start; end--) {
      const shown = lines.slice(start, end).join("\n");
      if (!repeats(inline ? shown.slice(label.length + 1) : shown, text)) continue;
      lines = [...lines.slice(0, at), ...lines.slice(end)];
      break;
    }
  }
  return lines.join("\n");
}

/** What a tool call is about to do: its arguments, or omp's description while they are unknown. */
export function ToolCall(props: {
  call: Block | undefined;
  /** Arguments are cut; `onRetry` loads the rest after a failure. */
  missing: ReturnType<WholeCall["missing"]>;
  onRetry: () => void;
  details: string;
}) {
  const known = createMemo(() => (props.call?.args ? argumentsOf(props.call) : []));
  const details = createMemo(() => remainingDetails(props.details, known()));
  return (
    <div class="flex min-w-0 flex-col gap-2">
      <Show when={props.call?.intent}>
        <p class="text-muted">{props.call!.intent}</p>
      </Show>
      <For each={known()} keyed={argument => argument.name}>
        {argument => (
          <Show
            when={argument().long}
            fallback={
              <p class="flex min-w-0 gap-2">
                <span class="shrink-0 text-muted">{argument().name}</span>
                <code class="min-w-0 font-mono text-[13px] break-all">{argument().text}</code>
              </p>
            }
          >
            <Code label={argument().name} text={argument().text} diff={argument().diff} />
          </Show>
        )}
      </For>
      <Show when={props.missing}>
        <div class="flex items-center gap-1.5 text-xs text-warning" role="status">
          <span class="icon-[carbon--warning-alt] size-3.5 shrink-0" aria-hidden="true" />
          <span class="min-w-0 flex-1">
            Too long, only the beginning is shown{props.missing === "failed" && "; the rest could not be loaded"}
          </span>
          <Show when={props.missing === "failed"} fallback={<Spinner class="shrink-0" />}>
            <Button onClick={() => props.onRetry()}>Retry</Button>
          </Show>
        </div>
      </Show>
      <Show when={details().trim()}>{text => <Code label="Details" text={text().trimEnd()} />}</Show>
    </div>
  );
}

function Code(props: { label: string; text: string; diff?: boolean }) {
  return (
    <pre
      tabindex="0"
      aria-label={props.label}
      class="max-h-64 overflow-auto rounded-md border border-line bg-bg py-2 font-mono text-[13px] leading-5 break-words whitespace-pre-wrap"
    >
      <Show when={props.diff} fallback={<span class="block px-2.5">{props.text}</span>}>
        <For each={props.text.split("\n")} keyed={false}>
          {line => (
            <span
              class={[
                "block min-h-5 px-2.5",
                { "bg-added": line().startsWith("+"), "bg-removed": line().startsWith("-") },
              ]}
            >
              {line()}
            </span>
          )}
        </For>
      </Show>
    </pre>
  );
}
