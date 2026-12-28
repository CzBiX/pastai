import { createEffect, createMemo } from "solid-js";
import { hosts } from "../state/app";
import { theme } from "../state/ui";
import { listSessions } from "./session-groups";
import { focusedTab, tabInfo } from "./tab-info";

/** Keeps the document title and the browser's own colors in step with the page. */
export function createPageMeta(): void {
  const waiting = createMemo(() => {
    let count = 0;
    for (const host of hosts()) {
      for (const session of listSessions(host)) if (session.status === "needs_input" && !session.archived) count++;
    }
    return count;
  });
  const title = createMemo(() => {
    const tab = hosts().length > 0 ? focusedTab() : undefined;
    return `${waiting() > 0 ? `(${waiting()}) ` : ""}${tab ? `${tabInfo(tab).title} · ` : ""}pastai`;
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
