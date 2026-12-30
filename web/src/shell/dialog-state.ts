import { createSignal } from "solid-js";
import type { GitChange } from "../protocol.gen";
import type { Host } from "../state/host";

export type DialogState =
  | { kind: "rename"; host: Host; sessionId: string }
  | { kind: "delete"; host: Host; sessionId: string }
  | { kind: "session"; host: Host }
  | { kind: "workspace"; host: Host }
  | { kind: "settings" }
  | { kind: "shortcuts" }
  /** The settings of a host. */
  | { kind: "host"; host: Host }
  /** Adds a host, or pairs `host` again. */
  | { kind: "pair"; host?: Host }
  | { kind: "usage"; host: Host }
  /** Discards unstaged changes in the repository at `root`. */
  | { kind: "discard"; host: Host; root: string; changes: GitChange[] };

/** The open dialog; one at a time. */
export const [dialog, setDialog] = createSignal<DialogState>();
export function closeDialog(): void {
  setDialog(undefined);
}
