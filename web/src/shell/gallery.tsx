import { createEffect, createMemo, createSignal, Show } from "solid-js";
import type { ImagesResult, SessionImage } from "../protocol.gen";
import { ImageViewer, type Shot } from "../session/transcript/images";
import { fullTime } from "../session/transcript/text";
import { toolLook } from "../session/transcript/tools";
import { showTab } from "../state/app";
import { sessionTab } from "../state/layout";
import { showToast } from "../state/toast";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { gallery, type GalleryState, setGallery } from "./gallery-state";

interface Entry extends Shot {
  /** Unknown until the images of the session are here. */
  origin?: SessionImage;
}

interface View {
  of: GalleryState;
  images: Entry[];
  /** Index of the image at place 0. */
  start: number;
  place: number;
  loading?: boolean;
  error?: string;
}

const caption = ({ toolCallId, intent, toolName, kind }: SessionImage): string =>
  toolCallId ? intent || toolLook(toolName ?? "").label : kind === "user" ? "Your message" : "Message";

/** The images, oldest first, each once for what it comes from. */
function entriesOf(images: readonly SessionImage[]): Entry[] {
  const entries = new Map<string, Entry>();
  for (const origin of images) {
    const source = origin.toolCallId ?? origin.itemId;
    const key = `${source} ${origin.ref}`;
    if (!entries.has(key)) entries.set(key, { ref: origin.ref, source, origin });
  }
  return [...entries.values()];
}

/** All images of a session, one of them large; each leads to where the conversation has it. */
export function Gallery() {
  const [loaded, setLoaded] = createSignal<View>();
  const [tries, setTries] = createSignal(0);
  const view = createMemo<View | undefined>(() => {
    const of = gallery();
    if (!of) return undefined;
    const last = loaded();
    if (last?.of === of) return last;
    // The image is there at once, and the others join it.
    return { of, images: of.from ? [of.from] : [], start: 0, place: 0, loading: true };
  });
  // The list stays as it is while it is open: new images must not move it.
  createEffect(
    () => ({ of: gallery(), tries: tries() }),
    ({ of }) => {
      if (!of) return setLoaded(undefined);
      const { session, from } = of;
      let current = true;
      session.call<ImagesResult>("images").then(
        result => {
          if (!current) return;
          const images = entriesOf(result.images);
          const start = from
            ? images.findIndex(({ ref, source }) => ref === from.ref && source === from.source)
            : images.length - 1;
          // Not in the conversation any more, so alone.
          if (from && start < 0) setLoaded({ of, images: [from], start: 0, place: 0 });
          else setLoaded({ of, images, start, place: 0 });
        },
        (failure: Error) => {
          if (!current) return;
          setLoaded({ of, images: from ? [from] : [], start: 0, place: 0, error: failure.message });
          if (from) showToast("error", failure.message);
        },
      );
      return () => (current = false);
    },
  );

  const retry = () => {
    setLoaded(undefined);
    setTries(count => count + 1);
  };
  const goTo = (image: SessionImage) => {
    const { session } = gallery()!;
    setGallery(undefined);
    // The tab can be behind others, or was closed on another device.
    showTab(sessionTab(session.host.id, session.id));
    session.goTo(image);
  };

  return (
    <ImageViewer
      session={view()?.of.session}
      zoomed={view()}
      loading={view()?.loading}
      caption={index => (
        <Show when={view()?.images[index]?.origin}>
          {image => (
            <Button
              class="max-w-full min-w-0"
              title={`${caption(image())}\n${fullTime(image().time)}`}
              onClick={() => goTo(image())}
            >
              <span
                class={[
                  "size-4 shrink-0",
                  image().toolCallId ? toolLook(image().toolName ?? "").icon : "icon-[carbon--chat]",
                ]}
                aria-hidden="true"
              />
              <span class="min-w-0 truncate">{caption(image())}</span>
              <span class="shrink-0 text-muted">{image().toolCallId ? "Go to tool call" : "Go to message"}</span>
              <span class="icon-[carbon--arrow-right] size-4 shrink-0" aria-hidden="true" />
            </Button>
          )}
        </Show>
      )}
      onShow={place => setLoaded(before => before && { ...before, place })}
      onClose={() => setGallery(undefined)}
    >
      <Show when={!view()?.loading} fallback={<Spinner class="size-6 text-white" />}>
        <Show when={view()?.error} fallback={<p class="text-white">No images in this session</p>}>
          {message => (
            <div role="alert" class="flex flex-col items-center gap-3 text-white">
              <p class="min-w-0 break-words">{message()}</p>
              <Button onClick={retry}>Retry</Button>
            </div>
          )}
        </Show>
      </Show>
    </ImageViewer>
  );
}
