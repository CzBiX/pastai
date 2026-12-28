import { createMemo, For, Show } from "solid-js";
import type { RequestOption } from "../../protocol.gen";
import { Button } from "../../ui/button";
import { type Answering, createAnswering, type RequestProps } from "./answer";
import { Frame } from "./frame";
import { ToolCall } from "./tool-call";
import { createWholeCall } from "./whole-call";

interface Prompt {
  tool: string;
  /** Where a tool that is not omp's own comes from. */
  origin: string;
  reason: string;
  /** All else omp wrote. */
  details: string;
}

/** Reads omp's approval text; undefined when the question is not about a tool call. */
function parsePrompt(title: string): Prompt | undefined {
  const lines = title.split("\n");
  const tool = /^Allow tool: (.+)$/.exec(lines[0] ?? "")?.[1];
  if (!tool) return undefined;
  let at = 1;
  const origin = /^Origin: (.*)$/.exec(lines[at] ?? "")?.[1];
  if (origin !== undefined) at++;
  const reason = /^Reason: (.*)$/.exec(lines[at] ?? "")?.[1];
  if (reason !== undefined) at++;
  return { tool, origin: origin ?? "", reason: reason ?? "", details: lines.slice(at).join("\n") };
}

/** What an option does: allow this one time, refuse, allow for longer, or something omp's own prompts do not have. */
type Role = "once" | "deny" | "grant" | "other";

function roleOf(label: string, options: readonly RequestOption[]): Role {
  if (label === "Approve" && options.some(option => option.label === "Approve Once")) return "grant";
  if (/^(approve|approve once|approve and execute)$/i.test(label)) return "once";
  if (/^(deny|reject|refine plan)$/i.test(label)) return "deny";
  return /^(always )?approve\b/i.test(label) ? "grant" : "other";
}

/** omp's own labels, reworded where they do not say how long the approval lasts. */
function labelText(label: string, options: readonly RequestOption[]): string {
  if (label === "Approve") {
    // Beside "Approve Once" it lasts for the session, beside other grants it does not.
    if (options.some(option => option.label === "Approve Once")) return "Approve for this session";
    if (options.some(option => roleOf(option.label, options) === "grant")) return "Approve Once";
  }
  if (label === "Approve File") return "Approve this file for this session";
  const directory = /^Approve Directory: (.+)$/s.exec(label)?.[1];
  if (directory) return `Approve directory ${directory} for this session`;
  return label;
}

/** One button per option: allowing this once stands out, lasting grants stay quiet above. */
export function ApprovalActions(props: { options: readonly RequestOption[]; answering: Answering }) {
  const only = (...roles: Role[]) =>
    props.options.filter(option => roles.includes(roleOf(option.label, props.options)));
  const choose = (value: string) => props.answering.send({ value });
  const busy = () => props.answering.sent() !== undefined;
  return (
    <>
      <Show when={only("grant", "other").length > 0}>
        <div class="-ml-2 flex min-w-0 flex-1 basis-60 flex-wrap gap-1 max-sm:basis-full max-sm:flex-col">
          <For each={only("grant", "other")}>
            {option => (
              <Button
                variant="ghost"
                class="h-auto! min-h-8 max-w-full min-w-0 shrink! justify-start! px-2! py-1.5 text-left font-normal! touch:min-h-11"
                disabled={busy()}
                onClick={() => choose(option.label)}
              >
                <span class="min-w-0 break-words">
                  {labelText(option.label, props.options)}
                  <Show when={option.description}>
                    <span class="block text-xs text-muted">{option.description}</span>
                  </Show>
                </span>
              </Button>
            )}
          </For>
        </div>
      </Show>
      <For each={[...only("deny"), ...only("once")]}>
        {option => (
          <Button
            variant={roleOf(option.label, props.options) === "once" ? "primary" : "secondary"}
            class={["min-w-20 max-sm:flex-1", { "border border-line": roleOf(option.label, props.options) !== "once" }]}
            disabled={busy()}
            title={option.description}
            onClick={() => choose(option.label)}
          >
            {labelText(option.label, props.options)}
          </Button>
        )}
      </For>
      <Show when={only("deny").length === 0}>
        <Button
          class="min-w-20 border border-line max-sm:flex-1"
          disabled={busy()}
          onClick={() => props.answering.send({ cancelled: true })}
        >
          Cancel
        </Button>
      </Show>
    </>
  );
}

/** Asks for a permission, usually to run a tool. */
export function ApprovalRequest(props: RequestProps) {
  const answering = createAnswering(props);
  const prompt = createMemo(() => parsePrompt(props.request.title ?? ""));
  const whole = createWholeCall(props);
  return (
    <Frame
      session={props.session}
      request={props.request}
      icon="icon-[carbon--locked]"
      title={
        prompt() ? (
          <>
            Allow <code class="font-mono">{prompt()!.tool}</code>?
          </>
        ) : (
          props.request.title
        )
      }
      actions={<ApprovalActions options={props.request.options ?? []} answering={answering} />}
    >
      <Show when={prompt()}>
        {parsed => (
          <>
            <Show when={parsed().origin}>
              <p class="text-muted">Origin: {parsed().origin}</p>
            </Show>
            <Show when={parsed().reason}>
              <p class="text-warning">Reason: {parsed().reason}</p>
            </Show>
            <ToolCall call={whole.call()} missing={whole.missing()} onRetry={whole.retry} details={parsed().details} />
          </>
        )}
      </Show>
    </Frame>
  );
}
