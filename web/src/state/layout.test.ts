import { expect, test } from "vitest";
import {
  closeTab,
  fileTab,
  emptyLayout,
  isOnlyTab,
  type Layout,
  keepTab,
  leaveTerminal,
  moveTab,
  openBeside,
  openTab,
  parseLayout,
  sessionTab,
  splitTab,
  type Tab,
  tabKey,
  terminalTab,
} from "./layout";

const tab = (sessionId: string) => sessionTab("h", sessionId);
const nameOf = (item: Tab) =>
  item.kind === "session" ? item.sessionId : item.kind === "file" ? item.path : item.terminalId;
const show = (layout: Layout) =>
  layout.panes
    .map((pane, index) => {
      const tabs = pane.tabs.map((item, at) => (at === pane.active ? `[${nameOf(item)}]` : nameOf(item))).join(" ");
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
  const preview = (layout: Layout, id: string, mustKeep = false) => {
    const replaced = openTab(layout, tab(id), { preview: true, mustKeep: () => mustKeep });
    return replaced && nameOf(replaced);
  };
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

test("a file has one tab, whatever directory it was opened from", () => {
  const inner = fileTab("h", "/w/sub", "a.ts");
  expect(inner.path).toBe("a.ts");
  expect(fileTab("h", "/w", "/w/sub/../sub/a.ts").path).toBe("sub/a.ts");
  expect(fileTab("h", "/w/sub", "../b.ts").path).toBe("/w/b.ts");
  expect(tabKey(fileTab("h", "/w", "sub/a.ts"))).toBe(tabKey(inner));
  expect(tabKey(fileTab("h", "/w", "/w2/a.ts"))).not.toBe(tabKey(fileTab("h", "/w", "a.ts")));
});

test("a tab shown beside another leaves that one on screen", () => {
  const layout = open("a", "b");
  openBeside(layout, tab("c"), tab("b"));
  expect(show(layout)).toBe("*a b [c]");
  splitTab(layout, tab("c"));
  openTab(layout, tab("b"));
  openBeside(layout, tab("d"), tab("b"));
  expect(show(layout)).toBe("a [b] | *c [d]");
  openTab(layout, tab("b"));
  openBeside(layout, tab("a"), tab("b"));
  expect(show(layout)).toBe("[b] | *c d [a]");
  openTab(layout, tab("b"));
  openBeside(layout, tab("c"), tab("b"));
  expect(show(layout)).toBe("[b] | *[c] d a");
});

test("stored file tabs need a directory and a path", () => {
  const layout = open("a");
  openTab(layout, fileTab("h", "/w", "a.ts", "diff"));
  expect(parseLayout(JSON.stringify(layout))).toEqual(layout);
  expect(parseLayout(JSON.stringify(layout).replace(`"path":"a.ts"`, `"path":""`))).toBeUndefined();
  expect(parseLayout(JSON.stringify(layout).replace(`"kind":"file"`, `"kind":"other"`))).toBeUndefined();
});

test("a terminal and a session with the same id are different tabs", () => {
  const layout = open("a");
  openTab(layout, terminalTab("h", "a", "/dir"));
  expect(show(layout)).toBe("*a [a]");
  closeTab(layout, terminalTab("h", "a"));
  expect(layout.panes[0]!.tabs).toEqual([tab("a")]);
});

test("only a sound stored layout is used", () => {
  const layout = open("a");
  expect(parseLayout(JSON.stringify(layout))).toEqual(layout);
  openTab(layout, terminalTab("h", "t", "/dir"));
  expect(parseLayout(JSON.stringify(layout))).toEqual(layout);
  for (const [from, to] of [
    ["terminalId", "sessionId"],
    ['"kind":"terminal"', '"kind":"other"'],
  ] as const)
    expect(parseLayout(JSON.stringify(layout).replace(from, to))).toBeUndefined();
  closeTab(layout, terminalTab("h", "t"));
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

test("a terminal UI that ended gives its place to the tab of its session", () => {
  const session = sessionTab("h", "s");
  const terminal = terminalTab("h", "t", "/w", "s");
  const shown = (layout: Layout) => layout.panes.map(pane => pane.tabs[pane.active] && tabKey(pane.tabs[pane.active]!));

  const layout = emptyLayout();
  for (const tab of [session, sessionTab("h", "other"), terminal]) openTab(layout, tab);
  leaveTerminal(layout, terminal, true);
  expect(shown(layout)).toEqual([tabKey(session)]);
  expect(layout.panes[0]!.tabs).toHaveLength(2);

  // In the background nothing on screen changes.
  openTab(layout, terminal, { background: true });
  openTab(layout, sessionTab("h", "other"));
  leaveTerminal(layout, terminal, true);
  expect(shown(layout)).toEqual([tabKey(sessionTab("h", "other"))]);

  // Without a tab the session gets one when the program ended by itself, and none when the user closed the terminal.
  for (const open of [true, false]) {
    const without = emptyLayout();
    for (const tab of [sessionTab("h", "other"), terminal]) openTab(without, tab);
    leaveTerminal(without, terminal, open);
    expect(shown(without)).toEqual([tabKey(open ? session : sessionTab("h", "other"))]);
  }

  // The user stays in the other pane.
  const split = emptyLayout();
  for (const tab of [session, terminal, sessionTab("h", "other")]) openTab(split, tab);
  splitTab(split, sessionTab("h", "other"));
  openTab(split, terminal);
  split.focused = 1;
  leaveTerminal(split, terminal, true);
  expect(split.focused).toBe(1);
  expect(shown(split)).toEqual([tabKey(session), tabKey(sessionTab("h", "other"))]);
});

test("a terminal UI that ends changes no pane but its own, unless the user was in it", () => {
  const session = sessionTab("h", "s");
  const terminal = terminalTab("h", "t", "/w", "s");
  for (const [focused, expected] of [
    [0, "*[s] other"],
    [1, "x | *s [other]"],
  ] as const) {
    const layout = emptyLayout();
    for (const tab of [terminal, session]) openTab(layout, tab);
    splitTab(layout, session);
    openTab(layout, sessionTab("h", "other"));
    if (focused === 1) openTab(layout, sessionTab("h", "x"), { after: terminal, background: true });
    layout.focused = focused;
    leaveTerminal(layout, terminal, true);
    expect(show(layout).replace("[x]", "x")).toBe(expected);
  }
});
