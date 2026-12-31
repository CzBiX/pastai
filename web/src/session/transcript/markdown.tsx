import { createMemo, For } from "solid-js";
import { createMarkdownRenderer } from "../../lib/markdown";
import type { JSX } from "@solidjs/web";
import { attempt } from "../../state/toast";
import "./markdown.css";

/** Sanitized markdown; text that grows only renders its last blocks again. */
export function Markdown(props: { text: string; class?: JSX.ClassValue }) {
  const render = createMarkdownRenderer();
  const blocks = createMemo(() => render(props.text));
  return (
    <div class={["md", props.class]} onClick={copyCode}>
      <For each={blocks()} keyed={false}>
        {html => (
          // oxlint-disable-next-line solid/no-innerhtml -- sanitized by lib/markdown.ts
          <div innerHTML={html()} />
        )}
      </For>
    </div>
  );
}

function copyCode(event: MouseEvent): void {
  const button = (event.target as Element).closest<HTMLElement>("button[data-copy]");
  const code = button?.closest(".md-code")?.querySelector("code");
  if (!button || !code) return;
  void attempt(
    navigator.clipboard.writeText(code.textContent ?? "").then(() => {
      button.dataset.copied = "";
      setTimeout(() => delete button.dataset.copied, 1500);
    }),
  );
}
