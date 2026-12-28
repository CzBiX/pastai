interface ResizerProps {
  label: string;
  /** Current position in percent, for assistive technology. */
  value: number;
  /** Called when a resize starts; the result takes the distance in pixels from there. */
  grab: () => (distance: number) => void;
}

const KEYS: Record<string, number> = { ArrowLeft: -24, ArrowRight: 24, Home: -1e5, End: 1e5 };

/** A vertical divider that resizes what is left and right of it. */
export function Resizer(props: ResizerProps) {
  let drag: { from: number; move: (distance: number) => void } | undefined;
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={props.label}
      aria-valuenow={Math.round(props.value)}
      tabindex="0"
      class="group relative z-10 w-px shrink-0 cursor-col-resize touch-none bg-line outline-none select-none"
      onPointerDown={event => {
        if (event.button !== 0) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        drag = { from: event.clientX, move: props.grab() };
      }}
      onPointerMove={event => drag?.move(event.clientX - drag.from)}
      onLostPointerCapture={() => (drag = undefined)}
      onKeyDown={event => {
        const distance = KEYS[event.key];
        if (distance === undefined) return;
        event.preventDefault();
        props.grab()(distance);
      }}
    >
      {/* Wider than the line, so it can be grabbed. */}
      <span class="absolute inset-y-0 -left-1 w-2 group-hover:bg-control-strong group-focus-visible:bg-accent-text group-active:bg-accent touch:-left-2.5 touch:w-5" />
    </div>
  );
}
