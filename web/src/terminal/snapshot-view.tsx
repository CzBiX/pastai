import { onSettled, untrack } from "solid-js";
import { closeOnBack } from "../ui/close-on-back";
import type { Snapshot } from "./xterm";

/** The text of a terminal as it was, over the terminal: the system selects and copies in it, which it cannot in xterm.js. */
export function SnapshotView(props: { snapshot: Snapshot; onClose: () => void }) {
  let scroller!: HTMLDivElement;
  let anchor!: HTMLSpanElement;
  closeOnBack(
    () => true,
    () => props.onClose(),
  );
  // The text stays where it was on the screen.
  onSettled(() => {
    scroller.scrollTop += anchor.getBoundingClientRect().top - untrack(() => props.snapshot.top);
  });
  return (
    <div
      ref={scroller}
      role="region"
      aria-label="Text of the terminal"
      // The space below lets the last line get to where it was.
      class="absolute inset-0 overflow-y-auto overscroll-contain bg-bg p-2 pr-0 pb-8"
    >
      <pre
        class="max-w-full font-mono break-all whitespace-pre-wrap select-text"
        style={{
          "font-size": `${props.snapshot.fontSize}px`,
          "line-height": `${props.snapshot.lineHeight}px`,
          // Wraps like the terminal; the pixel is for rounding.
          width: `calc(${props.snapshot.cols}ch + 1px)`,
        }}
      >
        {props.snapshot.before}
        {/* As high as a line, so that its top is that of the line. */}
        <span ref={anchor} class="inline-block h-[1lh] w-0 align-top" />
        {props.snapshot.after}
      </pre>
    </div>
  );
}
