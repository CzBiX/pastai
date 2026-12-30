import { createEffect } from "solid-js";
import { findHost, isShown, layout } from "./app";
import type { Host } from "./host";

interface Shown {
  hostId: string;
  sessionId: string;
}

/** The sessions on screen. The messages of a terminal UI are read there. */
const shownSessions = (): Shown[] =>
  layout.panes.flatMap(({ tabs, active }) => {
    const tab = tabs[active];
    if (!tab || tab.kind === "file" || !tab.sessionId || !isShown(tab)) return [];
    return [{ hostId: tab.hostId, sessionId: tab.sessionId }];
  });

/** Sessions the user marked as unread while on screen, with the time of their last message then. */
const keptUnread = new Map<string, number>();

const keyOf = (hostId: string, sessionId: string): string => `${hostId}/${sessionId}`;

/** Marks a session as unread. One on screen stays so when it is left, unless it goes on before. */
export async function markUnread(host: Host, sessionId: string): Promise<void> {
  const summary = host.list.sessions[sessionId];
  if (summary && shownSessions().some(shown => shown.hostId === host.id && shown.sessionId === sessionId))
    keptUnread.set(keyOf(host.id, sessionId), summary.modifiedAt);
  await host.request("sessions.update", { sessionId, read: false });
}

/** Longer than the time between the clicks of a double click. */
const SETTLE = 500;

/**
 * Marks a session as read once it leaves the screen for another tab; until then it stays unread.
 * That moves rows of the sidebar, so it waits: the second click of a double click has to hit the same row.
 */
export function createRead(): void {
  createEffect(shownSessions, (shown, before = []) => {
    // What changes while nobody looks was not read.
    const visible = document.visibilityState === "visible";
    for (const { hostId, sessionId } of before) {
      if (shown.some(other => other.hostId === hostId && other.sessionId === sessionId)) continue;
      const host = findHost(hostId);
      const summary = host?.list.sessions[sessionId];
      const key = keyOf(hostId, sessionId);
      const kept = keptUnread.get(key);
      keptUnread.delete(key);
      if (!visible || !host || !summary?.unread || summary.modifiedAt === kept) continue;
      const { modifiedAt } = summary;
      setTimeout(() => {
        // What it said since then was not seen.
        if (host.list.sessions[sessionId]?.modifiedAt !== modifiedAt) return;
        host.request("sessions.update", { sessionId, read: true }).catch(() => {});
      }, SETTLE);
    }
  });
}
