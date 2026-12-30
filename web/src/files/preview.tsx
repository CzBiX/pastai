import { createEffect, createMemo, createSignal, Match, Show, Switch } from "solid-js";
import { staticPage } from "../lib/static-page";
import { Markdown } from "../session/transcript/markdown";
import type { FileDocument } from "../state/document";
import { TableView } from "./table-view";

type PreviewKind = "markdown" | "table" | "svg" | "html";

const KINDS: [RegExp, PreviewKind][] = [
  [/\.(?:md|markdown|mdown)$/i, "markdown"],
  [/\.(?:csv|tsv|tab)$/i, "table"],
  [/\.svg$/i, "svg"],
  [/\.html?$/i, "html"],
];

/** How a text file can be shown besides its text, if at all. */
export const previewKind = (name: string): PreviewKind | undefined =>
  KINDS.find(([pattern]) => pattern.test(name))?.[1];

/** What a file looks like, from the text being edited. */
export function Preview(props: { document: FileDocument; name: string; kind: PreviewKind }) {
  const text = createMemo(() =>
    props.document.state.unsaved ? props.document.text() : (props.document.state.content?.text ?? ""),
  );
  return (
    <Switch>
      <Match when={props.kind === "markdown"}>
        <div class="min-h-0 flex-1 overflow-y-auto overscroll-contain" tabindex="0" role="region" aria-label="Preview">
          <Markdown text={withoutFrontMatter(text())} class="mx-auto max-w-chat px-4 py-4" />
        </div>
      </Match>
      <Match when={props.kind === "table"}>
        <TableView text={text()} delimiter={/\.csv$/i.test(props.name) ? undefined : "\t"} />
      </Match>
      <Match when={props.kind === "svg"}>
        <SvgPreview text={text()} name={props.name} />
      </Match>
      <Match when={props.kind === "html"}>
        <HtmlPreview text={text()} name={props.name} />
      </Match>
    </Switch>
  );
}

const withoutFrontMatter = (text: string): string => text.replace(/^\uFEFF?---\n[\s\S]*?\n---\n/, "");

/** As an image, in which a browser runs no scripts and loads nothing from elsewhere. */
function SvgPreview(props: { text: string; name: string }) {
  const [url, setUrl] = createSignal<string>();
  const [failed, setFailed] = createSignal(false);
  createEffect(
    () => props.text,
    text => {
      // The charset comes before the one the file declares: the text was decoded already.
      const shown = URL.createObjectURL(new Blob([text], { type: "image/svg+xml;charset=utf-8" }));
      setUrl(shown);
      setFailed(false);
      return () => URL.revokeObjectURL(shown);
    },
  );
  return (
    <div class="flex min-h-0 flex-1 items-center justify-center overflow-auto p-4">
      <Show when={!failed()} fallback={<p class="text-muted">This is not a valid SVG image.</p>}>
        <Show when={url()}>
          {src => (
            // The pattern keeps both dark and light drawings visible. Icons are enlarged.
            <img
              src={src()}
              alt={props.name}
              class="max-h-full min-h-32 max-w-full min-w-32 bg-[repeating-conic-gradient(#d4d4d8_0_25%,#fff_0_50%)] bg-size-[16px_16px] object-contain"
              onError={() => setFailed(true)}
            />
          )}
        </Show>
      </Show>
    </div>
  );
}

function HtmlPreview(props: { text: string; name: string }) {
  const page = createMemo(() => staticPage(props.text));
  return (
    <>
      <Show when={page().limited}>
        <p class="shrink-0 border-b border-line px-3 py-1 text-xs text-muted">
          Static preview: scripts and other files are not loaded.
        </p>
      </Show>
      <iframe
        class="min-h-0 w-full flex-1 border-0 bg-white scheme-light"
        title={`Preview of ${props.name}`}
        sandbox="allow-popups allow-popups-to-escape-sandbox"
        srcdoc={page().html}
      />
    </>
  );
}
