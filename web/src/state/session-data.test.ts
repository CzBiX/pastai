import { expect, test } from "vitest";
import type { Item, Job, Service, SessionEvent, SessionStatus, Snapshot, Subagent } from "../protocol.gen";
import { applyEvent, applySnapshot, asksUser, emptySession, prependPage, turnEnded } from "./session-data";

const item = (id: string, extra: Partial<Item> = {}): Item => ({ id, kind: "assistant", time: 0, ...extra });
const snapshot = (seq: number, items: Item[]): Snapshot => ({
  cursor: { epoch: "e", seq },
  page: { items, hasMore: true },
  state: { title: "", cwd: "/", status: "working", queue: { steering: [], followUp: [] } },
});

function session() {
  const data = emptySession();
  applySnapshot(data, snapshot(5, [item("b", { toolCallId: "t1" })]));
  let seq = 5;
  const send = (event: Omit<SessionEvent, "sessionId" | "seq">) =>
    applyEvent(data, { sessionId: "s", seq: ++seq, ...event });
  return { data, send };
}

test("events before the snapshot or seen already change nothing", () => {
  const fresh = emptySession();
  expect(applyEvent(fresh, { sessionId: "s", seq: 9, type: "items", items: [item("x")] })).toBe(true);
  expect(fresh.items).toEqual([]);
  const { data } = session();
  expect(applyEvent(data, { sessionId: "s", seq: 5, type: "items", items: [item("x")] })).toBe(true);
  expect(data.items).toHaveLength(1);
});

test("a gap is reported and nothing is applied", () => {
  const { data } = session();
  expect(applyEvent(data, { sessionId: "s", seq: 7, type: "items", items: [item("x")] })).toBe(false);
  expect(data.items).toHaveLength(1);
  expect(data.cursor?.seq).toBe(5);
});

test("a message streams and becomes an item", () => {
  const { data, send } = session();
  send({ type: "live", live: { id: "l", time: 0, blocks: [] } });
  send({ type: "block", index: 1, block: { type: "text", text: "a" } });
  send({ type: "delta", index: 1, text: "b" });
  expect(data.live?.blocks.map(block => block.text)).toEqual([undefined, "ab"]);
  send({ type: "items", items: [item("c")] });
  send({ type: "live" });
  expect(data.live).toBeNull();
  expect(data.items.map(entry => entry.id)).toEqual(["b", "c"]);
});

test("tool runs, requests and paging", () => {
  const { data, send } = session();
  send({ type: "tool", tool: { toolCallId: "t2", toolName: "bash", startedAt: 1 } });
  send({ type: "request", request: { id: "r", kind: "confirm" } });
  send({ type: "request_done", requestId: "r" });
  expect(data.requests).toEqual([]);
  expect(Object.keys(data.tools)).toEqual(["t2"]);
  send({ type: "tool_end", requestId: "t2" });
  expect(data.tools).toEqual({});
  prependPage(data, { items: [item("a", { toolCallId: "t0" })], hasMore: false });
  expect(data.items.map(entry => entry.id)).toEqual(["a", "b"]);
  expect(Object.keys(data.results).sort()).toEqual(["t0", "t1"]);
  expect(data.hasMore).toBe(false);
});

test("a command of the user stays until the transcript has it", () => {
  const { data, send } = session();
  const shell = { id: "s1", command: "ls", startedAt: 1 };
  send({ type: "shell", shell });
  send({ type: "shell", shell: { ...shell, id: "s2" } });
  send({ type: "shell", shell: { ...shell, output: "a", endedAt: 2 } });
  expect(data.shells.map(({ id, output }) => [id, output])).toEqual([
    ["s1", "a"],
    ["s2", undefined],
  ]);
  send({ type: "shell_end", requestId: "s1" });
  expect(data.shells.map(({ id }) => id)).toEqual(["s2"]);
  applySnapshot(data, snapshot(20, []));
  expect(data.shells).toEqual([]);
});

