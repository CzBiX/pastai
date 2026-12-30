import { expect, test } from "vitest";
import type { Service } from "../../protocol.gen";
import { countLabel, isRunning, serviceFacts, serviceStatus, tasksLabel, waitedServices } from "./work";

const service = (extra: Partial<Service>): Service => ({
  id: "1",
  name: "web",
  status: "running",
  startedAt: 1,
  ...extra,
});

const list = (...states: ("running" | "pending" | "completed" | "failed")[]) => states.map(status => ({ status }));

test("a list is named by what runs, or by all of it once nothing does", () => {
  expect(countLabel(list("completed", "running", "pending"), "subagent")).toBe("2 subagents running");
  expect(countLabel(list("failed", "running"), "background task")).toBe("1 background task running");
  expect(countLabel(list("completed", "failed"), "subagent")).toBe("2 subagents");
});

test("the button counts only tasks, and names the session's own services when there are none", () => {
  expect(tasksLabel([{ status: "running" }, { status: "completed" }], [service({})])).toBe("1 background task running");
  expect(tasksLabel([{ status: "completed" }], [service({})])).toBe("1 background task");
  expect(tasksLabel([], [service({}), service({ id: "2" })])).toBe("Services");
  expect(tasksLabel([], [service({ other: true })])).toBeUndefined();
  expect(tasksLabel([], [service({ other: true }), service({ id: "2" })])).toBe("Services");
  expect(tasksLabel([], [])).toBeUndefined();
  expect(tasksLabel([], [], "Can't read services")).toBe("Services unavailable");
  expect(tasksLabel([{ status: "completed" }], [], "Can't read services")).toBe("1 background task");
});

test("a wait is for the services of the session itself that ran when it began", () => {
  const own = service({ id: "own", owner: "s", status: "ready" });
  const others = [
    service({ id: "ended", owner: "s", status: "exited", endedAt: 9 }),
    service({ id: "source", owner: "forked from" }),
    service({ id: "unknown" }),
  ];
  const stopped = service({ id: "stopped", owner: "s", status: "exited", endedAt: 11 });
  expect(waitedServices([...others, own, stopped], "s", 10)).toEqual([own, stopped]);
});

test("a service is live until it exited or failed", () => {
  const live = (["starting", "running", "ready", "restarting", "stopping", "exited", "failed"] as const).filter(
    status => isRunning({ status }),
  );
  expect(live).toEqual(["starting", "running", "ready", "restarting", "stopping"]);
});

test("a service that exited with an error has failed", () => {
  expect(serviceStatus({ status: "exited" })).toBe("exited");
  expect(serviceStatus({ status: "exited", exitCode: 0 })).toBe("exited");
  expect(serviceStatus({ status: "exited", exitCode: 1 })).toBe("failed");
  expect(serviceStatus({ status: "failed" })).toBe("failed");
  expect(serviceStatus({ status: "restarting", exitCode: 1 })).toBe("restarting");
});

test("the facts of a service tell what is unusual and who started it", () => {
  expect(serviceFacts(service({}))).toBe("");
  expect(serviceFacts(service({ status: "ready" }), "Fix login")).toBe("started by Fix login");
  expect(serviceFacts(service({ status: "restarting", exitCode: 1, restarts: 1 }))).toBe("restarting · 1 restart");
  expect(serviceFacts(service({ status: "exited", exitCode: 0 }))).toBe("");
  expect(serviceFacts(service({ status: "failed", exitCode: 137, restarts: 3 }))).toBe("exit code 137 · 3 restarts");
});
