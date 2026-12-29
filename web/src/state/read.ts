import { createEffect, createSignal, onSettled } from "solid-js";
import type { Host } from "./host";

/** Marks a session as read while it is on screen. */
export function createRead(session: () => { host: Host; id: string } | undefined): void {
  const [visible, setVisible] = createSignal(document.visibilityState === "visible");
  onSettled(() => {
    const update = () => setVisible(document.visibilityState === "visible");
    document.addEventListener("visibilitychange", update);
    return () => document.removeEventListener("visibilitychange", update);
  });
  createEffect(
    () => {
      const shown = session();
      return shown &&
        visible() &&
        shown.host.connection.status() === "online" &&
        shown.host.list.sessions[shown.id]?.unread === true
        ? shown
        : undefined;
    },
    shown => {
      if (shown) shown.host.request("sessions.update", { sessionId: shown.id, read: true }).catch(() => {});
    },
  );
}
