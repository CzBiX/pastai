import { Dialog } from "@kobalte/core/dialog";
import { createEffect, createMemo, createSignal, For, Show, useContext } from "solid-js";
import type { Block } from "../../protocol.gen";
import { IconButton } from "../../ui/button";
import { closeOnBack } from "../../ui/close-on-back";
import { Spinner } from "../../ui/spinner";
import { TranscriptContext } from "./context";

/** How far a finger moves to the side to get to the next image. */
const SWIPE = 50;

/** An image shown large, and those one can go on to from it, each once. */
export interface Zoomed {
  ref: string;
  refs: readonly string[];
}

export const imageRefs = (blocks: readonly Block[] | undefined): string[] =>
  (blocks ?? []).flatMap(block => (block.type === "image" && block.ref ? [block.ref] : []));

/** `gallery`: the images to go through once one is enlarged, when there are more than these. */
export function Images(props: { refs: string[]; gallery?: string[]; class?: string }) {
  const transcript = useContext(TranscriptContext);
  return (
    <Show when={props.refs.length > 0}>
      <div class={["flex flex-wrap gap-2", props.class]}>
        <For each={props.refs}>
          {ref => (
            <Thumbnail
              image={ref}
              onOpen={() => transcript.zoom({ ref, refs: [...new Set(props.gallery ?? props.refs)] })}
            />
          )}
        </For>
      </div>
    </Show>
  );
}

/** Loads an image, again when the connection is back. */
function createImage(ref: () => string) {
  const transcript = useContext(TranscriptContext);
  const [url, setUrl] = createSignal<string>();
  const [failed, setFailed] = createSignal(false);
  const [tries, setTries] = createSignal(0);
  const online = createMemo(() => transcript.session.host.connection.status() === "online");
  createEffect(
    () => ({ ref: ref(), online: online(), tries: tries() }),
    source => {
      let current = true;
      setFailed(false);
      transcript.session.image({ ref: source.ref }).then(
        value => current && setUrl(value),
        () => current && setFailed(true),
      );
      return () => (current = false);
    },
  );
  return { url, failed, retry: () => setTries(count => count + 1) };
}

