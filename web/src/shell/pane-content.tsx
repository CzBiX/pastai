import { createMemo, Show } from "solid-js";
import { SessionView } from "../session/session-view";
import { closeSession } from "../state/app";
import type { Tab } from "../state/layout";
import { Button } from "../ui/button";
import { tabSession } from "./tab-info";

/** The session of the shown tab, or what to do when there is none. */
export function PaneContent(props: { tab: Tab | undefined; onNew: () => void }) {
  const session = createMemo(() => props.tab && tabSession(props.tab));
  return (
    <Show
      when={session()}
      keyed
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
                <p>This session's host is not paired.</p>
                <Button onClick={() => closeSession(tab())}>Close</Button>
              </>
            )}
          </Show>
        </div>
      }
    >
      {open => <SessionView session={open} />}
    </Show>
  );
}
