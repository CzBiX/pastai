import { Dialog } from "@kobalte/core/dialog";
import { createEffect, createMemo, createSignal, For, Show, useContext } from "solid-js";
import type { Block } from "../../protocol.gen";
import { IconButton } from "../../ui/button";
import { closeOnBack } from "../../ui/close-on-back";
import { Spinner } from "../../ui/spinner";
import { TranscriptContext } from "./context";

export const imageRefs = (blocks: readonly Block[] | undefined): string[] =>
  (blocks ?? []).flatMap(block => (block.type === "image" && block.ref ? [block.ref] : []));

export function Images(props: { refs: string[]; class?: string }) {
  return (
    <Show when={props.refs.length > 0}>
      <div class={["flex flex-wrap gap-2", props.class]}>
        <For each={props.refs}>{ref => <Thumbnail image={ref} />}</For>
      </div>
    </Show>
  );
}

function Thumbnail(props: { image: string }) {
  const transcript = useContext(TranscriptContext);
  const [url, setUrl] = createSignal<string>();
  const [failed, setFailed] = createSignal(false);
  const [tries, setTries] = createSignal(0);
  const online = createMemo(() => transcript.session.host.connection.status() === "online");
  createEffect(
    () => ({ ref: props.image, online: online(), tries: tries() }),
    ({ ref }) => {
      let current = true;
      setFailed(false);
      transcript.session.image({ ref }).then(
        value => current && setUrl(value),
        () => current && setFailed(true),
      );
      return () => (current = false);
    },
  );
  // A fixed size, so loading moves nothing.
  return (
    <button
      type="button"
      aria-label={failed() ? "Reload image" : "Enlarge image"}
      disabled={!url() && !failed()}
      class="flex size-28 items-center justify-center overflow-hidden rounded-lg border border-line bg-raised text-muted"
      onClick={() => (url() ? transcript.zoom(url()!) : setTries(count => count + 1))}
    >
      <Show
        when={url()}
        fallback={
          <Show when={failed()} fallback={<Spinner />}>
            <span class="text-xs">
              Could not load the image
              <br />
              Tap to retry
            </span>
          </Show>
        }
      >
        {src => <img src={src()} alt="" class="size-full object-cover" />}
      </Show>
    </button>
  );
}

export function ImageViewer(props: { url: string | undefined; onClose: () => void }) {
  closeOnBack(
    () => props.url !== undefined,
    () => props.onClose(),
  );
  return (
    <Dialog open={props.url !== undefined} onOpenChange={open => !open && props.onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay class="fixed inset-0 z-40 bg-black/80" />
        <Dialog.Content
          class="fixed inset-0 z-50 flex items-center justify-center p-4 outline-none"
          onClick={() => props.onClose()}
        >
          <Dialog.Title class="sr-only">Image</Dialog.Title>
          <img src={props.url} alt="Image" class="max-h-full max-w-full object-contain" />
          <IconButton
            icon="icon-[carbon--close]"
            label="Close"
            class="absolute top-[max(12px,env(safe-area-inset-top))] right-3 bg-raised"
            onClick={() => props.onClose()}
          />
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog>
  );
}
