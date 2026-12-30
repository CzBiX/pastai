/** Lines per millisecond below which a flick has ended. */
const SLOWEST = 0.004;
/** Share of the speed left after a millisecond. */
const FRICTION = 0.997;

/** How long a finger rests until it is a long press; systems take 500 ms. */
const HOLD_MS = 400;
/** Pixels that a resting finger may move. */
const HOLD_SLOP = 8;

/** Scrolls by lines with a finger, and goes on after a flick; also tells of a long press. Returns what stops listening. */
export function touchGestures(
  element: HTMLElement,
  lineHeight: () => number,
  scroll: (lines: number, at: Touch) => void,
  onHold: (at: Touch) => void,
): () => void {
  let last: Touch | undefined;
  let time = 0;
  /** Lines per millisecond. */
  let speed = 0;
  let rest = 0;
  let frame = 0;
  let holding: ReturnType<typeof setTimeout> | undefined;
  let start: Touch | undefined;
  /** The touch was a long press, and nothing else. */
  let held = false;
  let touching = false;

  const move = (lines: number, at: Touch) => {
    rest += lines;
    const whole = Math.trunc(rest);
    rest -= whole;
    if (whole !== 0) scroll(whole, at);
  };
  const onStart = (event: TouchEvent) => {
    cancelAnimationFrame(frame);
    last = event.touches.length === 1 ? event.touches[0] : undefined;
    time = event.timeStamp;
    speed = rest = 0;
    clearTimeout(holding);
    start = last;
    held = false;
    touching = true;
    if (!start) return;
    const at = start;
    holding = setTimeout(() => {
      held = true;
      last = undefined;
      onHold(at);
    }, HOLD_MS);
  };
  const onMove = (event: TouchEvent) => {
    const touch = event.touches[0];
    // The finger pulls in a drawer.
    if (event.defaultPrevented) {
      clearTimeout(holding);
      last = undefined;
      return;
    }
    if (held) event.preventDefault();
    if (!last || !start || !touch) return;
    if (Math.hypot(touch.clientX - start.clientX, touch.clientY - start.clientY) > HOLD_SLOP) clearTimeout(holding);
    // Otherwise the page moves, and a click follows.
    event.preventDefault();
    const lines = (last.clientY - touch.clientY) / lineHeight();
    const passed = Math.max(1, event.timeStamp - time);
    speed = 0.6 * (lines / passed) + 0.4 * speed;
    last = touch;
    time = event.timeStamp;
    move(lines, touch);
  };
  const onEnd = (event: TouchEvent) => {
    const at = last;
    last = undefined;
    clearTimeout(holding);
    touching = event.touches.length > 0;
    // Otherwise a click follows, which xterm.js would take or pass to the program.
    if (held && event.cancelable) event.preventDefault();
    // The finger rested before it was lifted.
    if (!at || event.type === "touchcancel" || event.timeStamp - time > 60) return;
    let before = performance.now();
    const glide = (now: number) => {
      const passed = now - before;
      before = now;
      speed *= FRICTION ** passed;
      if (Math.abs(speed) < SLOWEST) return;
      move(speed * passed, at);
      frame = requestAnimationFrame(glide);
    };
    frame = requestAnimationFrame(glide);
  };
  /** xterm.js would select its hidden input for the menu of the system. */
  const onContextMenu = (event: Event) => {
    if (!touching) return;
    event.preventDefault();
    event.stopPropagation();
  };
  element.addEventListener("touchstart", onStart, { passive: true });
  element.addEventListener("touchmove", onMove, { passive: false });
  element.addEventListener("touchend", onEnd, { passive: false });
  element.addEventListener("touchcancel", onEnd);
  element.addEventListener("contextmenu", onContextMenu, { capture: true });
  return () => {
    cancelAnimationFrame(frame);
    clearTimeout(holding);
    element.removeEventListener("touchstart", onStart);
    element.removeEventListener("touchmove", onMove);
    element.removeEventListener("touchend", onEnd);
    element.removeEventListener("touchcancel", onEnd);
    element.removeEventListener("contextmenu", onContextMenu, { capture: true });
  };
}
