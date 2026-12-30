import { Dialog } from "@kobalte/core/dialog";
import { Drawer, type DrawerSize } from "@kobalte/core/drawer";
import type { JSX } from "@solidjs/web";
import { createSignal, Show, untrack } from "solid-js";
import { isMobile } from "../state/ui";
import { IconButton } from "./button";
import { closeOnBack } from "./close-on-back";
import { sideSwipe } from "./side-swipe";

interface SheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: JSX.Element;
  /** Extra classes of the panel, e.g. a width. */
  class?: string;
  /** Whether it shows content whose text can be selected, rather than controls. */
  selectable?: boolean;
  children: JSX.Element;
}

const OVERLAY = "fixed inset-0 z-40 bg-black/50";

/** A drawer dragged further than open stays at its edge; by default it follows a bit and leaves a gap. */
const noOverdrag = () => 0;

/** A modal: a centered dialog on a PC, a bottom sheet that can be dragged away on a phone. */
export function Sheet(props: SheetProps) {
  return (
    <Show when={isMobile()} fallback={<CenteredDialog {...props} />}>
      <BottomSheet {...props} />
    </Show>
  );
}

// Each layout calls closeOnBack itself: a phone that is turned stacks its overlays anew, and Back must follow that order.

function CenteredDialog(props: SheetProps) {
  closeOnBack(
    () => props.open,
    () => props.onOpenChange(false),
  );
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay class={OVERLAY} />
        <div class="pointer-events-none fixed inset-0 z-50 flex items-center justify-center p-6">
          <Dialog.Content
            class={[
              "pointer-events-auto flex max-h-full w-[480px] max-w-full flex-col rounded-xl border border-line bg-raised shadow-xl outline-none",
              props.class,
            ]}
          >
            <header class="flex items-center gap-2 px-4 pt-3 pb-2">
              <Dialog.Title class="min-w-0 flex-1 truncate text-base font-medium">{props.title}</Dialog.Title>
              <IconButton icon="icon-[carbon--close]" label="Close" onClick={() => props.onOpenChange(false)} />
            </header>
            <div class={["min-h-0 flex-1 overflow-y-auto px-4 pb-4", { "select-text": props.selectable === true }]}>
              {props.children}
            </div>
          </Dialog.Content>
        </div>
      </Dialog.Portal>
    </Dialog>
  );
}

function BottomSheet(props: SheetProps) {
  closeOnBack(
    () => props.open,
    () => props.onOpenChange(false),
  );
  return (
    <Drawer open={props.open} onOpenChange={props.onOpenChange} side="bottom" dampFunction={noOverdrag}>
      <Drawer.Portal>
        <Drawer.Overlay class={[OVERLAY, "transition-opacity duration-200"]} />
        <Drawer.Content class="fixed inset-x-0 bottom-0 z-50 flex max-h-[85dvh] flex-col rounded-t-xl bg-raised pb-[env(safe-area-inset-bottom)] outline-none data-transitioning:transition-transform data-transitioning:duration-200">
          <div class="mx-auto mt-2 h-1 w-9 shrink-0 rounded-full bg-control-strong" />
          <Drawer.Title class="shrink-0 truncate px-4 py-2 text-base font-medium">{props.title}</Drawer.Title>
          <div class={["min-h-0 flex-1 overflow-y-auto px-4 pb-4", { "select-text": props.selectable === true }]}>
            {props.children}
          </div>
        </Drawer.Content>
      </Drawer.Portal>
    </Drawer>
  );
}

interface SideDrawerProps extends Omit<SheetProps, "class"> {
  side?: "left" | "right";
  /** How many pixels of it a finger has pulled in, while one does. */
  pulled?: number | undefined;
}

/**
 * A panel that slides in from a side of a phone's screen, the left one by default, and covers it. A swipe closes it;
 * its content needs a button for that too.
 */
export function SideDrawer(props: SideDrawerProps) {
  let panel: HTMLElement | undefined;
  /** Where Kobalte wants it: 1 is open, 0 is closed. A finger goes before. */
  const [place, setPlace] = createSignal<DrawerSize>(untrack(() => (props.open ? 1 : 0)));
  const pulling = () => props.pulled !== undefined;
  /** How many pixels of it a finger has pushed out, while one does. */
  const [pushed, setPushed] = createSignal<number>();
  /** How many pixels of it are in view while a finger moves it. */
  const held = () => {
    const width = panel?.offsetWidth ?? Infinity;
    const out = pushed();
    if (out !== undefined) return Math.max(0, width - out);
    return props.pulled === undefined ? undefined : Math.min(props.pulled, width);
  };
  const attach = (element: HTMLElement) => {
    panel = element;
    sideSwipe(
      element,
      direction => props.open && direction === (props.side ?? "left"),
      swipe => setPushed(swipe?.distance),
      () => props.onOpenChange(false),
    );
  };
  /** It keeps up with the finger. */
  const pace = () => (held() !== undefined ? { "transition-duration": "0ms" } : {});
  closeOnBack(
    () => props.open,
    () => props.onOpenChange(false),
  );
  return (
    <Drawer
      open={props.open || pulling()}
      onOpenChange={props.onOpenChange}
      side={props.side ?? "left"}
      dampFunction={noOverdrag}
      activeSnapPoint={held() === undefined ? place() : `${held()!}px`}
      onActiveSnapPointChange={setPlace}
    >
      <Drawer.Portal>
        <Drawer.Overlay class={[OVERLAY, "transition-opacity duration-200"]} style={pace()} />
        <Drawer.Content
          ref={element => attach(element)}
          // Kobalte's own swipe does not start on buttons, which fill most of it.
          data-no-drag
          style={pace()}
          class="fixed inset-0 z-50 flex flex-col bg-sidebar pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] outline-none transition-transform duration-200"
        >
          <Drawer.Title class="sr-only">{props.title}</Drawer.Title>
          {props.children}
        </Drawer.Content>
      </Drawer.Portal>
    </Drawer>
  );
}
