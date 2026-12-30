import { Dialog } from "@kobalte/core/dialog";
import type { JSX } from "@solidjs/web";
import { createEffect, createMemo, createSignal, For, onSettled, Show, useContext } from "solid-js";
import type { Block } from "../../protocol.gen";
import { setGallery } from "../../shell/gallery-state";
import type { Session } from "../../state/host";
import { IconButton } from "../../ui/button";
import { closeOnBack } from "../../ui/close-on-back";
import { Spinner } from "../../ui/spinner";
import { TranscriptContext } from "./context";

/** How far a finger moves to the side to get to the next image. */
const SWIPE = 50;

/** How far a finger moves before its direction counts. */
const SLOP = 8;

export interface Shot {
  ref: string;
  /** What the image comes from: the id of a tool call, or of the item for other images. */
  source: string;
}

/** The images of the viewer, those of a source next to each other, and which of them shows. */
export interface Zoomed {
  images: readonly Shot[];
  /** Index of the image at place 0. */
  start: number;
  /** Goes on beyond both ends of `images`, which repeat: the first image follows the last. */
  place: number;
}

export const imageRefs = (blocks: readonly Block[] | undefined): string[] =>
  (blocks ?? []).flatMap(block => (block.type === "image" && block.ref ? [block.ref] : []));

/** Images from `source`; enlarging one opens all of the session. */
export function Images(props: { refs: string[]; source: string; class?: string }) {
  const transcript = useContext(TranscriptContext);
  return (
    <Show when={props.refs.length > 0}>
      <div class={["flex flex-wrap gap-2", props.class]}>
        <For each={props.refs}>
          {ref => (
            <Thumbnail
              session={transcript.session}
              image={ref}
              onOpen={() => setGallery({ session: transcript.session, from: { ref, source: props.source } })}
            />
          )}
        </For>
      </div>
    </Show>
  );
}

/** Whether an element has been in view: a gallery can have more images than should be loaded at once. */
function createSeen(element: () => Element): () => boolean {
  const [seen, setSeen] = createSignal(false);
  onSettled(() => {
    const observer = new IntersectionObserver(entries => {
      if (!entries.some(entry => entry.isIntersecting)) return;
      setSeen(true);
      observer.disconnect();
    });
    observer.observe(element());
    return () => observer.disconnect();
  });
  return seen;
}

/** Loads an image once there is a `ref`, again when the connection is back. */
function createImage(session: () => Session, ref: () => string | undefined) {
  const [url, setUrl] = createSignal<string>();
  const [failed, setFailed] = createSignal(false);
  const [tries, setTries] = createSignal(0);
  const online = createMemo(() => session().host.connection.status() === "online");
  createEffect(
    () => ({ session: session(), ref: ref(), online: online(), tries: tries() }),
    source => {
      if (!source.ref) return;
      let current = true;
      setFailed(false);
      source.session.image({ ref: source.ref }).then(
        value => current && setUrl(value),
        () => current && setFailed(true),
      );
      return () => (current = false);
    },
  );
  return { url, failed, retry: () => setTries(count => count + 1) };
}

