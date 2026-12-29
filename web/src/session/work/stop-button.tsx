import { createSignal } from "solid-js";
import { attempt } from "../../state/toast";
import { Button } from "../../ui/button";

export function StopButton(props: { label: string; onStop: () => Promise<unknown> }) {
  const [stopping, setStopping] = createSignal(false);
  const stop = async () => {
    setStopping(true);
    await attempt(props.onStop());
    setStopping(false);
  };
  return (
    <Button variant="danger" aria-label={props.label} disabled={stopping()} onClick={() => void stop()}>
      Stop
    </Button>
  );
}