function Thumbnail(props: { image: string; onOpen: () => void }) {
  const { url, failed, retry } = createImage(() => props.image);
  // A fixed size, so loading moves nothing.
  return (
    <button
      type="button"
      aria-label={failed() ? "Reload image" : "Enlarge image"}
      disabled={!url() && !failed()}
      class="flex size-28 items-center justify-center overflow-hidden rounded-lg border border-line bg-raised text-muted"
      onClick={() => (url() ? props.onOpen() : retry())}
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

/** Shows an image large. With several, the arrow keys, a swipe and the row of thumbnails change it. */
export function ImageViewer(props: { zoomed: Zoomed | undefined; onShow: (ref: string) => void; onClose: () => void }) {
  closeOnBack(
    () => props.zoomed !== undefined,
    () => props.onClose(),
  );
  const refs = () => props.zoomed?.refs ?? [];
  const several = () => refs().length > 1;
  const index = () => refs().indexOf(props.zoomed?.ref ?? "");
  const position = () => (several() ? `Image ${index() + 1} of ${refs().length}` : "Image");
  /** The first image follows the last. */
  const step = (by: number) => {
    if (several()) props.onShow(refs()[(index() + by + refs().length) % refs().length]!);
  };
  const onKeyDown = (event: KeyboardEvent) => {
    const by = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
    if (!by || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    event.preventDefault();
    step(by);
  };
  let touch: { x: number; y: number } | undefined;
  const onTouchStart = (event: TouchEvent) => {
    const { clientX: x, clientY: y } = event.touches[0]!;
    // Two fingers zoom, and one moves around in what is zoomed.
    touch = event.touches.length === 1 && (window.visualViewport?.scale ?? 1) <= 1.01 ? { x, y } : undefined;
  };
  const onTouchEnd = (event: TouchEvent) => {
    if (!touch) return;
    const { clientX, clientY } = event.changedTouches[0]!;
    const [x, y] = [clientX - touch.x, clientY - touch.y];
    touch = undefined;
    if (Math.abs(x) >= SWIPE && Math.abs(x) > Math.abs(y)) step(x < 0 ? 1 : -1);
  };
  return (
    <Dialog open={props.zoomed !== undefined} onOpenChange={open => !open && props.onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay class="fixed inset-0 z-40 bg-black/80" />
        <Dialog.Content
          class="fixed inset-0 z-50 flex flex-col gap-3 p-4 pb-[max(16px,env(safe-area-inset-bottom))] outline-none"
          onKeyDown={onKeyDown}
          onClick={event => {
            if (!(event.target as Element).closest("button, ul")) props.onClose();
          }}
        >
          <Dialog.Title class="sr-only" aria-live="polite">
            {position()}
          </Dialog.Title>
          <div
            class="relative flex min-h-0 flex-1 items-center justify-center"
            onTouchStart={onTouchStart}
            onTouchEnd={onTouchEnd}
            onTouchCancel={() => (touch = undefined)}
          >
            <Show when={props.zoomed?.ref} keyed>
              {ref => <LargeImage image={ref} label={position()} />}
            </Show>
            <Show when={several()}>
              <IconButton
                icon="icon-[carbon--chevron-left]"
                label="Previous image"
                class="absolute left-0 bg-raised opacity-50 can-hover:hover:opacity-100"
                onClick={() => step(-1)}
              />
              <IconButton
                icon="icon-[carbon--chevron-right]"
                label="Next image"
                class="absolute right-0 bg-raised opacity-50 can-hover:hover:opacity-100"
                onClick={() => step(1)}
              />
            </Show>
          </div>
          <Show when={several()}>
            <ul class="mx-auto flex max-w-full shrink-0 gap-2 overflow-x-auto p-1" aria-label="Images">
              <For each={refs()}>
                {(ref, at) => (
                  <GalleryThumbnail
                    image={ref}
                    label={`Image ${at() + 1}`}
                    current={ref === props.zoomed?.ref}
                    onSelect={() => props.onShow(ref)}
                  />
                )}
              </For>
            </ul>
          </Show>
          <IconButton
            icon="icon-[carbon--close]"
            label="Close"
            class="absolute top-[max(12px,env(safe-area-inset-top))] right-3 bg-raised opacity-50 can-hover:hover:opacity-100"
            onClick={() => props.onClose()}
          />
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog>
  );
}

function LargeImage(props: { image: string; label: string }) {
  const { url, failed, retry } = createImage(() => props.image);
  return (
    <Show
      when={url()}
      fallback={
        <Show when={failed()} fallback={<Spinner class="size-6 text-white" />}>
          <button type="button" class="rounded-lg bg-raised px-4 py-3 text-muted" onClick={retry}>
            Could not load the image
            <br />
            Tap to retry
          </button>
        </Show>
      }
    >
      {src => <img src={src()} alt={props.label} class="max-h-full max-w-full object-contain" />}
    </Show>
  );
}

function GalleryThumbnail(props: { image: string; label: string; current: boolean; onSelect: () => void }) {
  let button!: HTMLButtonElement;
  const { url, failed } = createImage(() => props.image);
  createEffect(
    () => props.current,
    current => {
      if (current) button.scrollIntoView({ block: "nearest", inline: "center" });
    },
  );
  return (
    <li class="shrink-0">
      <button
        ref={button}
        type="button"
        aria-label={props.label}
        aria-current={props.current ? "true" : undefined}
        class={[
          "flex size-14 items-center justify-center overflow-hidden rounded-md bg-raised text-muted",
          props.current ? "ring-2 ring-white" : "opacity-60 can-hover:hover:opacity-100",
        ]}
        onClick={() => props.onSelect()}
      >
        <Show
          when={url()}
          fallback={
            <Show when={failed()} fallback={<Spinner />}>
              <span class="icon-[carbon--error] size-4" aria-hidden="true" />
            </Show>
          }
        >
          {src => <img src={src()} alt="" class="size-full object-cover" />}
        </Show>
      </button>
    </li>
  );
}
