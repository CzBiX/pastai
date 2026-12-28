import { expect, test } from "vitest";
import { closeTab, emptyLayout, type Layout, moveTab, openTab, parseLayout, splitTab, type Tab } from "./layout";

const tab = (sessionId: string): Tab => ({ hostId: "h", sessionId });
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

test("only a sound stored layout is used", () => {
  const layout = open("a");
  expect(parseLayout(JSON.stringify(layout))).toEqual(layout);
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
