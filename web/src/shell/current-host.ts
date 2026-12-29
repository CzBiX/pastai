import { panel } from "../files/panel-state";
import type { ConnectionStatus } from "../lib/connection";
import { findHost, hosts } from "../state/app";
import type { Host } from "../state/host";
import { focusedTab } from "./tab-info";

/** The host of the focused tab. Without one it is the last that was used, so that new sessions start there. */
export function currentHost(): Host | undefined {
  const tab = focusedTab();
  return (tab && findHost(tab.hostId)) ?? (panel.root ? findHost(panel.root.hostId) : undefined) ?? hosts()[0];
}

/** It gave up on the host: only the user can do something about it. */
export const isRefused = (host: Host): boolean =>
  host.connection.status() === "unauthorized" || host.connection.status() === "incompatible";

const STATUS: Record<ConnectionStatus, string> = {
  connecting: "Connecting…",
  online: "Online",
  offline: "Offline",
  unauthorized: "Not paired",
  incompatible: "Different version",
};

export const statusText = (host: Host): string => STATUS[host.connection.status()];
