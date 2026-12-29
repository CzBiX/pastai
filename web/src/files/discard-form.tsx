import { createSignal, Show } from "solid-js";
import type { GitChange } from "../protocol.gen";
import { closeDialog } from "../shell/dialog-state";
import type { Host } from "../state/host";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { isNew, pathsOf } from "./change-rows";

/** Asks before changes are discarded: nothing can bring them back. */
export function DiscardForm(props: { host: Host; root: string; changes: GitChange[] }) {
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal("");
  const count = () => props.changes.length;
  const created = () => props.changes.filter(isNew).length;
  const question = () => {
    if (count() === 1) {
      const { path } = props.changes[0]!;
      return created() ? `Delete the new file “${path}”?` : `Discard the unstaged changes of “${path}”?`;
    }
    if (created() === count()) return `Delete ${count()} new files?`;
    const deleted = created() === 1 ? " One of them is new and will be deleted." : "";
    const several = created() > 1 ? ` ${created()} of them are new and will be deleted.` : "";
    return `Discard the unstaged changes of ${count()} files?${deleted}${several}`;
  };
  const discard = async () => {
    setBusy(true);
    setError("");
    try {
      await props.host.request("git.discard", { cwd: props.root, paths: props.changes.flatMap(pathsOf) });
      closeDialog();
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setBusy(false);
      props.host.changes.announce(props.root, true);
    }
  };
  return (
    <div class="flex flex-col gap-3">
      <p class="wrap-anywhere">{question()} This cannot be undone.</p>
      <p class="break-words text-danger empty:hidden" role="alert">
        {error()}
      </p>
      <div class="flex justify-end gap-2">
        <Button onClick={closeDialog}>Cancel</Button>
        <Button variant="danger" disabled={busy()} onClick={() => void discard()}>
          <Show when={busy()}>
            <Spinner />
          </Show>
          {created() === count() ? "Delete" : "Discard"}
        </Button>
      </div>
    </div>
  );
}
