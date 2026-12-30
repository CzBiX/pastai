import { createSignal } from "solid-js";

export interface PairTarget {
  url: string;
  token: string;
}

/** The address and token of a whole pair link; undefined when it is something else. */
export function parseLink(text: string): PairTarget | undefined {
  const link = URL.parse(text.trim());
  const token = link && new URLSearchParams(link.hash.slice(1)).get("pair");
  if (!token || !/^https?:$/.test(link.protocol)) return undefined;
  return { url: link.origin, token };
}

/** What the pasted text pairs with: a link with the address in it, a token alone with the daemon at `url`. */
export function parseTarget(text: string, url?: string): PairTarget | undefined {
  const token = text.trim();
  // An incomplete link is no token: it would go to another daemon than the link says.
  return parseLink(text) ?? (url && /^[^\s/#?]+$/.test(token) ? { url, token } : undefined);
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
