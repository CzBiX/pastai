import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { ServiceLogsResult } from "../../protocol.gen";
import { LogFollower, LOGS_GAP, LOGS_RETRY, type LogsState } from "./log-follower";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

function follow() {
  const asked: (number | undefined)[] = [];
  const shown: string[] = [];
  let answer: PromiseWithResolvers<ServiceLogsResult>;
  let state: LogsState = { run: 1, running: true, active: true };
  const follower = new LogFollower(
    cursor => {
      asked.push(cursor);
      answer = Promise.withResolvers();
      return answer.promise;
    },
    text => shown.push(text),
    error => shown.push(`failed: ${(error as Error).message}`),
  );
  const settle = () => vi.advanceTimersByTimeAsync(0);
  return {
    asked,
    shown,
    follower,
    update: (change: Partial<LogsState> = {}) => follower.update((state = { ...state, ...change })),
    answer: (text: string, cursor: number) => {
      answer.resolve({ text, cursor });
      return settle();
    },
    fail: (message: string) => {
      answer.reject(new Error(message));
      return settle();
    },
  };
}

test("output is read once, then followed with the cursor, one request at a time and not too often", async () => {
  const logs = follow();
  logs.update();
  logs.update();
  expect(logs.asked).toEqual([undefined]);
  await logs.answer("a", 5);
  logs.update();
  await vi.advanceTimersByTimeAsync(LOGS_GAP - 1);
  expect(logs.asked).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(1);
  expect(logs.asked).toEqual([undefined, 5]);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(logs.asked).toHaveLength(2);
  await logs.answer("ab", 7);
  await vi.advanceTimersByTimeAsync(LOGS_GAP);
  expect(logs.asked).toEqual([undefined, 5, 7]);
  expect(logs.shown).toEqual(["a", "ab"]);
});

test("the final output is read after the service ended, also when a request was on its way", async () => {
  const logs = follow();
  logs.update();
  await logs.answer("a", 5);
  await vi.advanceTimersByTimeAsync(LOGS_GAP);
  logs.update({ running: false });
  await logs.answer("ab", 6);
  await vi.advanceTimersByTimeAsync(LOGS_GAP);
  expect(logs.asked).toEqual([undefined, 5, undefined]);
  await logs.answer("abc", 7);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(logs.asked).toHaveLength(3);
  expect(logs.shown).toEqual(["a", "ab", "abc"]);
});

test("an ended service is read once", async () => {
  const logs = follow();
  logs.update({ running: false });
  await logs.answer("a", 5);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(logs.asked).toEqual([undefined]);
});

test("nothing is asked while the page is hidden or offline", async () => {
  const logs = follow();
  logs.update({ active: false });
  await vi.advanceTimersByTimeAsync(60_000);
  expect(logs.asked).toEqual([]);
  logs.update({ active: true });
  expect(logs.asked).toEqual([undefined]);
  logs.update({ active: false });
  await logs.answer("a", 5);
  logs.update({ running: false });
  await vi.advanceTimersByTimeAsync(60_000);
  expect(logs.asked).toHaveLength(1);
  // It ended meanwhile.
  logs.update({ active: true });
  expect(logs.asked).toEqual([undefined, undefined]);
});

test("after a failure it goes on, with a pause", async () => {
  const logs = follow();
  logs.update();
  await logs.answer("a", 5);
  await vi.advanceTimersByTimeAsync(LOGS_GAP);
  await logs.fail("gone");
  await vi.advanceTimersByTimeAsync(LOGS_RETRY - 1);
  expect(logs.asked).toHaveLength(2);
  await vi.advanceTimersByTimeAsync(1);
  expect(logs.asked).toEqual([undefined, 5, undefined]);
  await logs.answer("ab", 6);
  expect(logs.shown).toEqual(["a", "failed: gone", "ab"]);
});

test("a returning connection does not wait for the pause", async () => {
  const logs = follow();
  logs.update();
  await logs.fail("Connection lost");
  logs.update({ active: false });
  logs.update({ active: true });
  expect(logs.asked).toEqual([undefined, undefined]);
});

test("a service that was started again is read from its start", async () => {
  const logs = follow();
  logs.update();
  await logs.answer("a lot", 5000);
  logs.update({ run: 2 });
  await vi.advanceTimersByTimeAsync(LOGS_GAP);
  await logs.answer("b", 3);
  await vi.advanceTimersByTimeAsync(LOGS_GAP);
  expect(logs.asked).toEqual([undefined, undefined, 3]);
});

test("a closed row asks and shows nothing more", async () => {
  const logs = follow();
  logs.update();
  logs.follower.close();
  await logs.answer("a", 5);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(logs.asked).toHaveLength(1);
  expect(logs.shown).toEqual([]);
});
