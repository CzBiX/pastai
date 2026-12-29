const isMac = /Mac|iPhone|iPad/.test(navigator.platform);

/** Whether the modifier of shortcuts is down, and no other but Shift. Ctrl moves the cursor on a Mac. */
export const hasModifier = (event: KeyboardEvent): boolean =>
  !event.altKey && event.metaKey === isMac && event.ctrlKey !== isMac;

/** A shortcut as the platform writes it. */
export const shortcut = (key: string, shift = false): string =>
  isMac ? `${shift ? "⇧" : ""}⌘${key}` : `Ctrl+${shift ? "Shift+" : ""}${key}`;
