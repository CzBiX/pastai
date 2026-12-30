import { isMac } from "../state/ui";

/** Whether the modifier of shortcuts is down, and no other but Shift. Ctrl moves the cursor on a Mac. */
export const hasModifier = (event: KeyboardEvent): boolean =>
  !event.altKey && event.metaKey === isMac && event.ctrlKey !== isMac && !isForTerminal(event);

/** Ctrl with a key is input for the program of a focused terminal. */
const isForTerminal = (event: KeyboardEvent): boolean =>
  event.ctrlKey && event.target instanceof Element && event.target.closest(".xterm") !== null;

/** A shortcut as the platform writes it. */
export const shortcut = (key: string, shift = false): string =>
  isMac ? `${shift ? "⇧" : ""}⌘${key}` : `Ctrl+${shift ? "Shift+" : ""}${key}`;

export const shiftShortcut = (key: string): string => (isMac ? `⇧${key}` : `Shift+${key}`);
export const altShortcut = (key: string): string => (isMac ? `⌥${key}` : `Alt+${key}`);
