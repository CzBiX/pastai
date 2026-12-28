import { createSignal } from "solid-js";

function media(query: string): () => boolean {
  const list = window.matchMedia(query);
  const [matches, setMatches] = createSignal(list.matches);
  list.addEventListener("change", () => setMatches(list.matches));
  return matches;
}

export const isMobile = media("(max-width: 599px)");
/** Touch as the main pointer: Enter makes a new line, controls are larger. */
export const isTouch = media("(pointer: coarse)");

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
