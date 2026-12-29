import { flush } from "solid-js";
import { beforeAll, expect, test, vi } from "vitest";
import { fileTab, sessionTab, terminalTab } from "./layout";

// A host exists only when it was stored before the module loads.
vi.stubGlobal(
  "WebSocket",
  class {
    close() {}
  },
);
localStorage.setItem("pastai.hosts", JSON.stringify([{ id: "h", name: "h", url: "http://h", credential: "c" }]));
const app = await import("./app");

const file = fileTab("h", "/w", "a.ts");
const [idle, busy, gone] = [terminalTab("h", "idle"), terminalTab("h", "busy"), terminalTab("h", "gone")];
const requests: unknown[] = [];

const settled = async () => {
  await new Promise(resolve => setTimeout(resolve));
  flush();
};
const open = () =>
  app.layout.panes.flatMap(pane => pane.tabs.map(tab => ("terminalId" in tab ? tab.terminalId : tab.kind)));

beforeAll(() => {
  const host = app.findHost("h")!;
  const terminal = { cwd: "/w", title: "sh", createdAt: 1, cols: 80, rows: 24 };
  host.terminals.replace({
    terminals: [
      { ...terminal, id: "idle" },
      { ...terminal, id: "busy" },
    ],
  });
  host.document = (() => ({ state: { unsaved: true } })) as unknown as typeof host.document;
  vi.spyOn(host.connection, "request").mockImplementation((method, params) => {
    requests.push([method, params]);
    const { terminalId, force } = params as { terminalId: string; force: boolean };
    return Promise.resolve(terminalId === "busy" && !force ? { running: "vim" } : {}) as Promise<never>;
  });
});

test("closing several tabs asks for each that would lose something, and closes the others", async () => {
  for (const tab of [sessionTab("h", "s"), file, idle, busy, gone]) app.showTab(tab);
  app.keepTab(file);
  await settled();
  for (const tab of [file, idle, busy, gone]) app.closeTab(tab);
  await settled();
  expect(open().filter(name => name !== "session")).toEqual(["file", "busy"]);
  expect(app.closingTabs()).toEqual([{ tab: file }, { tab: busy, program: "vim" }]);

  app.cancelClosing(file);
  app.discardTab(busy);
  await settled();
  expect(open()).toContain("file");
  expect(open()).not.toContain("busy");
  expect(app.closingTabs()).toEqual([]);
  expect(requests.at(-1)).toEqual(["terminal.close", { terminalId: "busy", force: true }]);
});

test("a closed terminal is nothing to go back to, unlike a file or a session", async () => {
  expect(app.isEnded(gone)).toBe(true);
  expect(app.isEnded(idle)).toBe(false);
  expect(app.isEnded(fileTab("h", "/w", "b.ts"))).toBe(false);
  // Opened by its address, it says what became of it.
  app.showTab(gone);
  await settled();
  expect(app.isEnded(gone)).toBe(false);
});

test("the tab of a terminal UI goes back to its session when the terminal is gone", async () => {
  const host = app.findHost("h")!;
  const terminal = { id: "ui", sessionId: "s2", cwd: "/w", title: "omp", createdAt: 2, cols: 80, rows: 24 };
  host.terminals.replace({ terminals: [terminal] });
  // Opened by its address, which does not name the session.
  app.showTab(terminalTab("h", "ui"));
  await settled();
  const [opened] = app.staleTerminalTabs().filter(tab => tab.terminalId === "ui");
  app.settleTerminalTab(opened!);
  await settled();
  expect(app.staleTerminalTabs().filter(tab => tab.terminalId === "ui")).toEqual([]);

  host.terminals.replace({ terminals: [] });
  await settled();
  const [ended] = app.staleTerminalTabs();
  expect(ended).toMatchObject({ terminalId: "ui", sessionId: "s2" });
  app.settleTerminalTab({ ...ended! });
  await settled();
  expect(open()).not.toContain("ui");
  expect(app.isShown(sessionTab("h", "s2"))).toBe(true);
});

test("a session deleted in its terminal UI is not opened again", async () => {
  const host = app.findHost("h")!;
  Object.defineProperty(host, "list", { value: { loaded: true, workspaces: [], sessions: {} } });
  const terminal = { id: "ui2", sessionId: "gone", cwd: "/w", title: "omp", createdAt: 3, cols: 80, rows: 24 };
  host.terminals.replace({ terminals: [terminal] });
  app.showTab(terminalTab("h", "ui2", "/w", "gone"));
  await settled();
  // Its own tab closed with it.
  host.terminals.replace({ terminals: [] });
  await settled();
  app.settleTerminalTab(terminalTab("h", "ui2", "/w", "gone"));
  await settled();
  expect(open()).not.toContain("ui2");
  expect(app.isShown(sessionTab("h", "gone"))).toBe(false);
});
