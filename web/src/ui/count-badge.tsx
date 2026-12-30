/** How many items the title before it stands for. Translucent, so that it also shows on a pressed button. */
export function CountBadge(props: { count: number }) {
  return (
    <span class="inline-block shrink-0 rounded-full bg-fg/10 px-1.5 text-center text-xs font-medium text-fg tabular-nums">
      {props.count}
    </span>
  );
}
