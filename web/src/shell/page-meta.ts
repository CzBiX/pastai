import { createEffect, createMemo } from "solid-js";
import { hosts } from "../state/app";
import { theme } from "../state/ui";
import { listSessions } from "./session-groups";
import { focusedTab, tabInfo } from "./tab-info";

/** Keeps the document title, the favicon and the browser's own colors in step with the page. */
export function createPageMeta(): void {
  const overview = createMemo(() => {
    let waiting = 0;
    let working = false;
    let ready = false;
    for (const host of hosts()) {
      for (const { archived, status, unread } of listSessions(host)) {
        if (archived) continue;
        if (status === "needs_input") waiting++;
        else if (status === "working" || status === "starting") working = true;
        else if (unread) ready = true;
      }
    }
    return { waiting, working, ready };
  });
  // What waits for the user comes first: other sessions at work must not hide it.
  const icon = createMemo(() => {
    const { waiting, working, ready } = overview();
    if (waiting > 0) return "/icon-input.svg";
    if (working) return "/icon-working.svg";
    return ready ? "/icon-ready.svg" : "/icon.svg";
  });
  createEffect(icon, href => {
    const link = document.querySelector<HTMLLinkElement>("link[rel=icon]");
    if (link) link.href = href;
  });
  const title = createMemo(() => {
    const tab = hosts().length > 0 ? focusedTab() : undefined;
    const { waiting } = overview();
    return `${waiting > 0 ? `(${waiting}) ` : ""}${tab ? `${tabInfo(tab).title} · ` : ""}Pastai`;
  });
  createEffect(title, value => void (document.title = value));

  // Same rule as the script public/theme.js.
  createEffect(theme, forced => {
    for (const meta of document.querySelectorAll<HTMLMetaElement>("meta[name=theme-color]")) {
      const scheme = meta.dataset.scheme;
      meta.media = forced === "system" ? `(prefers-color-scheme: ${scheme})` : forced === scheme ? "all" : "not all";
    }
  });
}
