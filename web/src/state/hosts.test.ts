import { flush } from "solid-js";
import { beforeEach, expect, test, vi } from "vitest";
import { fileTab, sessionTab, tabKey } from "./layout";

/** Answers every handshake with what `answer` holds for the address. */
const answers: Record<string, object> = {};
const sockets: FakeSocket[] = [];
class FakeSocket {
  bufferedAmount = 0;
  onopen?: () => void;
  onclose?: (event: object) => void;
  onmessage?: (event: { data: string }) => void;
  readonly url: string;
  constructor(url: string) {
    this.url = url;
    sockets.push(this);
    setTimeout(() => this.onopen?.());
  }
  send(data: string) {
    const { id, method } = JSON.parse(data) as { id: number; method: string };
    if (method === "auth" || method === "pair") setTimeout(() => this.receive({ id, ...answers[this.url] }));
  }
  receive(frame: object) {
    this.onmessage?.({ data: JSON.stringify(frame) });
  }
  close() {}
}
vi.stubGlobal("WebSocket", FakeSocket);
const app = await import("./app");

const accept = (hostId: string, hostTitle?: string) => ({
  result: { hostId, hostName: `${hostId}-computer`, hostTitle, credential: "c", capabilities: [] },
});
const refuse = { error: { code: "unauthorized", message: "revoked" } };
const settled = async () => {
  for (let i = 0; i < 4; i++) await new Promise(resolve => setTimeout(resolve));
  flush();
};
const pair = async (url: string) => {
  await app.pair(url, "token", "device");
  await settled();
};
const names = () => app.hosts().map(host => host.name());
const stored = () => (JSON.parse(localStorage.getItem("pastai.hosts")!) as { name: string }[]).map(host => host.name);

beforeEach(async () => {
  for (const host of app.hosts()) app.removeHost(host.id);
  await settled();
  answers["ws://a/ws"] = accept("a");
  answers["ws://b/ws"] = accept("b", "Build box");
  await pair("http://a");
  await pair("http://b");
});

test("a host goes by its title, and by the name of the computer without one", async () => {
  expect(names()).toEqual(["a-computer", "Build box"]);
  const socket = sockets.findLast(({ url }) => url === "ws://b/ws")!;
  socket.receive({ event: "host", data: { title: "Tower" } });
  await settled();
  expect(names()).toEqual(["a-computer", "Tower"]);
  expect(stored()).toEqual(["a-computer", "Tower"]);
  socket.receive({ event: "host", data: { title: "" } });
  await settled();
  expect(names()).toEqual(["a-computer", "b-computer"]);
});

test("a host that is paired again keeps its place and its tabs", async () => {
  app.showTab(sessionTab("a", "s"));
  await pair("http://a");
  expect(app.hosts().map(host => host.id)).toEqual(["a", "b"]);
  expect(app.isShown(sessionTab("a", "s"))).toBe(true);
});

test("a daemon set up anew replaces its old entry, and no other host that was revoked", async () => {
  answers["ws://a/ws"] = answers["ws://b/ws"] = refuse;
  // Connect again with the refused credentials.
  for (const { url } of app.hosts().map(host => host.record))
    sockets.findLast(s => s.url.includes(new URL(url).host))!.onclose!({ code: 4001 });
  await settled();
  answers["ws://a/ws"] = accept("new");
  await pair("http://a");
  expect(app.hosts().map(host => host.id)).toEqual(["b", "new"]);
});

test("removing a host closes its tabs only", async () => {
  const [gone, kept] = [fileTab("a", "/w", "x.ts"), sessionTab("b", "s")];
  for (const tab of [kept, gone]) {
    app.showTab(tab);
    app.keepTab(tab);
  }
  await settled();
  app.removeHost("a");
  await settled();
  expect(app.layout.panes.flatMap(pane => pane.tabs.map(tabKey))).toEqual([tabKey(kept)]);
  expect(names()).toEqual(["Build box"]);
  expect(stored()).toEqual(["Build box"]);
});
