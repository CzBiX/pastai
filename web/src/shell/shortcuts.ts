import { onSettled } from "solid-js";
import { hasModifier } from "../files/keys";
import { changeLayout, closeTab, layout } from "../state/app";
import type { Host } from "../state/host";
import { ownWindow } from "../state/ui";
import { createNewSession, createNewTerminal } from "./new-session";
import { focusedTab } from "./tab-info";

const ignore = () => {};

/**
 * Ctrl/Cmd with W, T, N, a digit, or Shift and a bracket, for the tabs of the focused pane. Only in a window of
 * its own: in a tab of the browser these keys are for the browser's tabs. `current` is the host for new tabs
 * while none is open.
 */
export function createTabShortcuts(current: () => Host): void {
  const newSession = createNewSession(current, focusedTab);
  const newTerminal = createNewTerminal(current, focusedTab);

  const show = (index: number) => {
    if (layout.panes[layout.focused]!.tabs[index])
      changeLayout(draft => void (draft.panes[draft.focused]!.active = index));
  };
  const step = (by: number) => {
    const { tabs, active } = layout.panes[layout.focused]!;
    if (tabs.length > 1) show((active + by + tabs.length) % tabs.length);
  };

  /** What a shortcut does; undefined leaves the key to the browser. */
  const actionOf = (event: KeyboardEvent): (() => void) | undefined => {
    // A key held down would close one tab after the other, and then the window.
    // Behind a dialog or menu the tabs are to stay: Kobalte sets this style for modal ones, which context menus are not.
    const blocked =
      event.repeat ||
      document.body.style.pointerEvents === "none" ||
      document.querySelector("[role=menu][data-expanded]") !== null;
    const unlessBlocked = (action: () => void) => (blocked ? ignore : action);
    if (event.shiftKey) {
      if (event.code === "BracketLeft") return unlessBlocked(() => step(-1));
      if (event.code === "BracketRight") return unlessBlocked(() => step(1));
      return undefined;
    }
    const digit = /^Digit([1-9])$/.exec(event.code)?.[1];
    if (digit) return unlessBlocked(() => show(Number(digit) - 1));
    switch (event.key.toLowerCase()) {
      case "w": {
        const tab = focusedTab();
        // Without a tab it closes the window.
        return tab || blocked ? unlessBlocked(() => closeTab(tab!)) : undefined;
      }
      case "t":
        return unlessBlocked(() => {
          if (!newTerminal.starting()) void newTerminal.start();
        });
      case "n":
        return unlessBlocked(() => {
          if (!newSession.starting()) void newSession.start();
        });
      default:
        return undefined;
    }
  };

  onSettled(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!ownWindow() || !hasModifier(event)) return;
      const action = actionOf(event);
      if (!action) return;
      event.preventDefault();
      event.stopPropagation();
      action();
    };
    // Before the editor and the terminal, which have a use for some of these keys.
    window.addEventListener("keydown", onKeyDown, { capture: true });
    return () => window.removeEventListener("keydown", onKeyDown, { capture: true });
  });
}
