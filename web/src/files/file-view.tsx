import { createMemo, createSignal, Match, onSettled, Show, Switch } from "solid-js";
import type { ReadOnly } from "../protocol.gen";
import { Markdown } from "../session/transcript/markdown";
import { keepTab, setFileView } from "../state/app";
import type { FileDocument } from "../state/document";
import { copyTab, type FileTab, type FileView as View } from "../state/layout";
import { attempt, showToast } from "../state/toast";
import { isTouch } from "../state/ui";
import { baseName } from "../shell/text";
import { Button, IconButton } from "../ui/button";
import { Menu } from "../ui/menu";
import { Spinner } from "../ui/spinner";
import { DiffView } from "./diff-view";
import type { CodeEditor } from "./editor";
import { EditorView } from "./editor-view";
import { ImageView } from "./image-view";
import { hasModifier, shortcut } from "./keys";
import { changePanel, panel } from "./panel-state";
import type { CodeSelection } from "./reference";
import { createRefresh } from "./refresh";
import { SendBar } from "./send-bar";
import { createSend } from "./send";

const READ_ONLY: Record<ReadOnly, string> = {
  size: "View only: files over 512 KB cannot be edited here",
  encoding: "View only: the file is not UTF-8 text",
  permission: "View only: the daemon may not write this file",
};

const VIEW =
  "inline-flex h-7 items-center rounded-md px-2 text-muted hover:bg-control hover:text-fg aria-pressed:bg-control-strong aria-pressed:text-fg touch:h-11 touch:px-3";

