import { createSignal } from "solid-js";

const KEY = "pastai.recent-commands";
const MAX = 50;

function load(): string[] {
  try {
    const list: unknown = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(list) ? list.filter(name => typeof name === "string") : [];
  } catch {
    return [];
  }
}

const [recentCommands, setRecentCommands] = createSignal<string[]>(load());

/** Remembers the slash command a message starts with, if any, as the last used. */
export function rememberCommand(text: string): void {
  // A second slash makes it a path.
  const name = /^\/([^\s/]+)(?=\s|$)/.exec(text.trim())?.[1];
  if (!name) return;
  // Another window may have added some.
  const next = [name, ...load().filter(other => other !== name)].slice(0, MAX);
  localStorage.setItem(KEY, JSON.stringify(next));
  setRecentCommands(next);
}

/** The last used first, by any of their names; the others keep their order after them. */
export function byLastUse<T>(commands: T[], names: (command: T) => string[]): T[] {
  const places = new Map(recentCommands().map((name, at) => [name, at]));
  return commands
    .map(command => ({ command, at: Math.min(...names(command).map(name => places.get(name) ?? MAX)) }))
    .sort((a, b) => a.at - b.at)
    .map(({ command }) => command);
}
