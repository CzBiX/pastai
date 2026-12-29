import { createSignal, Show, untrack } from "solid-js";
import type { Host } from "../state/host";
import { sessionTab } from "../state/layout";
import { isBusy } from "../state/session-data";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { closeDialog } from "./dialog-state";
import { tabInfo } from "./tab-info";

/** Asks before a session is deleted: omp cannot bring it back. */
export function DeleteForm(props: { host: Host; sessionId: string }) {
  const info = () => tabInfo(sessionTab(props.host.id, props.sessionId));
  // Taken once: the session leaves the list before the dialog is gone.
  const title = untrack(() => info().title);
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal("");
  const remove = async () => {
    setBusy(true);
    setError("");
    try {
      await props.host.request("session.delete", { sessionId: props.sessionId });
      closeDialog();
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div class="flex flex-col gap-3">
      <p class="break-words">
        Delete “{title}”? This cannot be undone.
        <Show when={isBusy(info()) && !busy()}> The session is working and will be stopped.</Show>
      </p>
      <p class="break-words text-danger empty:hidden" role="alert">
        {error()}
      </p>
      <div class="flex justify-end gap-2">
        <Button onClick={closeDialog}>Cancel</Button>
        <Button variant="danger" disabled={busy()} onClick={() => void remove()}>
          <Show when={busy()}>
            <Spinner />
          </Show>
          Delete
        </Button>
      </div>
    </div>
  );
}
