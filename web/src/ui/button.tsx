import type { JSX } from "@solidjs/web";
import { omit } from "solid-js";

type ButtonProps = JSX.ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: "primary" | "secondary" | "ghost" | "danger";
};

const VARIANTS = {
  primary: "bg-accent text-accent-fg hover:brightness-110 active:brightness-130",
  secondary: "bg-control text-fg hover:bg-control-strong",
  ghost: "text-fg hover:bg-hover",
  danger: "bg-control text-danger hover:bg-control-strong",
};

export function Button(props: ButtonProps) {
  const rest = omit(props, "variant", "class");
  return (
    <button
      type="button"
      {...rest}
      class={[
        "inline-flex h-8 shrink-0 items-center justify-center gap-1.5 rounded-md px-3 text-sm font-medium select-none touch:h-10 touch:px-4 disabled:opacity-50",
        VARIANTS[props.variant ?? "secondary"],
        props.class,
      ]}
    />
  );
}

/** `icon` is an icon class such as "icon-[carbon--close]"; `label` names the button. */
export function IconButton(props: Omit<ButtonProps, "children"> & { icon: string; label: string }) {
  const rest = omit(props, "variant", "class", "icon", "label");
  return (
    <button
      type="button"
      title={props.label}
      aria-label={props.label}
      {...rest}
      class={[
        "inline-flex size-7 shrink-0 items-center justify-center rounded-md touch:size-9 disabled:opacity-50",
        props.variant ? VARIANTS[props.variant] : "text-muted hover:bg-hover hover:text-fg",
        props.class,
      ]}
    >
      <span class={["size-4 touch:size-5", props.icon]} aria-hidden="true" />
    </button>
  );
}
