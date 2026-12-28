import { createSignal } from "solid-js";
import type { Notice } from "../protocol.gen";

export interface Toast extends Notice {
  id: number;
}

const [toasts, setToasts] = createSignal<Toast[]>([]);
export { toasts };

let nextId = 1;

export function showToast(level: Notice["level"], text: string, url?: string): void {
  const id = nextId++;
  setToasts(list => [...list.slice(-3), { id, level, text, url }]);
  // A link needs time to be used; errors to be read.
  if (!url) setTimeout(() => dismissToast(id), level === "info" ? 4000 : 8000);
}

export function dismissToast(id: number): void {
  setToasts(list => list.filter(toast => toast.id !== id));
}

/** Runs an action of a control; a failure becomes a toast. Resolves to undefined then. */
export async function attempt<T>(action: Promise<T>): Promise<T | undefined> {
  try {
    return await action;
  } catch (error) {
    showToast("error", error instanceof Error ? error.message : String(error));
    return undefined;
  }
}
