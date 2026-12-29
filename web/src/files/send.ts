import { createMemo } from "solid-js";
import { insidePath } from "../lib/path";
import { findHost, keepTab, layout, openSessionBeside } from "../state/app";
import { copyTab, type FileTab, filePath, findTab, sessionTab } from "../state/layout";
import { type RecentSession, recentSessions, rememberSession } from "../state/recent";
import { attempt } from "../state/toast";
import { type CodeSelection, codeReference } from "./reference";

/** Enough to choose from. */
const MAX_TARGETS = 8;

/** Puts selected code of a tab into the message box of a session. */
export function createSend(tab: () => FileTab, selection: () => CodeSelection | undefined) {
  /** Sessions that work on the file, the last focused first. */
  const targets = createMemo(() => {
    const { hostId, cwd } = tab();
    const path = filePath(tab());
    const sessions = findHost(hostId)?.list.sessions ?? {};
    return recentSessions()
      .filter(entry => {
        if (entry.hostId !== hostId || (entry.cwd !== cwd && !insidePath(entry.cwd, path))) return false;
        const listed = sessions[entry.sessionId];
        return listed
          ? !listed.archived && !listed.unsupported && !listed.terminal
          : !!findTab(layout, sessionTab(hostId, entry.sessionId));
      })
      .slice(0, MAX_TARGETS);
  });
  /** Without a target it starts a session in the directory of the tab. */
  const send = async (target: RecentSession | undefined = targets()[0]): Promise<void> => {
    const from = copyTab(tab()) as FileTab;
    const chosen = selection();
    const host = findHost(from.hostId);
    if (!host || !chosen) return;
    const cwd = target?.cwd ?? from.cwd;
    const text = codeReference(cwd, filePath(from), chosen);
    const sessionId = target?.sessionId || (await attempt(host.create(cwd)));
    if (!sessionId) return;
    const session = host.session(sessionId);
    session.append(text);
    session.wantFocus(true);
    rememberSession({ hostId: host.id, sessionId, cwd });
    keepTab(from);
    openSessionBeside(host.id, sessionId, from);
  };
  const startNew = () => send({ hostId: tab().hostId, sessionId: "", cwd: tab().cwd });
  return { targets, send, startNew };
}

export type Send = ReturnType<typeof createSend>;
