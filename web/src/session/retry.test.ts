import { expect, test } from "vitest";
import type { Retry } from "../protocol.gen";
import { retryCountdown } from "./retry";

const SECOND = 1000;
const HOUR = 3600 * SECOND;
const retry: Retry = { at: 0, attempt: 2, maxAttempts: 10, error: "overloaded" };
const quota: Retry = { ...retry, usageLimit: true };

test("the countdown to a retry, from days to its end", () => {
  expect(retryCountdown(quota, -(6 * 24 + 3) * HOUR)).toBe("retrying in 6d 3h");
  expect(retryCountdown(quota, -(2 * HOUR + 14 * 60 * SECOND))).toBe("retrying in 2h 14m");
  expect(retryCountdown(quota, -61 * SECOND)).toBe("retrying in 1m 1s");
  expect(retryCountdown(quota, -1)).toBe("retrying in 1s");
  expect(retryCountdown(quota, 0)).toBe("retrying now");
  expect(retryCountdown(quota, 5 * SECOND)).toBe("retrying now");
});

test("a failure that is not about the quota names the attempt", () => {
  expect(retryCountdown(retry, -8 * SECOND)).toBe("retrying in 8s (2/10)");
  expect(retryCountdown(retry, 0)).toBe("retrying now (2/10)");
});
