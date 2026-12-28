import type { SessionStatus } from "../protocol.gen";

const STATUS: Record<SessionStatus, { icon: string; label: string }> = {
  idle: { icon: "", label: "" },
  starting: { icon: "icon-[carbon--circle-dash] animate-spin text-muted", label: "Starting" },
  working: { icon: "icon-[carbon--circle-dash] animate-spin text-accent-text", label: "Working" },
  needs_input: { icon: "icon-[carbon--warning-alt-filled] text-warning", label: "Needs attention" },
  interrupted: { icon: "icon-[carbon--pause-outline] text-muted", label: "Interrupted" },
  aborted: { icon: "icon-[carbon--stop-outline] text-muted", label: "Stopped" },
  error: { icon: "icon-[carbon--error] text-danger", label: "Error" },
};

/** What a session is doing; nothing while it is idle. */
export function StatusIcon(props: { status: SessionStatus }) {
  const status = () => STATUS[props.status];
  return (
    <span
      class={["size-4 shrink-0", status().icon]}
      role={status().label ? "img" : undefined}
      aria-label={status().label || undefined}
      title={status().label || undefined}
    />
  );
}