function Thumbnail(props: { session: Session; image: string; onOpen: () => void }) {
  let button!: HTMLButtonElement;
  const seen = createSeen(() => button);
  const { url, failed, retry } = createImage(
    () => props.session,
    () => (seen() ? props.image : undefined),
  );
  return (
    <button
      ref={button}
      type="button"
      aria-label={failed() ? "Reload image" : "Enlarge image"}
      disabled={!url() && !failed()}
      class="flex size-28 items-center justify-center overflow-hidden rounded-lg border border-line bg-raised text-muted hover:border-muted hover:text-fg"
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
export function ImageViewer(props: {
  /** Set while `zoomed` is. */
  session: Session | undefined;
  zoomed: Zoomed | undefined;
  /** More images are on their way: what they add below has its room already. */
  loading?: boolean;
  /** What stands below the image at an index of the images. */
  caption: (index: number) => JSX.Element;
  onShow: (place: number) => void;
  onClose: () => void;
  /** Shows while there are no images. */
  children: JSX.Element;
}) {
  closeOnBack(
    () => props.zoomed !== undefined,
    () => props.onClose(),
  );
  const images = () => props.zoomed?.images ?? [];
  const several = () => images().length > 1;
  const place = () => props.zoomed?.place ?? 0;
  const indexOf = (at: number) => {
    const { length } = images();
    return (((at + (props.zoomed?.start ?? 0)) % length) + length) % length;
  };
  const index = () => indexOf(place());
  const position = () =>
    several() ? `Image ${index() + 1} of ${images().length}` : images().length === 1 ? "Image" : "Gallery";
  /** The places that are drawn: the neighbors come into view during a swipe. */
  const slides = createMemo(() => {
    if (images().length === 0) return [];
    return several() ? [place() - 1, place(), place() + 1] : [place()];
  });
  /** How far the images are from their place, in pixels, and whether they glide to where they belong. */
  const [shift, setShift] = createSignal({ x: 0, glide: false });
  const show = (at: number, glide = false) => {
    setShift({ x: 0, glide });
    props.onShow(at);
  };
  const step = (by: number) => {
    if (several()) show(place() + by);
  };
  const onKeyDown = (event: KeyboardEvent) => {
    const by = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
    if (!by || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    event.preventDefault();
    step(by);
  };
  let strip!: HTMLDivElement;
  /** `from`: the shift when the finger came down, as the images may still have been gliding. */
  let touch: { x: number; y: number; from: number; sideways: boolean } | undefined;
  const settle = () => {
    touch = undefined;
    setShift({ x: 0, glide: true });
  };
  const onTouchStart = (event: TouchEvent) => {
    // Two fingers zoom, and one moves around in what is zoomed.
    if (!several() || event.touches.length > 1 || (window.visualViewport?.scale ?? 1) > 1.01) {
      if (touch) settle();
      return;
    }
    const { clientX: x, clientY: y } = event.touches[0]!;
    const from =
      strip.getBoundingClientRect().left -
      strip.parentElement!.getBoundingClientRect().left +
      place() * strip.offsetWidth;
    touch = { x, y, from, sideways: false };
    setShift({ x: from, glide: false });
  };
  const onTouchMove = (event: TouchEvent) => {
    if (!touch) return;
    const { clientX, clientY } = event.touches[0]!;
    const [x, y] = [clientX - touch.x, clientY - touch.y];
    if (!touch.sideways) {
      if (Math.hypot(x, y) < SLOP) return;
      if (Math.abs(x) <= Math.abs(y)) return settle();
      touch.sideways = true;
    }
    setShift({ x: touch.from + x, glide: false });
  };
  const onTouchEnd = (event: TouchEvent) => {
    if (!touch) return;
    const x = event.changedTouches[0]!.clientX - touch.x;
    const { sideways } = touch;
    settle();
    if (sideways && Math.abs(x) >= SWIPE) show(place() + (x < 0 ? 1 : -1), true);
  };
  return (
    <Dialog open={props.zoomed !== undefined} onOpenChange={open => !open && props.onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay class="fixed inset-0 z-50 bg-black/80" />
        {/* Takes the focus itself: the buttons can be replaced as the images arrive, before one would get it. */}
        <Dialog.Content
          onOpenAutoFocus={event => {
            event.preventDefault();
            (event.currentTarget as HTMLElement).focus();
          }}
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
            onTouchMove={onTouchMove}
            onTouchEnd={onTouchEnd}
            onTouchCancel={() => touch && settle()}
          >
            {/* As wide as the screen, so that images leave it at its edge. */}
            <div class="absolute inset-y-0 -right-4 -left-4 overflow-x-clip">
              <div
                ref={strip}
                class={["size-full", { "transition-transform duration-250 ease-out": shift().glide }]}
                style={{ transform: `translateX(calc(${-100 * place()}% + ${shift().x}px))` }}
              >
                <For each={slides()}>
                  {at => (
                    <div
                      class="absolute inset-y-0 flex w-full items-center justify-center px-4"
                      style={{ left: `${100 * at}%` }}
                      inert={at !== place()}
                    >
                      <LargeImage
                        session={props.session!}
                        image={images()[indexOf(at)]!.ref}
                        label={`Image ${indexOf(at) + 1}`}
                      />
                    </div>
                  )}
                </For>
              </div>
            </div>
            <Show when={props.zoomed && images().length === 0}>
              <div class="relative">{props.children}</div>
            </Show>
            <Show when={several()}>
              <IconButton
                icon="icon-[carbon--chevron-left]"
                label="Previous image"
                class="absolute left-0 bg-raised opacity-50 hover:bg-control-strong! hover:opacity-100"
                onClick={() => step(-1)}
              />
              <IconButton
                icon="icon-[carbon--chevron-right]"
                label="Next image"
                class="absolute right-0 bg-raised opacity-50 hover:bg-control-strong! hover:opacity-100"
                onClick={() => step(1)}
              />
            </Show>
          </div>
          <Show when={images().length > 0}>
            <div class="flex min-h-8 shrink-0 justify-center touch:min-h-10">{props.caption(index())}</div>
          </Show>
          <Show when={several() || props.loading}>
            <ul class="mx-auto flex h-16 max-w-full shrink-0 gap-2 overflow-x-auto p-1" aria-label="Images">
              <For each={images()}>
                {(shot, at) => (
                  <GalleryThumbnail
                    session={props.session!}
                    image={shot.ref}
                    apart={at() > 0 && images()[at() - 1]!.source !== shot.source}
                    label={`Image ${at() + 1}`}
                    current={at() === index()}
                    onSelect={() => show(at() - props.zoomed!.start)}
                  />
                )}
              </For>
            </ul>
          </Show>
          <IconButton
            icon="icon-[carbon--close]"
            label="Close"
            class="absolute top-[max(12px,env(safe-area-inset-top))] right-3 bg-raised opacity-50 hover:bg-control-strong! hover:opacity-100"
            onClick={() => props.onClose()}
          />
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog>
  );
}

function LargeImage(props: { session: Session; image: string; label: string }) {
  const { url, failed, retry } = createImage(
    () => props.session,
    () => props.image,
  );
  return (
    <Show
      when={url()}
      fallback={
        <Show when={failed()} fallback={<Spinner class="size-6 text-white" />}>
          <button type="button" class="rounded-lg bg-raised px-4 py-3 text-muted hover:text-fg" onClick={retry}>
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

function GalleryThumbnail(props: {
  session: Session;
  image: string;
  label: string;
  current: boolean;
  /** Comes from something else than the image before it. */
  apart: boolean;
  onSelect: () => void;
}) {
  let button!: HTMLButtonElement;
  const seen = createSeen(() => button);
  const { url, failed } = createImage(
    () => props.session,
    () => (seen() ? props.image : undefined),
  );
  createEffect(
    () => props.current,
    current => {
      if (current) button.scrollIntoView({ block: "nearest", inline: "center" });
    },
  );
  return (
    <li class={["shrink-0", { "ml-1 border-l-2 border-white/40 pl-3": props.apart }]}>
      <button
        ref={button}
        type="button"
        aria-label={props.label}
        aria-current={props.current ? "true" : undefined}
        class={[
          "flex size-14 items-center justify-center overflow-hidden rounded-md bg-raised text-muted",
          props.current ? "ring-2 ring-white" : "opacity-60 hover:opacity-100",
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
