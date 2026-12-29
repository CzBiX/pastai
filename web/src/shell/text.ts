import { createSignal } from "solid-js";

const [now, setNow] = createSignal(Date.now());
setInterval(() => setNow(Date.now()), 30_000);

const relative = new Intl.RelativeTimeFormat("en", { style: "narrow" });
const thisYear = new Intl.DateTimeFormat(undefined, { month: "numeric", day: "numeric" });
const otherYear = new Intl.DateTimeFormat(undefined, { year: "numeric", month: "numeric", day: "numeric" });

/** How long ago something was; keeps itself up to date. */
export function timeAgo(time: number): string {
  const minutes = Math.floor((now() - time) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return relative.format(-minutes, "minute");
  if (minutes < 24 * 60) return relative.format(-Math.floor(minutes / 60), "hour");
  if (minutes < 7 * 24 * 60) return relative.format(-Math.floor(minutes / (24 * 60)), "day");
  const date = new Date(time);
  return (date.getFullYear() === new Date(now()).getFullYear() ? thisYear : otherYear).format(date);
}

/** How long until something happens, as "4h32m" or "6d3h"; keeps itself up to date. */
export function timeUntil(time: number): string {
  const minutes = Math.max(1, Math.ceil((time - now()) / 60_000));
  const hours = Math.floor(minutes / 60);
  const days = Math.floor(hours / 24);
  if (days) return hours % 24 ? `${days}d${hours % 24}h` : `${days}d`;
  if (hours) return minutes % 60 ? `${hours}h${minutes % 60}m` : `${hours}h`;
  return `${minutes}m`;
}

/** A path with the home directory shown as ~. */
export function shortPath(path: string, home: string | undefined): string {
  if (!home || (path !== home && !path.startsWith(`${home}/`))) return path;
  return `~${path.slice(home.length)}`;
}

export const baseName = (path: string): string => path.slice(path.lastIndexOf("/") + 1) || path || "Unknown directory";

export const parentPath = (path: string): string => path.slice(0, path.lastIndexOf("/")) || "/";
