import { createMemo, createSignal, Show } from "solid-js";
import type { GitStatus } from "../protocol.gen";
import { goToTerminal, startCommit } from "../shell/sidebar-state";
import type { Host } from "../state/host";
import { attempt } from "../state/toast";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";

/** Commits with `omp commit`, in a terminal: it shows what it does, and may ask. */
export function CommitBar(props: { host: Host; cwd: string; status: GitStatus; onOpen: () => void }) {
  const [starting, setStarting] = createSignal(false);
  const running = createMemo(() =>
    Object.values(props.host.terminals.list.terminals).find(
      terminal => terminal.commit && !terminal.exit && terminal.cwd === props.status.root,
    ),
  );
  // Changes since the default branch can all be committed already: omp says so then.
  const clean = () => props.status.base !== "branch" && props.status.total === 0;
  const commit = async () => {
    setStarting(true);
    await attempt(startCommit(props.host, props.cwd).then(() => props.onOpen()));
    setStarting(false);
  };
  return (
    <div class="mt-auto shrink-0 border-t border-line p-2">
      <Show
        when={running()}
        fallback={
          <Button
            class="w-full border border-line"
            title="Run omp commit in a terminal"
            disabled={starting() || clean()}
            onClick={() => void commit()}
          >
            <Show when={starting()} fallback={<span class="icon-[carbon--commit] size-4" aria-hidden="true" />}>
              <Spinner />
            </Show>
            Commit
          </Button>
        }
      >
        {terminal => (
          <Button
            class="w-full border border-line"
            title="Show the terminal of omp commit"
            onClick={() => {
              goToTerminal(props.host, terminal());
              props.onOpen();
            }}
          >
            <Spinner />
            Committing…
          </Button>
        )}
      </Show>
    </div>
  );
}
