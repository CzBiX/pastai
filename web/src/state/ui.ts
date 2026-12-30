import { createSignal } from "solid-js";

function media(query: string): () => boolean {
  const list = window.matchMedia(query);
  const [matches, setMatches] = createSignal(list.matches);
  list.addEventListener("change", () => setMatches(list.matches));
  return matches;
}

export const isMac = /Mac|iPhone|iPad/.test(navigator.platform);

export const isMobile = media("(max-width: 599px)");
/** Touch as the main pointer: Enter makes a new line, controls are larger. */
export const isTouch = media("(pointer: coarse)");

const standalone = media("(display-mode: standalone)");
const fullscreen = media("(display-mode: fullscreen)");
const OWN_WINDOW = "pastai.own-window";
if (standalone()) sessionStorage.setItem(OWN_WINDOW, "true");
/**
 * Whether this is an installed app with a window of its own, rather than a tab of the browser.
 * In full screen both only say that they are, also after a reload.
 */
export const ownWindow = (): boolean => standalone() || (fullscreen() && sessionStorage.getItem(OWN_WINDOW) !== null);

const viewport = window.visualViewport;
const covered = () =>
  // Zoomed in, the visual viewport is smaller without a keyboard.
  viewport && Math.abs(viewport.scale - 1) < 0.01
    ? Math.max(0, Math.round(window.innerHeight - viewport.height - viewport.offsetTop))
    : 0;
const [keyboardInset, setKeyboardInset] = createSignal(covered());
/** Height at the bottom of the page that the on-screen keyboard covers, in browsers that do not resize the page for it. */
export { keyboardInset };
viewport?.addEventListener("resize", () => setKeyboardInset(covered()));
viewport?.addEventListener("scroll", () => setKeyboardInset(covered()));

/** Whether a dark scheme is in use, chosen here or by the system. */
const systemDark = media("(prefers-color-scheme: dark)");
export const isDark = (): boolean => (theme() === "system" ? systemDark() : theme() === "dark");

export type Theme = "system" | "light" | "dark";

const THEME = "pastai.theme";
const stored = localStorage.getItem(THEME);
const [theme, setThemeSignal] = createSignal<Theme>(stored === "light" || stored === "dark" ? stored : "system");
export { theme };

/** public/theme.js applies the stored theme when the page loads. */
export function setTheme(value: Theme): void {
  localStorage.setItem(THEME, value);
  setThemeSignal(value);
  if (value === "system") delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = value;
}
