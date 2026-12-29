import { createSignal, onSettled, Show, untrack } from "solid-js";
import type { Host } from "../state/host";
import { sessionTab } from "../state/layout";
import { Button } from "../ui/button";
import { FIELD } from "../ui/field";
import { Spinner } from "../ui/spinner";
import { closeDialog, dialog } from "./dialog-state";
import { tabInfo } from "./tab-info";

export function RenameForm(props: { host: Host; sessionId: string }) {
  // Taken once: a later change of the session must not replace what is being typed.
  const [title, setTitle] = createSignal(untrack(() => tabInfo(sessionTab(props.host.id, props.sessionId)).title));
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal("");
  let input!: HTMLInputElement;
  onSettled(() => {
    requestAnimationFrame(() => {
      input.focus();
      input.select();
    });
  });
  const save = async () => {
    setBusy(true);
    setError("");
    try {
      await props.host.request("session.rename", { sessionId: props.sessionId, title: title().trim() });
      closeDialog();
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <form
      class="flex flex-col gap-3"
      onSubmit={event => {
        event.preventDefault();
        if (title().trim() && !busy()) void save();
      }}
    >
      <input
        ref={input}
        type="text"
        aria-label="Title"
        autocomplete="off"
        maxlength="200"
        class={FIELD}
        value={title()}
        onBlur={event => {
          // The menu sheet of a phone gives the focus back to its button only after it slid away.
          const to = event.relatedTarget;
          if (dialog() && to instanceof Node && !input.closest("[role=dialog]")?.contains(to)) input.focus();
        }}
        onInput={event => setTitle(event.currentTarget.value)}
      />
      <div class="flex items-center gap-3">
        <p class="min-w-0 flex-1 break-words text-danger" role="alert">
          {error()}
        </p>
        <Button type="submit" variant="primary" disabled={busy() || !title().trim()}>
          <Show when={busy()}>
            <Spinner />
          </Show>
          Save
        </Button>
      </div>
    </form>
  );
}
