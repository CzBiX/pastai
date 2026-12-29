import { createMemo, Match, Show, Switch, untrack } from "solid-js";
import { FileView } from "../files/file-view";
import { SessionView } from "../session/session-view";
import { closeTab, findHost, openTerminalUI, tabDocument } from "../state/app";
import type { Host } from "../state/host";
import { copyTab, type FileTab, type Tab, tabKey, type TerminalTab } from "../state/layout";
import { createRead } from "../state/read";
import { TerminalView } from "../terminal/terminal-view";
import { Button } from "../ui/button";
import { startCommit, startTerminal } from "./sidebar-state";
import { focusedTab, tabInfo, tabSession } from "./tab-info";

/** What the shown tab holds, or what to do when there is none. */
export function PaneContent(props: { tab: Tab | undefined; onNew: () => void }) {
  const session = createMemo(() => (props.tab?.kind === "session" ? tabSession(props.tab) : undefined));
  const file = createMemo(() => (props.tab?.kind === "file" ? tabDocument(props.tab) : undefined));
  // The view of a closed tab still reads it on the way out.
  const fileTab = createMemo<FileTab | undefined>(before => (props.tab?.kind === "file" ? props.tab : before));
  /** Compared: the tab itself can change while it shows the same terminal. A host that is paired again is another one. */
  const terminal = createMemo(
    () => {
      const host = props.tab?.kind === "terminal" ? findHost(props.tab.hostId) : undefined;
      return host && { host, key: tabKey(props.tab!) };
    },
    { equals: (a, b) => a?.host === b?.host && a?.key === b?.key },
  );
  return (
    <Switch
      fallback={
        <div class="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center text-muted">
          <Show
            when={props.tab}
            fallback={
              <>
                <p>Open a session from the list, or start a new one.</p>
                <Button variant="primary" onClick={() => props.onNew()}>
                  New session
                </Button>
              </>
            }
          >
            {tab => (
              <>
                <p>The host of this tab is not paired.</p>
                <Button onClick={() => closeTab(tab())}>Close</Button>
              </>
            )}
          </Show>
        </div>
      }
    >
      <Match when={session()} keyed>
        {open => <SessionView session={open} />}
      </Match>
      <Match when={file()} keyed>
        {open => <FileView tab={fileTab()!} document={open} />}
      </Match>
      <Match when={terminal()} keyed>
        {({ host, key }) => <TerminalPane host={host} tab={props.tab as TerminalTab} tabKey={key} />}
      </Match>
    </Switch>
  );
}

function TerminalPane(props: { host: Host; tab: TerminalTab; tabKey: string }) {
  // Taken once: while another tab takes its place, the pane still acts on this one.
  const tab = untrack(() => copyTab(props.tab) as TerminalTab);
  const host = untrack(() => props.host);
  const restart = async () => {
    if (tab.sessionId) await openTerminalUI(host, tab.sessionId);
    else if (host.terminals.find(tab.terminalId)?.commit) return startCommit(host, tabInfo(tab).cwd, tab);
    else await startTerminal(host, tabInfo(tab).cwd || "~", tab);
    closeTab(tab);
  };
  // The messages of a terminal UI are read there.
  createRead(() => (tab.sessionId ? { host, id: tab.sessionId } : undefined));
  return (
    <TerminalView
      host={host}
      terminalId={tab.terminalId}
      focused={focusedTab() !== undefined && tabKey(focusedTab()!) === props.tabKey}
      onRestart={restart}
      onClose={() => closeTab(tab)}
    />
  );
}
