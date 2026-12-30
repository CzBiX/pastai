import { createEffect } from "solid-js";
import type { ConnectionStatus } from "../lib/connection";
import { dismissToast, showPrompt } from "../state/toast";

// Without HTTPS or localhost there is none, and the daemon serves its current files on every load.
const worker = navigator.serviceWorker as ServiceWorkerContainer | undefined;

/** Whether this page came from the files of a service worker, so that the next worker has newer ones. */
let controlled = !!worker?.controller;
let prompt: number | undefined;

// The worker of a new build takes over by itself, so that every reload gets the new version. The page only has to be
// told: reloading it unasked could interrupt the user.
worker?.addEventListener("controllerchange", () => {
  if (controlled) {
    if (prompt !== undefined) dismissToast(prompt);
    prompt = showPrompt("A new version of Pastai is available", { label: "Reload", run: () => location.reload() });
  }
  controlled = true;
});

/** The browser itself looks for a new version only when a page loads. */
async function checkForUpdate(): Promise<void> {
  try {
    await (await worker?.getRegistration())?.update();
  } catch {
    // Offline; the next occasion comes.
  }
}

/**
 * Looks for a new version of the page when the daemon it came from answers again: it may have been restarted
 * for an upgrade.
 */
export function createPageUpdate(own: () => ConnectionStatus | undefined): void {
  createEffect(own, status => {
    if (status === "online" || status === "incompatible") void checkForUpdate();
  });
}
