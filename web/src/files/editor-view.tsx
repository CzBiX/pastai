import { createEffect, createSignal, onSettled, Show, untrack } from "solid-js";
import type { FileDocument } from "../state/document";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import "./code.css";
import type { CodeEditor } from "./editor";
import { panel } from "./panel-state";
import type { CodeSelection } from "./reference";

/** The text of a file in an editor, which is loaded when the first one is shown. */
export function EditorView(props: {
  document: FileDocument;
  name: string;
  editable: boolean;
  /** The text differs from the file now. */
  onEdit: () => void;
  onSelect: (selection: CodeSelection | undefined) => void;
  /** Gets the editor once it is there. */
  onReady: (editor: CodeEditor | undefined) => void;
}) {
  const document = untrack(() => props.document);
  const [editor, setEditor] = createSignal<CodeEditor>();
  const [failed, setFailed] = createSignal(false);
  let parent!: HTMLDivElement;
  let selection: CodeSelection | undefined;
  onSettled(() => {
    let gone = false;
    let made: CodeEditor | undefined;
    void (async () => {
      try {
        const { createEditor } = await import("./editor");
        if (gone) return;
        made = untrack(() =>
          createEditor({
            parent,
            name: props.name,
            text: document.text(),
            parked: document.parked,
            editable: props.editable,
            wrap: panel.wrap,
            onChange: (length, text) => {
              if (document.edited(length, text)) props.onEdit();
            },
            onSelect: next => {
              if (selection === next) return;
              selection = next;
              props.onSelect(next);
            },
          }),
        );
        setEditor(() => made);
        props.onReady(made);
      } catch {
        setFailed(true);
      }
    })();
    return () => {
      gone = true;
      if (made) document.parked = made.park();
      props.onSelect(undefined);
      props.onReady(undefined);
    };
  });
  // A text without unsaved changes follows the disk.
  createEffect(
    () => [editor(), document.state.unsaved ? undefined : document.state.content?.text] as const,
    ([shown, text]) => {
      if (text !== undefined) shown?.setText(text);
    },
  );
  createEffect(
    () => [editor(), document.replaced()] as const,
    ([shown, replaced]) => {
      if (replaced > 0) shown?.setText(document.text());
    },
  );
  createEffect(
    () => [editor(), props.editable] as const,
    ([shown, editable], before) => {
      if (before?.[0] === shown) shown?.setEditable(editable);
    },
  );
  createEffect(
    () => [editor(), panel.wrap] as const,
    ([shown, wrap], before) => {
      if (before?.[0] === shown) shown?.setWrap(wrap);
    },
  );
  createEffect(
    () => [editor(), document.line()] as const,
    ([shown, line]) => {
      if (!shown || !line) return;
      shown.goTo(line);
      document.goTo(undefined);
    },
  );
  return (
    <div class="relative min-h-0 flex-1">
      <div ref={parent} class="code-editor absolute inset-0" />
      <Show when={!editor()}>
        <div class="absolute inset-0 flex flex-col items-center justify-center gap-3 p-6 text-center text-muted">
          <Show when={failed()} fallback={<Spinner />}>
            <p>The editor could not be loaded. Pastai may have been updated.</p>
            <Button onClick={() => location.reload()}>Reload page</Button>
          </Show>
        </div>
      </Show>
    </div>
  );
}
