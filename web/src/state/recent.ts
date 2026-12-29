import { createSignal } from "solid-js";

const KEY = "pastai.recent";
const MAX = 30;

/** A session that had the focus. */
export interface RecentSession {
  hostId: string;
  sessionId: string;
  cwd: string;
}

function load(): RecentSession[] {
  try {
    const list: unknown = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(list) ? list.filter(entry => entry?.hostId && entry.sessionId && entry.cwd) : [];
  } catch {
    return [];
  }
}

const [recentSessions, setRecentSessions] = createSignal<RecentSession[]>(load());
/** The sessions last focused, the latest first. */
export { recentSessions };

export function rememberSession(entry: RecentSession): void {
  setRecentSessions(list => {
    const next = [
      entry,
      ...list.filter(other => other.hostId !== entry.hostId || other.sessionId !== entry.sessionId),
    ].slice(0, MAX);
    localStorage.setItem(KEY, JSON.stringify(next));
    return next;
  });
}
