import type { Tab } from "./layout";

/** What the page shows, as far as the address and the browser history care. */
export interface View {
  /** The focused session. */
  tab: Tab | undefined;
  /** Paths of all sessions on screen, the focused one included. */
  shown: string[];
}

/** Address of a session; "/" when none is open. The daemon serves the page for everything under /h/. */
export const tabPath = (tab: Tab | undefined): string =>
  tab ? `/h/${encodeURIComponent(tab.hostId)}/session/${encodeURIComponent(tab.sessionId)}` : "/";

/** The session an address names. */
export function parsePath(path: string): Tab | undefined {
  const [, hostId, sessionId] = /^\/h\/([^/]+)\/session\/([^/]+)\/?$/.exec(path) ?? [];
  if (!hostId || !sessionId) return undefined;
  try {
    return { hostId: decodeURIComponent(hostId), sessionId: decodeURIComponent(sessionId) };
  } catch {
    return undefined;
  }
}

/**
 * Whether going to a view adds a history entry. It does not when Back would show
 * nothing else: when only the focus moved between panes, or the session left was
 * closed. One whose preview was replaced can be gone back to.
 */
export const addsEntry = (path: string, before: View | undefined, leftIsReachable: boolean): boolean =>
  before !== undefined && leftIsReachable && !before.shown.includes(path);
