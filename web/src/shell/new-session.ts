import { createSignal } from "solid-js";
import type { Host } from "../state/host";
import type { Tab } from "../state/layout";
import { attempt } from "../state/toast";
import { setDialog } from "./dialog-state";
import { startSession } from "./sidebar-state";
import { tabInfo } from "./tab-info";
import { baseName } from "./text";

/** Starts sessions in the workspace of the shown tab; without one it asks for a directory. */
export function createNewSession(host: () => Host, tab: () => Tab | undefined) {
  const [starting, setStarting] = createSignal(false);
  const cwd = () => {
    const shown = tab();
    return shown?.hostId === host().id ? tabInfo(shown).cwd : "";
  };
  return {
    starting,
    label: () => (cwd() ? `New session in ${baseName(cwd())}` : "New session"),
    start: async (): Promise<void> => {
      if (!cwd()) {
        setDialog({ kind: "session", host: host() });
        return;
      }
      setStarting(true);
      await attempt(startSession(host(), cwd()));
      setStarting(false);
    },
  };
}

export type NewSession = ReturnType<typeof createNewSession>;
