import { snapshot, untrack } from "solid-js";
import type { SessionSummary, Workspace } from "../protocol.gen";
import type { Host } from "../state/host";

/** The sessions as plain objects. A change replaces the whole summary, so tracking its fields would only cost. */
export function listSessions(host: Host): SessionSummary[] {
  const sessions = Object.values(host.list.sessions);
  return untrack(() => sessions.map(session => snapshot(session)));
}

export interface WorkspaceSessions {
  path: string;
  added: boolean;
  /** When any of its sessions last changed, whether listed or not; 0 without sessions. */
  latest: number;
  /** Unordered: sorted only where shown. */
  sessions: SessionSummary[];
}

export interface SessionGroups {
  /** Waits for an answer of the user. */
  needsInput: SessionSummary[];
  /** Ended since the user last looked. */
  ready: SessionSummary[];
  working: SessionSummary[];
  /** The other sessions by directory. */
  workspaces: WorkspaceSessions[];
}

export interface SessionFilter {
  query: string;
  archived: boolean;
}

export function groupSessions(
  workspaces: readonly Workspace[],
  sessions: readonly SessionSummary[],
  filter: SessionFilter,
  /** More directories to show, because they have terminals. */
  directories: readonly string[] = [],
): SessionGroups {
  const terms = filter.query.toLowerCase().split(/\s+/).filter(Boolean);
  const matches = (text: string) => {
    const lower = text.toLowerCase();
    return terms.every(term => lower.includes(term));
  };
  const needsInput: SessionSummary[] = [];
  const ready: SessionSummary[] = [];
  const working: SessionSummary[] = [];
  const groups = new Map<string, WorkspaceSessions>();
  for (const { path, added } of workspaces) groups.set(path, { path, added: added === true, latest: 0, sessions: [] });
  /** Directories to show without sessions of their own: those are all listed above, or there are only terminals. */
  const used = new Set<string>(terms.length === 0 ? directories : []);
  for (const path of used) if (!groups.has(path)) groups.set(path, { path, added: false, latest: 0, sessions: [] });

  for (const session of sessions) {
    const known = groups.get(session.cwd);
    if (known) known.latest = Math.max(known.latest, session.modifiedAt);
    if (session.archived && !filter.archived) continue;
    if (terms.length > 0 && !matches(`${session.title}\n${session.preview}\n${session.cwd}`)) continue;
    const { cwd, status } = session;
    if (status === "working" || status === "starting") working.push(session);
    else if (status === "needs_input") needsInput.push(session);
    else if (session.unread) ready.push(session);
    else {
      const group = groups.get(cwd);
      if (group) group.sessions.push(session);
      else groups.set(cwd, { path: cwd, added: false, latest: session.modifiedAt, sessions: [session] });
      continue;
    }
    if (terms.length === 0) used.add(cwd);
  }
  return {
    needsInput,
    ready,
    working,
    workspaces: [...groups.values()].filter(
      group => group.sessions.length > 0 || used.has(group.path) || (group.added && matches(group.path)),
    ),
  };
}

/** Pinned first, then newest. */
export const inOrder = (a: SessionSummary, b: SessionSummary): number =>
  Number(b.pinned ?? false) - Number(a.pinned ?? false) || b.modifiedAt - a.modifiedAt;
