/** Lines per millisecond below which a flick has ended. */
const SLOWEST = 0.004;
/** Share of the speed left after a millisecond. */
const FRICTION = 0.997;

/** Scrolls by lines with a finger, and goes on after a flick. Returns what stops listening. */
export function touchScroll(
  element: HTMLElement,
  lineHeight: () => number,
  scroll: (lines: number, at: Touch) => void,
): () => void {
  let last: Touch | undefined;
  let time = 0;
  /** Lines per millisecond. */
  let speed = 0;
  let rest = 0;
  let frame = 0;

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
  };
  const onMove = (event: TouchEvent) => {
    const touch = event.touches[0];
    if (!last || !touch) return;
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
  element.addEventListener("touchstart", onStart, { passive: true });
  element.addEventListener("touchmove", onMove, { passive: false });
  element.addEventListener("touchend", onEnd);
  element.addEventListener("touchcancel", onEnd);
  return () => {
    cancelAnimationFrame(frame);
    element.removeEventListener("touchstart", onStart);
    element.removeEventListener("touchmove", onMove);
    element.removeEventListener("touchend", onEnd);
    element.removeEventListener("touchcancel", onEnd);
  };
}
