import { createMemo, Match, Show, Switch } from "solid-js";
import { FileView } from "../files/file-view";
import { SessionView } from "../session/session-view";
import { closeTab, tabDocument } from "../state/app";
import type { FileTab, Tab } from "../state/layout";
import { Button } from "../ui/button";
import { tabSession } from "./tab-info";

/** What the shown tab holds, or what to do when there is none. */
export function PaneContent(props: { tab: Tab | undefined; onNew: () => void }) {
  const session = createMemo(() => (props.tab?.kind === "session" ? tabSession(props.tab) : undefined));
  const file = createMemo(() => (props.tab?.kind === "file" ? tabDocument(props.tab) : undefined));
  // The view of a closed tab still reads it on the way out.
  const fileTab = createMemo<FileTab | undefined>(before => (props.tab?.kind === "file" ? props.tab : before));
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
    </Switch>
  );
}
