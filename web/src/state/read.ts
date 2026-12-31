import { createEffect, createSignal, onSettled } from "solid-js";
import type { SessionSummary } from "../protocol.gen";
import { findHost, isShown, layout } from "./app";

/** The sessions on screen, also new ones that are not listed yet. The messages of a terminal UI are read there. */
const shownSessions = () =>
  layout.panes.flatMap(({ tabs, active }) => {
    const tab = tabs[active];
    if (!tab || tab.kind === "file" || !tab.sessionId || !isShown(tab)) return [];
    const host = findHost(tab.hostId);
    if (!host) return [];
    const { sessionId } = tab;
    const summary: Partial<SessionSummary> = host.list.sessions[sessionId] ?? {};
    const { status, unread, modifiedAt = 0 } = summary;
    return [{ key: `${host.id}/${sessionId}`, host, sessionId, status, unread, modifiedAt }];
  });

/** Longer than the time between the clicks of a double click. */
const SETTLE = 500;

/**
 * Marks sessions as read when they are opened, and when new messages arrive while they are on screen.
 * Opening waits a moment, because reading moves rows of the sidebar: the second click of a double click
 * has to hit the same row.
 */
export function createRead(): void {
  // What changes while nobody looks was not read.
  const [visible, setVisible] = createSignal(document.visibilityState === "visible");
  onSettled(() => {
    const update = () => setVisible(document.visibilityState === "visible");
    document.addEventListener("visibilitychange", update);
    return () => document.removeEventListener("visibilitychange", update);
  });

  /**
   * The sessions on screen, with the time of the last message that was read there. One that is unread
   * in spite of it was marked so by the user, on any device, and stays so until it goes on or is opened again.
   */
  const read = new Map<string, number>();
  createEffect(
    () => [shownSessions(), visible()] as const,
    ([shown, isVisible]) => {
      for (const key of read.keys()) if (!shown.some(session => session.key === key)) read.delete(key);
      const timers: ReturnType<typeof setTimeout>[] = [];
      for (const { key, host, sessionId, status, unread, modifiedAt } of shown) {
        if (!unread) {
          // A working session never counts as unread; what it says now becomes unread when the turn ends.
          const working = status === "working" || status === "starting";
          if (!working) read.set(key, modifiedAt);
          else if (!read.has(key)) read.set(key, 0);
        } else if (isVisible && read.get(key) !== modifiedAt) {
          const mark = () => void host.request("sessions.update", { sessionId, read: true }).catch(() => {});
          timers.push(setTimeout(mark, read.has(key) ? 0 : SETTLE));
        }
      }
      return () => timers.forEach(clearTimeout);
    },
  );
}
