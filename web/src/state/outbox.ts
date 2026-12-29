import { shellDraft } from "../lib/shell";
import type { Item, Snapshot } from "../protocol.gen";

/** A message on its way, kept in the browser's storage in case the page dies before the daemon took it. */
export interface Unsent {
  text: string;
  /** Number of images; they are not stored. */
  images: number;
  /** The last item before it. */
  after?: string;
  /** The prompt went out, so it may have arrived. */
  prompted: boolean;
}

export function storeUnsent(key: string, unsent: Unsent): void {
  localStorage.setItem(key, JSON.stringify(unsent));
}

export function loadUnsent(key: string): Unsent | undefined {
  const json = localStorage.getItem(key);
  return json === null ? undefined : (JSON.parse(json) as Unsent);
}

/** Tells other pages of this browser that the message is not lost while `sending` is pending. */
export function holdUnsent(key: string, sending: Promise<unknown>): void {
  // Locks exist only on HTTPS and localhost.
  void navigator.locks?.request(key, { mode: "shared" }, () => sending);
}

/** Runs once no living page is sending the message any more. */
export function whenAbandoned(key: string, run: () => void): void {
  if (navigator.locks) void navigator.locks.request(key, run);
  else run();
}

function isMessage(item: Item, text: string): boolean {
  if (item.kind === "shell") return item.label === shellDraft(text)?.command;
  if (item.kind !== "user") return false;
  const blocks = (item.blocks ?? []).filter(block => block.type === "text");
  const shown = blocks
    .map(block => block.text ?? "")
    .join("\n")
    .trim();
  return blocks.some(block => block.truncated) ? text.trim().startsWith(shown) : text.trim() === shown;
}

/** Whether the session has the message: in its transcript, still queued, or as a command that runs. */
export function hasArrived(
  unsent: Unsent,
  { page, state, shells = [] }: Pick<Snapshot, "page" | "state" | "shells">,
): boolean {
  if (!unsent.prompted) return false;
  // Not on the page: everything there is newer.
  const newer = page.items.slice(page.items.findIndex(item => item.id === unsent.after) + 1);
  return (
    newer.some(item => isMessage(item, unsent.text)) ||
    shells.some(({ command }) => command === shellDraft(unsent.text)?.command) ||
    [...state.queue.steering, ...state.queue.followUp].some(text => text.trim() === unsent.text.trim())
  );
}
