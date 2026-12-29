import { createSignal } from "solid-js";
import { findHost } from "../state/app";
import type { Host } from "../state/host";
import type { Tab } from "../state/layout";
import { attempt } from "../state/toast";
import { setDialog } from "./dialog-state";
import { startSession, startTerminal } from "./sidebar-state";
import { tabInfo } from "./tab-info";
import { baseName } from "./text";

const hostOf = (tab: Tab | undefined): Host | undefined => tab && findHost(tab.hostId);

/** The directory of a shown tab, if it is on this host. */
const directoryOf = (host: Host, tab: Tab | undefined): string => (tab?.hostId === host.id ? tabInfo(tab).cwd : "");

/** Starts sessions in the workspace of the shown tab; without one it asks for a directory, on `current`. */
export function createNewSession(current: () => Host, tab: () => Tab | undefined) {
  const host = () => hostOf(tab()) ?? current();
  const [starting, setStarting] = createSignal(false);
  const cwd = () => directoryOf(host(), tab());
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

/** Opens terminals in the workspace of the shown tab, or else in the home directory of `current`. */
export function createNewTerminal(current: () => Host, tab: () => Tab | undefined) {
  const host = () => hostOf(tab()) ?? current();
  const [starting, setStarting] = createSignal(false);
  const cwd = () => directoryOf(host(), tab());
  return {
    starting,
    label: () => (cwd() ? `New terminal in ${baseName(cwd())}` : "New terminal"),
    start: async (): Promise<void> => {
      setStarting(true);
      await attempt(startTerminal(host(), cwd() || "~"));
      setStarting(false);
    },
  };
}

export type NewTerminal = ReturnType<typeof createNewTerminal>;