test("subagents and background tasks are updated in place", () => {
  const { data, send } = session();
  const agent = (id: string, status: Subagent["status"]): Subagent => ({ id, status, startedAt: 1 });
  const job = (id: string, output: string): Job => ({ id, kind: "bash", status: "running", startedAt: 1, output });
  send({ type: "agents", agents: [agent("A", "running"), agent("B", "running")] });
  send({ type: "agents", agents: [agent("A", "completed")] });
  expect(data.agents.map(({ id, status }) => [id, status])).toEqual([
    ["A", "completed"],
    ["B", "running"],
  ]);
  send({ type: "jobs", jobs: [job("a", ""), job("b", "")] });
  send({ type: "jobs", jobs: [job("b", "ready"), job("c", "")], removed: ["a"] });
  expect(data.jobs.map(({ id, output }) => [id, output])).toEqual([
    ["b", "ready"],
    ["c", ""],
  ]);
  applySnapshot(data, snapshot(20, []));
  expect([data.agents, data.jobs]).toEqual([[], []]);
});

test("the project's services come with the snapshot and are replaced as a whole", () => {
  const { data, send } = session();
  const service = (id: string, status: Service["status"]): Service => ({ id, name: id, status, startedAt: 1 });
  expect(data.services).toEqual([]);
  applySnapshot(data, { ...snapshot(5, []), services: [service("web", "starting"), service("db", "ready")] });
  expect(data.services.map(({ id }) => id)).toEqual(["web", "db"]);
  send({ type: "services", services: [service("api", "running"), service("web", "exited")] });
  expect(data.services.map(({ id, status }) => [id, status])).toEqual([
    ["api", "running"],
    ["web", "exited"],
  ]);
  send({ type: "services", servicesError: "Can't read services" });
  expect(data.services).toEqual([]);
  expect(data.servicesError).toBe("Can't read services");
  send({ type: "services" });
  expect(data.servicesError).toBeUndefined();
  applySnapshot(data, { ...snapshot(8, []), servicesError: "Can't read services" });
  expect(data.servicesError).toBe("Can't read services");
  send({ type: "services", services: [service("web", "running")] });
  applySnapshot(data, snapshot(20, []));
  expect(data.services).toEqual([]);
});

test("a side question streams, survives a snapshot and is put away", () => {
  const { data, send } = session();
  const turn = (question: string, answer: string) => ({ question, answer, status: "running" as const, time: 1 });
  send({ type: "btw_delta", text: "late" });
  send({ type: "btw", btw: { id: "q", turns: [turn("one", "done"), turn("two", "")] } });
  send({ type: "btw_delta", text: "a" });
  send({ type: "btw_delta", text: "b" });
  expect(data.btw?.turns.map(({ answer }) => answer)).toEqual(["done", "ab"]);
  applySnapshot(data, { ...snapshot(20, []), btw: { id: "q", turns: [turn("one", "again")] } });
  expect(data.btw?.turns[0]?.answer).toBe("again");
  applyEvent(data, { sessionId: "s", seq: 21, type: "btw" });
  expect(data.btw).toBeNull();
});

test("a turn ends when its session stops working and has something new", () => {
  const summary = (status: SessionStatus, unread = false, modifiedAt = 1) => ({ status, unread, modifiedAt });
  const working = summary("working");
  expect(turnEnded(working, summary("idle", true))).toBe(true);
  expect(turnEnded(working, summary("error", true))).toBe(true);
  expect(turnEnded(summary("needs_input", true), summary("idle", true))).toBe(true);
  // Too short to be seen working.
  expect(turnEnded(summary("idle"), summary("idle", true, 2))).toBe(true);
  expect(turnEnded(summary("idle", true), summary("idle", true, 2))).toBe(true);
  // Stopped by the user, waiting for the user, and compaction.
  expect(turnEnded(working, summary("aborted", true))).toBe(false);
  expect(turnEnded(working, summary("needs_input", true))).toBe(false);
  expect(turnEnded(working, summary("idle", false, 2))).toBe(false);
  // Marked as unread.
  expect(turnEnded(summary("idle"), summary("idle", true))).toBe(false);
});

test("a session asks once, when it starts to wait for the user", () => {
  const summary = (status: SessionStatus) => ({ status, modifiedAt: 1 });
  expect(asksUser(summary("working"), summary("needs_input"))).toBe(true);
  expect(asksUser(summary("needs_input"), summary("needs_input"))).toBe(false);
  expect(asksUser(summary("needs_input"), summary("working"))).toBe(false);
});
