import type { JSX } from "@solidjs/web";

export const share = new Intl.NumberFormat(undefined, { style: "percent", maximumFractionDigits: 0 });

/** Color of a gauge by how much of it is used (0 to 1). */
export const levelColor = (used: number, calm: string) =>
  used >= 0.95 ? "text-danger" : used >= 0.8 ? "text-warning" : calm;

/** A share as a bar. The number belongs next to it: screen readers skip the bar. */
export function Meter(props: { used: number; class?: JSX.ClassValue; calm?: string }) {
  return (
    <span class={["h-1 overflow-hidden rounded-full bg-control-strong", props.class]} aria-hidden="true">
      <span
        class={["block h-full rounded-full bg-current", levelColor(props.used, props.calm ?? "text-accent-text")]}
        style={{ width: `${Math.min(1, props.used) * 100}%` }}
      />
    </span>
  );
}
