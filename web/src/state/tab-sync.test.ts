import { expect, test } from "vitest";
import type { TabList, TabsUpdateParams } from "../protocol.gen";
import { closeTab, emptyLayout, mergeTabs, openTab, sessionTab, tabKey } from "./layout";
import { TabSync } from "./tab-sync";

const tab = (id: string) => sessionTab("h", id);
const list = (...ids: string[]): TabList => ({
  tabs: ids.map(id => ({ key: tabKey(tab(id)), kind: "session", sessionId: id })),
});
const later = () => new Promise(resolve => setTimeout(resolve));

/** A device whose requests are answered by hand. */
function device() {
  const layout = emptyLayout();
  const requests: { method: string; params: unknown; answer: (result: unknown) => void; fail: () => void }[] = [];
  const sync = new TabSync(
    "h",
    <T>(method: string, params?: object) =>
      new Promise<T>((resolve, reject) =>
        requests.push({
          method,
          params: structuredClone(params),
          answer: result => resolve(result as T),
          fail: () => reject(new Error("disconnected")),
        }),
      ),
    ({ tabs }) => {
      mergeTabs(layout, "h", tabs, () => false);
      sync.push(layout);
    },
  );
  const updates = () =>
    requests.flatMap(({ method, params }) => {
      if (method !== "tabs.update") return [];
      const { open = [], close = [] } = params as TabsUpdateParams;
      return [
        [...open.map(place => `+${place.tab.sessionId}`), ...close.map(key => `-${key.split(":")[1]}`)].join(" "),
      ];
    });
  return { layout, requests, sync, updates };
}

test("changes go out one after the other, and only once the tabs of the daemon are known", async () => {
  const { layout, requests, sync, updates } = device();
  openTab(layout, tab("a"));
  sync.push(layout);
  sync.changed(list("ignored"));
  expect(requests).toEqual([]);
  void sync.load();
  requests[0]!.answer(list("b"));
  await later();
  expect(updates()).toEqual(["+a"]);

  // Closed before the daemon answered.
  closeTab(layout, tab("b"));
  sync.push(layout);
  expect(updates()).toEqual(["+a"]);
  sync.changed(list("b", "a"));
  requests.at(-1)!.answer({});
  await later();
  expect(updates()).toEqual(["+a", "-b"]);
  sync.changed(list("a"));
  requests.at(-1)!.answer({});
  await later();
  expect(updates()).toHaveLength(2);
});

test("a change the daemon did not get is sent over the next connection", async () => {
  const { layout, requests, sync, updates } = device();
  void sync.load();
  requests[0]!.answer(list("a", "b"));
  await later();
  closeTab(layout, tab("a"));
  sync.push(layout);
  requests.at(-1)!.fail();
  await later();
  sync.stop();
  openTab(layout, tab("c"));
  sync.push(layout);
  expect(updates()).toEqual(["-a"]);
  void sync.load();
  requests.at(-1)!.answer(list("a", "b"));
  await later();
  expect(updates()).toEqual(["-a", "+c -a"]);
});
