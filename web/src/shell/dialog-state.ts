import { createSignal } from "solid-js";
import type { Host } from "../state/host";

export type DialogState =
  | { kind: "rename"; host: Host; sessionId: string }
  | { kind: "delete"; host: Host; sessionId: string }
  | { kind: "session"; host: Host }
  | { kind: "workspace"; host: Host }
  | { kind: "settings"; host: Host }
  | { kind: "usage"; host: Host };

/** The open dialog; one at a time. */
export const [dialog, setDialog] = createSignal<DialogState>();
export function closeDialog(): void {
  setDialog(undefined);
}
