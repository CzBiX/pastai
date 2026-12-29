import { createSignal } from "solid-js";

/** The token in what the user pasted: a whole pair link or the token itself. */
export function parseToken(text: string): string {
  const [, linked] = /[#&?]pair=([^&\s]*)/.exec(text) ?? [];
  return decodeURIComponent(linked ?? text.trim());
}

/** The address and token of a whole pair link; undefined when it is something else. */
export function parseLink(text: string): { url: string; token: string } | undefined {
  const link = URL.parse(text.trim());
  const token = link && parseToken(link.hash);
  if (!token || !/^https?:$/.test(link.protocol)) return undefined;
  return { url: link.origin, token };
}

/** Takes the token out of the address, where it must not stay. */
function takeToken(): string {
  const token = new URLSearchParams(location.hash.slice(1)).get("pair");
  if (token === null) return "";
  history.replaceState(history.state, "", location.pathname + location.search);
  return token;
}

const [linkToken, setLinkToken] = createSignal(takeToken());
/** Token of the pair link this page was opened with, until it is paired. */
export { linkToken };
export const forgetLinkToken = (): void => void setLinkToken("");

window.addEventListener("hashchange", () => {
  const token = takeToken();
  if (token) setLinkToken(token);
});

/** What to call this device, e.g. "iPhone Safari". */
export function deviceName(agent: string, touchPoints: number): string {
  const system =
    /iPhone|iPad|Android|Windows|CrOS/.exec(agent)?.[0] ??
    // iPadOS calls itself a Mac.
    (/Macintosh/.test(agent) ? (touchPoints > 1 ? "iPad" : "Mac") : /Linux/.test(agent) ? "Linux" : "");
  const browser = /Edg/.test(agent)
    ? "Edge"
    : /Firefox|FxiOS/.test(agent)
      ? "Firefox"
      : /Chrome|CriOS/.test(agent)
        ? "Chrome"
        : /Safari/.test(agent)
          ? "Safari"
          : "Browser";
  return `${system} ${browser}`.trim();
}
