import {
  elementScroll,
  observeElementOffset,
  observeElementRect,
  type VirtualItem,
  Virtualizer,
  type VirtualizerOptions,
} from "@tanstack/virtual-core";
import { createEffect, createSignal, onFlush, onSettled } from "solid-js";

type Options = VirtualizerOptions<HTMLElement, HTMLElement, string>;
export type VirtualOptions = Pick<Options, "count" | "getScrollElement" | "estimateSize"> & Partial<Options>;

/** Solid 2 binding of @tanstack/virtual-core; `options` is tracked, `onView` runs when a new view is in the page. */
export function createVirtualizer(options: () => VirtualOptions, onView?: () => void) {
  const [view, setView] = createSignal<{ items: VirtualItem<string>[]; size: number }>({ items: [], size: 0 });
  const sync = () => setView({ items: virtualizer.getVirtualItems(), size: virtualizer.getTotalSize() });
  const complete = (own: VirtualOptions): Options => ({
    observeElementRect,
    observeElementOffset,
    scrollToFn: elementScroll,
    onChange: sync,
    ...own,
  });
  const virtualizer = new Virtualizer<HTMLElement, HTMLElement, string>(
    complete({ count: 0, getScrollElement: () => null, estimateSize: () => 0 }),
  );
  createEffect(options, own => {
    virtualizer.setOptions(complete(own));
    sync();
  });
  // Scroll writes need the size and rows of the view in the DOM first. They can change the view again.
  createEffect(view, () =>
    onFlush(() => {
      virtualizer._willUpdate();
      onView?.();
    }),
  );
  onSettled(() => virtualizer._didMount());
  return { virtualizer, items: () => view().items, size: () => view().size };
}
