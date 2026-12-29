import type { JSX } from "@solidjs/web";

/** A titled part of a settings dialog. */
export function Group(props: { title: string; children: JSX.Element }) {
  return (
    <section>
      <h3 class="mb-2 text-xs font-medium text-muted">{props.title}</h3>
      {props.children}
    </section>
  );
}
