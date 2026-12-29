import { fileTab, sessionTab, type Tab, terminalTab } from "./layout";

/** What the page shows, as far as the address and the browser history care. */
export interface View {
  /** The focused tab. */
  tab: Tab | undefined;
  /** Paths of all tabs on screen, the focused one included. */
  shown: string[];
}

/** Address of a tab, with its query; "/" when none is open. The daemon serves the page for everything under /h/. */
export function tabPath(tab: Tab | undefined): string {
  if (!tab) return "/";
  const host = `/h/${encodeURIComponent(tab.hostId)}`;
  switch (tab.kind) {
    case "session":
      return `${host}/session/${encodeURIComponent(tab.sessionId)}`;
    case "file":
      return `${host}/file?${new URLSearchParams({ cwd: tab.cwd, path: tab.path }).toString()}`;
    case "terminal":
      return `${host}/terminal/${encodeURIComponent(tab.terminalId)}`;
  }
}

/** The part of an address that names a tab. */
export const pathOf = (address: Pick<URL, "pathname" | "search">): string => address.pathname + address.search;

/** The tab an address names. */
export function parsePath(path: string): Tab | undefined {
  const [, hostId, kind, rest, query] =
    /^\/h\/([^/?]+)\/(session|file|terminal)(?:\/([^/?]*))?\/?(?:\?(.*))?$/.exec(path) ?? [];
  if (!hostId) return undefined;
  try {
    if (kind !== "file") {
      const open = kind === "terminal" ? terminalTab : sessionTab;
      return rest ? open(decodeURIComponent(hostId), decodeURIComponent(rest)) : undefined;
    }
    const params = new URLSearchParams(query);
    const [cwd, file] = [params.get("cwd"), params.get("path")];
    return !rest && cwd?.startsWith("/") && file ? fileTab(decodeURIComponent(hostId), cwd, file) : undefined;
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