/** A file as text, as rendered markdown or as its diff. */
export function FileView(props: { tab: FileTab; document: FileDocument }) {
  const state = () => props.document.state;
  const name = () => baseName(props.document.path);
  const isMarkdown = () => /\.(?:md|markdown|mdown)$/i.test(name());
  const [selection, setSelection] = createSignal<CodeSelection>();
  const [editor, setEditor] = createSignal<CodeEditor>();
  /** On touch a file opens to be read: a tap would bring up the keyboard. */
  const [typing, setTyping] = createSignal(false);
  const isText = () => state().content?.kind === "text" || (state().unsaved && !state().content);
  const canEdit = () => isText() && !state().content?.readOnly;
  const editable = () => canEdit() && (!isTouch() || typing());
  const send = createSend(() => props.tab, selection);
  const save = () => void props.document.save();
  // Not whenever the text is unsaved: a tab closed on another device is a preview until the user goes on here.
  const keep = () => {
    if (props.tab.preview) keepTab(copyTab(props.tab));
  };
  let root!: HTMLDivElement;

  createRefresh(
    () => ({ host: props.document.host, cwd: props.tab.cwd, document: props.document }),
    ({ document }) => document.load(),
  );
  onSettled(() => {
    // Before the editor, which has another use for one of them.
    const onKeyDown = (event: KeyboardEvent) => {
      if (!hasModifier(event)) return;
      const key = event.key.toLowerCase();
      if (key === "s" && !event.shiftKey) save();
      else if (key === "l" && event.shiftKey && selection()) void send.send();
      else return;
      event.preventDefault();
      event.stopPropagation();
    };
    root.addEventListener("keydown", onKeyDown, true);
    return () => root.removeEventListener("keydown", onKeyDown, true);
  });

  const view = (label: string, value: View | undefined) => (
    <button
      type="button"
      class={VIEW}
      aria-pressed={props.tab.view === value ? "true" : "false"}
      onClick={() => setFileView(props.tab, value)}
    >
      {label}
    </button>
  );
  return (
    <div ref={root} class="flex min-h-0 min-w-0 flex-1 flex-col">
      <div class="flex min-h-10 shrink-0 items-center gap-1 border-b border-line px-2 touch:min-h-12 touch:px-1">
        <div class="flex shrink-0 gap-0.5" role="group" aria-label="View">
          {view("File", undefined)}
          <Show when={isMarkdown()}>{view("Preview", "preview")}</Show>
          {view("Diff", "diff")}
        </div>
        <span
          class="min-w-0 flex-1 truncate px-1 text-xs text-muted"
          title={state().content?.readOnly ? READ_ONLY[state().content!.readOnly!] : props.document.path}
        >
          {state().content?.readOnly ? READ_ONLY[state().content!.readOnly!] : props.tab.path}
        </span>
        <Show when={canEdit()}>
          <Show when={isTouch() && !typing() && props.tab.view === undefined}>
            <IconButton icon="icon-[carbon--edit]" label="Edit" onClick={() => setTyping(true)} />
          </Show>
          <Show when={editable() || state().unsaved}>
            <Button
              variant={state().unsaved ? "primary" : "secondary"}
              class="h-7! touch:h-10!"
              title={`Save (${shortcut("S")})`}
              disabled={!state().unsaved || state().saving}
              onClick={save}
            >
              <Show when={state().saving}>
                <Spinner />
              </Show>
              Save
            </Button>
          </Show>
        </Show>
        <Menu
          label="File options"
          items={[
            ...(props.tab.view === undefined && editor()
              ? [
                  {
                    label: "Find",
                    icon: "icon-[carbon--search]",
                    // After the menu gave the focus back.
                    onSelect: () => void setTimeout(() => editor()?.openSearch(), 50),
                  },
                ]
              : []),
            {
              label: "Wrap long lines",
              icon: "icon-[carbon--text-wrap]",
              checked: panel.wrap,
              onSelect: () => changePanel(draft => void (draft.wrap = !draft.wrap)),
            },
            {
              label: "Copy path",
              description: props.document.path,
              icon: "icon-[carbon--copy]",
              onSelect: () =>
                void attempt(
                  navigator.clipboard.writeText(props.document.path).then(() => showToast("info", "Copied")),
                ),
            },
          ]}
          class="inline-flex size-7 shrink-0 items-center justify-center rounded-md text-muted hover:bg-control hover:text-fg touch:size-11"
        >
          <span class="icon-[carbon--settings-adjust] size-4 touch:size-5" aria-hidden="true" />
        </Menu>
      </div>
      <Show when={state().conflict}>
        <div class="flex shrink-0 flex-wrap items-center gap-2 border-b border-line bg-control p-2 pl-3" role="alert">
          <span class="icon-[carbon--warning-alt] size-4 shrink-0 text-warning" aria-hidden="true" />
          <span class="min-w-40 flex-1">
            {state().gone
              ? "The file was deleted, and you have unsaved edits."
              : "The file changed on disk, and you have unsaved edits."}
          </span>
          <div class="ml-auto flex gap-2">
            <Button disabled={state().saving} onClick={() => props.document.revert()}>
              {state().gone ? "Discard edits" : "Reload"}
            </Button>
            <Button variant="danger" disabled={state().saving} onClick={() => void props.document.save(true)}>
              Overwrite
            </Button>
          </div>
        </div>
      </Show>
      <div class="relative flex min-h-0 flex-1 flex-col">
        <Switch
          fallback={
            <div class="flex flex-1 items-center justify-center text-muted">
              <Spinner />
            </div>
          }
        >
          <Match when={props.tab.view === "diff"}>
            <DiffView
              host={props.document.host}
              cwd={props.tab.cwd}
              path={props.document.path}
              part={props.tab.part}
              unsaved={state().unsaved}
              onSelect={setSelection}
            />
          </Match>
          <Match when={state().error}>{error => <Message text={error()} />}</Match>
          <Match when={state().gone && !state().unsaved}>
            <Message text="The file does not exist any more." />
          </Match>
          <Match when={isText() && props.tab.view === "preview" && isMarkdown()}>
            <Preview document={props.document} />
          </Match>
          <Match when={isText()}>
            <EditorView
              document={props.document}
              name={name()}
              editable={editable()}
              onEdit={keep}
              onSelect={setSelection}
              onReady={next => setEditor(() => next)}
            />
          </Match>
          <Match when={state().content?.kind === "image"}>
            <ImageView
              host={props.document.host}
              cwd={props.tab.cwd}
              path={props.document.path}
              name={name()}
              revision={state().content?.revision}
            />
          </Match>
          <Match when={state().content?.kind === "binary"}>
            <Message text="This is a binary file." />
          </Match>
          <Match when={state().content?.kind === "large"}>
            <Message text={`The file is too large to show (${megabytes(state().content!.size)}).`} />
          </Match>
        </Switch>
        <SendBar
          selection={selection()}
          send={send}
          cwd={props.tab.cwd}
          atTop={isTouch() && editable() && props.tab.view === undefined}
        />
      </div>
    </div>
  );
}

const megabytes = (size: number): string => `${(size / 1024 / 1024).toFixed(1)} MB`;

function Message(props: { text: string }) {
  return <p class="p-6 text-center text-muted">{props.text}</p>;
}

/** Rendered markdown, of the text being edited. */
function Preview(props: { document: FileDocument }) {
  const text = createMemo(() =>
    props.document.state.unsaved ? props.document.text() : (props.document.state.content?.text ?? ""),
  );
  return (
    <div class="min-h-0 flex-1 overflow-y-auto overscroll-contain" tabindex="0" role="region" aria-label="Preview">
      <Markdown text={withoutFrontMatter(text())} class="mx-auto max-w-chat px-4 py-4" />
    </div>
  );
}

const withoutFrontMatter = (text: string): string => text.replace(/^\uFEFF?---\n[\s\S]*?\n---\n/, "");
