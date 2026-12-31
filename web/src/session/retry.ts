import type { Retry } from "../protocol.gen";
import { duration } from "./transcript/text";

const DAY = 24 * 60 * 60 * 1000;

export const retryReason = ({ usageLimit }: Retry): string => (usageLimit ? "Usage limit reached" : "Request failed");

/** When the request is sent again, seen from `now`. The attempts tell nothing about a wait for a quota. */
export function retryCountdown({ at, attempt, maxAttempts, usageLimit }: Retry, now: number): string {
  // Rounded up, so that it does not say 0s for a second.
  const left = Math.ceil((at - now) / 1000) * 1000;
  const days = Math.floor(left / DAY);
  const time = days > 0 ? `${days}d ${Math.floor((left % DAY) / (DAY / 24))}h` : duration(left);
  const text = left > 0 ? `retrying in ${time}` : "retrying now";
  return usageLimit ? text : `${text} (${attempt}/${maxAttempts})`;
}
