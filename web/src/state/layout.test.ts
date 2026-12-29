import { expect, test } from "vitest";
import {
  closeTab,
  emptyLayout,
  isOnlyTab,
  type Layout,
  keepTab,
  moveTab,
  openTab,
  parseLayout,
  sessionTab,
  splitTab,
} from "./layout";

const tab = (sessionId: string) => sessionTab("h", sessionId);
const show = (layout: Layout) =>
  layout.panes
    .map((pane, index) => {
      const tabs = pane.tabs.map((item, at) => (at === pane.active ? `[${item.sessionId}]` : item.sessionId)).join(" ");
      return index === layout.focused ? `*${tabs}` : tabs;
    })
    .join(" | ");

function open(...ids: string[]): Layout {
  const layout = emptyLayout();
  for (const id of ids) openTab(layout, tab(id));
  return layout;
}

test("opening shows a tab once, beside its origin when there is one", () => {
  const layout = open("a", "b", "c", "a");
  expect(show(layout)).toBe("*[a] b c");
  openTab(layout, tab("d"), { after: tab("a") });
  expect(show(layout)).toBe("*a [d] b c");
  openTab(layout, tab("e"), { after: tab("a"), background: true });
  expect(show(layout)).toBe("*a e [d] b c");
});

test("a preview gives its place to the next one until it is kept", () => {
  const preview = (layout: Layout, id: string, mustKeep = false) =>
    openTab(layout, tab(id), { preview: true, mustKeep: () => mustKeep })?.sessionId;
  const layout = open("a", "b");
  openTab(layout, tab("a"));
  expect(preview(layout, "p")).toBeUndefined();
  openTab(layout, tab("c"));
  expect(show(layout)).toBe("*a b p [c]");
  expect(preview(layout, "q")).toBe("p");
  expect(show(layout)).toBe("*a b [q] c");
  // Going to a tab that is open leaves both as they are.
  expect(preview(layout, "a")).toBeUndefined();
  expect(preview(layout, "q")).toBeUndefined();
  keepTab(layout, tab("q"));
  expect(preview(layout, "r")).toBeUndefined();
  expect(preview(layout, "s", true)).toBeUndefined();
  expect(show(layout)).toBe("*a b q c r [s]");
  expect(preview(layout, "t")).toBe("s");
});

test("each pane has its own preview, and moving one keeps it", () => {
  const layout = open("a");
  openTab(layout, tab("p"), { preview: true });
  splitTab(layout, tab("p"));
  expect(openTab(layout, tab("q"), { preview: true })).toBeUndefined();
  layout.focused = 0;
  expect(openTab(layout, tab("r"), { preview: true })).toBeUndefined();
  expect(show(layout)).toBe("*a [r] | p [q]");
});

test("the first tab opened in the background is the one shown", () => {
  const layout = emptyLayout();
  openTab(layout, tab("a"), { background: true });
  expect(show(layout)).toBe("*[a]");
});

test("closing keeps the shown tab, or shows a neighbour", () => {
  const layout = open("a", "b", "c");
  closeTab(layout, tab("a"));
  expect(show(layout)).toBe("*b [c]");
  closeTab(layout, tab("c"));
  expect(show(layout)).toBe("*[b]");
  closeTab(layout, tab("b"));
  expect(show(layout)).toBe("*");
  const middle = open("a", "b", "c");
  openTab(middle, tab("b"));
  closeTab(middle, tab("b"));
  expect(show(middle)).toMatch(/^\*(\[a\] c|a \[c\])$/);
});

test("splitting and moving tabs; an emptied pane disappears", () => {
  const layout = open("a", "b", "c");
  splitTab(layout, tab("a"));
  expect(show(layout)).toBe("b [c] | *[a]");
  splitTab(layout, tab("a"));
  expect(layout.panes).toHaveLength(2);
  moveTab(layout, tab("b"), layout.panes[1]!.id, 0);
  expect(show(layout)).toBe("[c] | *[b] a");
  moveTab(layout, tab("c"), layout.panes[1]!.id, 2);
  expect(show(layout)).toBe("*b a [c]");
  moveTab(layout, tab("b"), layout.panes[0]!.id, 3);
  expect(show(layout)).toBe("*a c [b]");
});

test("closing the last tab of a pane before the focused one", () => {
  const layout = open("a", "b");
  splitTab(layout, tab("b"));
  closeTab(layout, tab("a"));
  expect(show(layout)).toBe("*[b]");
});

test("the only tab is the last one of all panes", () => {
  const layout = open("a", "b");
  splitTab(layout, tab("b"));
  expect(isOnlyTab(layout, tab("b"))).toBe(false);
  closeTab(layout, tab("a"));
  expect(isOnlyTab(layout, tab("b"))).toBe(true);
  expect(isOnlyTab(layout, tab("a"))).toBe(false);
});

test("only a sound stored layout is used", () => {
  const layout = open("a");
  expect(parseLayout(JSON.stringify(layout))).toEqual(layout);
  // As stored before tabs had a kind.
  const old = JSON.stringify(layout).replace(`"kind":"session",`, "");
  expect(parseLayout(old)).toEqual(layout);
  for (const bad of [
    null,
    "",
    "{",
    "null",
    "[]",
    '{"panes":[],"focused":0}',
    '{"panes":[{"id":"1","tabs":[],"active":0,"size":1}],"focused":3}',
  ]) {
    expect(parseLayout(bad)).toBeUndefined();
  }
});
