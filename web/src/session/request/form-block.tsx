import { createEffect, createMemo, createSignal, For, Show } from "solid-js";
import { Dynamic } from "@solidjs/web";
import type { FormBlock, Span } from "../../lib/form";
import type { Session } from "../../state/host";
import { Sheet } from "../../ui/sheet";
import { Spinner } from "../../ui/spinner";

const STYLES = {
  code: "rounded-sm bg-control-strong/60 px-1 py-px font-mono text-[0.92em]",
  strong: "font-semibold",
  em: "italic",
  mark: "rounded-sm bg-warning/25 px-0.5 text-fg",
};

export function Spans(props: { spans: readonly Span[] }) {
  return (
    <For each={props.spans}>
      {span =>
        span.style ? (
          <Dynamic component={span.style} class={STYLES[span.style]}>
            {span.text}
          </Dynamic>
        ) : (
          span.text
        )
      }
    </For>
  );
}

/** A block of a form that asks nothing. */
export function BlockView(props: { block: FormBlock; session: Session }) {
  // Blocks are plain parsed data, so the kind never changes.
  const view = createMemo(() => {
    const { block } = props;
    switch (block.kind) {
      case "text":
        return (
          <p class={["break-words whitespace-pre-line", { "font-medium": block.heading }]}>
            <Spans spans={block.spans} />
          </p>
        );
      case "list":
        return (
          <Dynamic
            component={block.ordered ? "ol" : "ul"}
            class={["flex flex-col gap-1 pl-5", block.ordered ? "list-decimal" : "list-disc"]}
          >
            <For each={block.items}>
              {item => (
                <li class="break-words marker:text-muted">
                  <Spans spans={item} />
                </li>
              )}
            </For>
          </Dynamic>
        );
      case "pre":
        return (
          <pre
            tabindex="0"
            class="max-h-80 overflow-auto rounded-md border border-line bg-bg px-2.5 py-2 font-mono text-[13px] leading-5"
          >
            {block.text}
          </pre>
        );
      case "table":
        return <Table rows={block.rows} headerRows={block.headerRows} />;
      case "image":
        return <Picture src={block.src} alt={block.alt} session={props.session} />;
    }
  });
  return <>{view()}</>;
}

function Table(props: { rows: Span[][][]; headerRows: number }) {
  return (
    <div class="overflow-x-auto rounded-md border border-line" tabindex="0" role="group" aria-label="Table">
      <table class="w-full border-collapse text-left">
        <Show when={props.headerRows > 0}>
          <thead class="bg-control">
            <For each={props.rows.slice(0, props.headerRows)}>
              {row => (
                <tr>
                  <For each={row}>
                    {cell => (
                      <th scope="col" class="px-2.5 py-1.5 font-medium">
                        <Spans spans={cell} />
                      </th>
                    )}
                  </For>
                </tr>
              )}
            </For>
          </thead>
        </Show>
        <tbody>
          <For each={props.rows.slice(props.headerRows)}>
            {row => (
              <tr class="border-t border-line first:border-t-0">
                <For each={row}>
                  {cell => (
                    <td class="min-w-20 px-2.5 py-1.5 align-top break-words whitespace-pre-line">
                      <Spans spans={cell} />
                    </td>
                  )}
                </For>
              </tr>
            )}
          </For>
        </tbody>
      </table>
    </div>
  );
}

/** Where a picture comes from: the web and `data:` load as they are, a file comes through the daemon. */
function pictureUrl(session: Session, src: string): string | Promise<string> {
  if (/^(https?:|data:)/i.test(src)) return src;
  return session.image({
    path: /^file:/i.test(src) && URL.canParse(src) ? decodeURIComponent(new URL(src).pathname) : src,
  });
}

function Picture(props: { src: string; alt: string; session: Session }) {
  const [url, setUrl] = createSignal<string>();
  const [failed, setFailed] = createSignal(false);
  const [open, setOpen] = createSignal(false);
  // Plain copies for callbacks: of the state, and of which load is the latest.
  let broken = false;
  let latest = 0;
  const fail = () => {
    broken = true;
    setFailed(true);
  };
  const load = async (session: Session, src: string): Promise<void> => {
    const attempt = ++latest;
    broken = false;
    setFailed(false);
    setUrl(undefined);
    try {
      const loaded = await pictureUrl(session, src);
      if (attempt === latest) setUrl(loaded);
    } catch {
      if (attempt === latest) fail();
    }
  };
  createEffect(
    () => ({ session: props.session, src: props.src }),
    ({ session, src }) => {
      void load(session, src);
      return () => {
        latest++;
      };
    },
  );
  const online = createMemo(() => props.session.host.connection.status() === "online");
  createEffect(
    () => ({ online: online(), session: props.session, src: props.src }),
    next => {
      if (next.online && broken) void load(next.session, next.src);
    },
  );
  // Drawings are made for a light page.
  const paper = () => ({ "bg-white p-2": /^data:image\/svg/i.test(props.src) });
  return (
    <Show
      when={!failed()}
      fallback={
        <button
          type="button"
          class="flex max-w-full items-center gap-1.5 self-start rounded-md text-left text-muted hover:text-fg touch:min-h-11"
          onClick={() => void load(props.session, props.src)}
        >
          <span class="icon-[carbon--image] size-4 shrink-0" aria-hidden="true" />
          <span class="min-w-0 break-words">Could not load the image, tap to retry{props.alt && `: ${props.alt}`}</span>
        </button>
      }
    >
      <Show when={url()} fallback={<Spinner />}>
        {src => (
          <>
            <button
              type="button"
              class="max-w-full self-start overflow-hidden rounded-md border border-line hover:border-muted"
              aria-label={`Enlarge image: ${props.alt}`}
              onClick={() => setOpen(true)}
            >
              <img
                src={src()}
                alt={props.alt}
                referrerpolicy="no-referrer"
                class={["max-h-72 max-w-full object-contain", paper()]}
                onError={fail}
              />
            </button>
            <Sheet
              open={open()}
              onOpenChange={setOpen}
              title={props.alt || "Image"}
              class="w-auto! max-w-[min(1200px,100%)]!"
            >
              <img
                src={src()}
                alt={props.alt}
                referrerpolicy="no-referrer"
                class={["mx-auto max-w-full rounded-md", paper()]}
              />
            </Sheet>
          </>
        )}
      </Show>
    </Show>
  );
}
