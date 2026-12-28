import { createSignal, Show } from "solid-js";
import { Button } from "../ui/button";

/** A button that asks once more, in place, before it acts. */
export function ConfirmButton(props: {
  label: string;
  confirm: string;
  question: string;
  onConfirm: () => Promise<unknown>;
}) {
  const [asking, setAsking] = createSignal(false);
  const [busy, setBusy] = createSignal(false);
  const run = async () => {
    setBusy(true);
    await props.onConfirm();
    setBusy(false);
    setAsking(false);
  };
  return (
    <Show
      when={asking()}
      fallback={
        <Button variant="danger" onClick={() => setAsking(true)}>
          {props.label}
        </Button>
      }
    >
      <div class="flex flex-wrap items-center justify-end gap-2" role="group" aria-label={props.question}>
        <span class="text-muted">{props.question}</span>
        <Button
          variant="ghost"
          disabled={busy()}
          ref={button => requestAnimationFrame(() => button.focus())}
          onClick={() => setAsking(false)}
        >
          Cancel
        </Button>
        <Button variant="danger" disabled={busy()} onClick={() => void run()}>
          {props.confirm}
        </Button>
      </div>
    </Show>
  );
}
