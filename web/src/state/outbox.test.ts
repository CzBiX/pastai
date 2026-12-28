import { expect, test } from "vitest";
import type { Item, SessionState } from "../protocol.gen";
import { hasArrived, type Unsent } from "./outbox";

const user = (id: string, text: string, truncated?: number): Item => ({
  id,
  kind: "user",
  time: 0,
  blocks: [{ type: "text", text, truncated }],
});
const snapshot = (items: Item[], steering: string[] = []) => ({
  page: { items, hasMore: false },
  state: { title: "", cwd: "", status: "idle", queue: { steering, followUp: [] } } satisfies SessionState,
});
const unsent: Unsent = { text: "hello world", images: 0, after: "b", prompted: true };

test("an equal message counts only when it is newer", () => {
  const older = [user("a", "hello world"), user("b", "other")];
  expect(hasArrived(unsent, snapshot(older))).toBe(false);
  expect(hasArrived(unsent, snapshot([...older, user("c", "hello world")]))).toBe(true);
});

test("the last known item may have left the page", () => {
  expect(hasArrived(unsent, snapshot([user("x", "hello world")]))).toBe(true);
});

test("a queued or shortened message has arrived", () => {
  expect(hasArrived(unsent, snapshot([user("b", "other")], ["hello world"]))).toBe(true);
  expect(hasArrived(unsent, snapshot([user("b", "other"), user("c", "hello", 11)]))).toBe(true);
});

test("a message whose upload was cut off never arrived", () => {
  expect(hasArrived({ ...unsent, prompted: false }, snapshot([user("c", "hello world")]))).toBe(false);
});
