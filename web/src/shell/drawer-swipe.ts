/** How far a finger moves to the side to open a drawer. */
const SWIPE = 50;

/** How far a finger moves before its direction counts. */
const SLOP = 8;

/** A finger that rests this long first selects text; systems take 500 ms, the terminal takes 400. */
const HOLD_MS = 400;

/** Pixels per millisecond at which a finger that turned back throws the drawer out again. */
const THROW = 0.3;

export type DrawerSide = "left" | "right";

/** A drawer that a finger pulls in, and by how many pixels. */
export interface Pull {
  side: DrawerSide;
  distance: number;
}

/** Whether a swipe that starts here means something else than the drawer of that side. */
function isTaken(target: Element, within: Element, side: DrawerSide): boolean {
  // Zoomed in, a finger moves the page; with text selected, it changes the selection.
  if ((window.visualViewport?.scale ?? 1) > 1.01 || getSelection()?.toString()) return true;
  if (target.closest("input[type=range]")) return true;
  // There it moves the caret.
  const field = target.closest("input, textarea, [contenteditable=true]");
  if (field && field === document.activeElement) return true;
  for (let at: Element | null = target; at && at !== within; at = at.parentElement) {
    if (at.scrollWidth <= at.clientWidth) continue;
    const { overflowX, touchAction } = getComputedStyle(at);
    if ((overflowX !== "auto" && overflowX !== "scroll") || touchAction === "none") continue;
    const rest = side === "left" ? at.scrollLeft : at.scrollWidth - at.clientWidth - at.scrollLeft;
    if (rest > 1) return true;
  }
  return false;
}

/**
 * Pulls in a drawer with a finger that moves to the side, anywhere in the element: at the edges of the screen
 * the system has its own gestures. Returns what stops listening.
 */
export function drawerSwipe(
  element: HTMLElement,
  onPull: (pull: Pull | undefined) => void,
  onOpen: (side: DrawerSide) => void,
): () => void {
  /** `at`, `time`, `speed`: of the last move; the speed is towards the open drawer. */
  let touch:
    | { target: HTMLElement; x: number; y: number; start: number; at: number; time: number; speed: number; pull?: Pull }
    | undefined;
  let frame = 0;

  const release = () => {
    touch?.target.removeEventListener("touchend", onEnd);
    touch?.target.removeEventListener("touchcancel", cancel);
    touch = undefined;
  };
  const cancel = () => {
    const pulled = touch?.pull;
    release();
    if (!pulled) return;
    // Kobalte starts to open a drawer two frames after it is told to, and would do so even if it was closed before.
    frame = requestAnimationFrame(() => (frame = requestAnimationFrame(() => onPull(undefined))));
  };
  const onStart = (event: TouchEvent) => {
    cancel();
    if (event.touches.length > 1) return;
    const { clientX: x, clientY: y } = event.touches[0]!;
    const target = event.target as HTMLElement;
    touch = { target, x, y, start: event.timeStamp, at: x, time: event.timeStamp, speed: 0 };
    // An element that goes away during the touch still gets its end, but the ones around it do not.
    target.addEventListener("touchend", onEnd, { passive: false });
    target.addEventListener("touchcancel", cancel);
  };
  const onMove = (event: TouchEvent) => {
    if (!touch) return;
    const { clientX, clientY } = event.touches[0]!;
    const [x, y] = [clientX - touch.x, clientY - touch.y];
    if (!touch.pull) {
      if (Math.hypot(x, y) < SLOP) return;
      const side = x > 0 ? "left" : "right";
      // What cannot be canceled is scrolling already.
      const other = Math.abs(x) <= Math.abs(y) || !event.cancelable || event.timeStamp - touch.start >= HOLD_MS;
      if (other || isTaken(touch.target, element, side)) return release();
      cancelAnimationFrame(frame);
      touch.pull = { side, distance: 0 };
    }
    // Nothing scrolls, and the terminal leaves the touch alone.
    event.preventDefault();
    const { side } = touch.pull;
    const towards = side === "left" ? 1 : -1;
    touch.speed = (towards * (clientX - touch.at)) / Math.max(1, event.timeStamp - touch.time);
    touch.at = clientX;
    touch.time = event.timeStamp;
    touch.pull = { side, distance: Math.max(0, towards * x) };
    onPull(touch.pull);
  };
  const onEnd = (event: TouchEvent) => {
    if (!touch?.pull) return release();
    // Otherwise iOS may take a short swipe for a tap.
    if (event.cancelable) event.preventDefault();
    const { pull, speed, time } = touch;
    const thrownOut = speed < -THROW && event.timeStamp - time < 60;
    if (pull.distance < SWIPE || thrownOut) return cancel();
    release();
    onOpen(pull.side);
    onPull(undefined);
  };
  element.addEventListener("touchstart", onStart, { passive: true });
  // Before the handlers inside, which see that it is prevented.
  element.addEventListener("touchmove", onMove, { capture: true, passive: false });
  return () => {
    release();
    cancelAnimationFrame(frame);
    element.removeEventListener("touchstart", onStart);
    element.removeEventListener("touchmove", onMove, { capture: true });
  };
}
