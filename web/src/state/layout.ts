import { insidePath, joinPath, relativePath } from "../lib/path";
import type { GitPart, OpenTab, TabPlace, TabsUpdateParams } from "../protocol.gen";

/** What all tabs have. */
interface AnyTab {
  hostId: string;
  /**
   * Only looked at, and only on this device: the next tab opened in its pane takes its place.
   * At most one per pane, besides those `mergeTabs` made previews.
   */
  preview?: boolean;
}

export interface SessionTab extends AnyTab {
  kind: "session";
  sessionId: string;
}

/** How a file is shown, unless as its text. */
export type FileView = "diff" | "preview";

export interface FileTab extends AnyTab {
  kind: "file";
  /** The workspace it was opened from. */
  cwd: string;
  /** Relative to the workspace, or absolute when it is not in there. */
  path: string;
  view?: FileView;
  /** The changes its diff is limited to. */
  part?: GitPart;
}

export interface TerminalTab extends AnyTab {
  kind: "terminal";
  terminalId: string;
  /** Where it was opened, known also when the daemon lost the terminal. */
  cwd?: string;
  /** The session whose terminal UI it runs, and which goes on in its own tab afterwards. */
  sessionId?: string;
}

/** What a tab shows. */
export type Tab = SessionTab | FileTab | TerminalTab;

export interface Pane {
  id: string;
  tabs: Tab[];
  /** Index of the shown tab. */
  active: number;
  /** Share of the width, relative to the other panes. */
  size: number;
}

export interface Layout {
  /** At least one; only the last one left may have no tabs. */
  panes: Pane[];
  /** Index of the pane that takes new tabs; a phone shows only this one. */
  focused: number;
  /**
   * By host, the keys of the tabs it had open for all devices when this one last heard of them.
   * What differs from the tabs here was opened or closed here since, or there.
   */
  shared?: Record<string, string[]>;
}

export const emptyLayout = (): Layout => ({ panes: [{ id: "1", tabs: [], active: 0, size: 1 }], focused: 0 });

export const sessionTab = (hostId: string, sessionId: string): SessionTab => ({ kind: "session", hostId, sessionId });

export function fileTab(hostId: string, cwd: string, path: string, view?: FileView): FileTab {
  const absolute = joinPath(cwd, path);
  const own = insidePath(cwd, absolute) ? relativePath(cwd, absolute) : absolute;
  return view ? { kind: "file", hostId, cwd, path: own, view } : { kind: "file", hostId, cwd, path: own };
}

export function terminalTab(hostId: string, terminalId: string, cwd?: string, sessionId?: string): TerminalTab {
  const tab: TerminalTab = { kind: "terminal", hostId, terminalId };
  if (cwd) tab.cwd = cwd;
  if (sessionId) tab.sessionId = sessionId;
  return tab;
}

/** Absolute path of the file of a tab. */
export const filePath = (tab: Pick<FileTab, "cwd" | "path">): string => joinPath(tab.cwd, tab.path);

/** Tells tabs apart. A file has one tab, whatever directory it was opened from. */
export function tabKey(tab: Tab): string {
  switch (tab.kind) {
    case "session":
      return `${tab.hostId}:${tab.sessionId}`;
    case "file":
      return `${tab.hostId}:file:${filePath(tab)}`;
    case "terminal":
      return `${tab.hostId}:terminal:${tab.terminalId}`;
  }
}

const isTab = (tab: Tab, other: Tab) => tabKey(tab) === tabKey(other);

/** A tab apart from the layout it is in: what is read from there changes with it. */
export function copyTab(tab: Tab): Tab {
  const copy = { ...tab };
  delete copy.preview;
  return copy;
}

export function findTab(layout: Layout, tab: Tab): { pane: number; index: number } | undefined {
  for (const [pane, { tabs }] of layout.panes.entries()) {
    const index = tabs.findIndex(other => isTab(other, tab));
    if (index >= 0) return { pane, index };
  }
  return undefined;
}

/** Whether a tab is the only one of the page, all panes counted. */
export const isOnlyTab = (layout: Layout, tab: Tab): boolean =>
  layout.panes.length === 1 && layout.panes[0]!.tabs.length === 1 && isTab(layout.panes[0]!.tabs[0]!, tab);

function newPaneId(layout: Layout): string {
  return String(Math.max(...layout.panes.map(pane => Number(pane.id))) + 1);
}

interface OpenOptions {
  after?: Tab;
  background?: boolean;
  /** Opens a preview in place of the one in the pane; a tab already open stays as it is. */
  preview?: boolean;
  /** Whether a preview must stay, because closing it would lose something. */
  mustKeep?: (tab: Tab) => boolean;
}

/**
 * Shows a tab, opening it when needed: next to `after`, else at the end of the focused pane.
 * Returns the preview it replaced.
 */
export function openTab(layout: Layout, tab: Tab, options: OpenOptions = {}): Tab | undefined {
  const existing = findTab(layout, tab);
  const beside = options.after && findTab(layout, options.after);
  let { pane, index } = existing ?? { pane: beside?.pane ?? layout.focused, index: -1 };
  const target = layout.panes[pane]!;
  let replaced: Tab | undefined;
  if (existing) {
    if (!options.preview) keepTab(layout, tab);
  } else {
    const old = options.preview ? target.tabs.findIndex(other => other.preview) : -1;
    if (old >= 0) {
      const preview = copyTab(target.tabs[old]!);
      if (options.mustKeep?.(preview)) keepTab(layout, preview);
      else replaced = preview;
    }
    index = beside ? beside.index + 1 : replaced ? old + 1 : target.tabs.length;
    target.tabs.splice(index, 0, options.preview ? { ...copyTab(tab), preview: true } : copyTab(tab));
    if (index <= target.active && target.tabs.length > 1) target.active++;
  }
  if (!options.background) {
    target.active = index;
    layout.focused = pane;
  }
  if (replaced) closeTab(layout, replaced);
  return replaced;
}

/** Makes a preview an ordinary tab. */
export function keepTab(layout: Layout, tab: Tab): void {
  const found = findTab(layout, tab);
  if (found) delete layout.panes[found.pane]!.tabs[found.index]!.preview;
}

function removePane(layout: Layout, pane: number): void {
  if (layout.panes.length === 1) return;
  layout.panes.splice(pane, 1);
  if (layout.focused > pane || layout.focused >= layout.panes.length) layout.focused--;
}

export function closeTab(layout: Layout, tab: Tab): void {
  const found = findTab(layout, tab);
  if (!found) return;
  const pane = layout.panes[found.pane]!;
  pane.tabs.splice(found.index, 1);
  if (pane.active > found.index || pane.active >= pane.tabs.length) pane.active = Math.max(0, pane.active - 1);
  if (pane.tabs.length === 0) removePane(layout, found.pane);
}

/**
 * Closes the tab of a terminal UI that ended. When it was on screen, its session is: with `open`
 * also one that has no tab. A pane the user turned to keeps showing what it does.
 */
export function leaveTerminal(layout: Layout, tab: TerminalTab, open: boolean): void {
  const found = findTab(layout, tab);
  if (!found) return;
  if (tab.sessionId && layout.panes[found.pane]!.active === found.index) {
    const session = sessionTab(tab.hostId, tab.sessionId);
    const { focused } = layout;
    const existing = findTab(layout, session);
    const elsewhere = existing !== undefined && existing.pane !== found.pane;
    if (elsewhere ? found.pane === focused : existing || open) openTab(layout, session, { after: tab });
    // Another pane keeps the focus.
    if (found.pane !== focused) layout.focused = focused;
  }
  closeTab(layout, tab);
}

/** Moves a tab to a position of another (or the same) pane. Arranging a preview keeps it. */
export function moveTab(layout: Layout, tab: Tab, toPane: string, index: number): void {
  const found = findTab(layout, tab);
  const to = layout.panes.findIndex(pane => pane.id === toPane);
  if (!found || to < 0) return;
  keepTab(layout, tab);
  const from = layout.panes[found.pane]!;
  const target = layout.panes[to]!;
  const [moved] = from.tabs.splice(found.index, 1);
  if (from !== target && (from.active > found.index || from.active >= from.tabs.length))
    from.active = Math.max(0, from.active - 1);
  const at = Math.min(index > found.index && found.pane === to ? index - 1 : index, target.tabs.length);
  target.tabs.splice(at, 0, moved!);
  target.active = at;
  layout.focused = to;
  if (from.tabs.length === 0) removePane(layout, found.pane);
}

/** Shows a tab as `openTab` does, but in another pane than `companion`, which stays on screen when there is one. */
export function openBeside(layout: Layout, tab: Tab, companion: Tab, options: OpenOptions = {}): Tab | undefined {
  const shown = findTab(layout, companion);
  if (!shown || layout.panes.length < 2) return openTab(layout, tab, options);
  const other = layout.panes[shown.pane + 1] ?? layout.panes[shown.pane - 1]!;
  const existing = findTab(layout, tab);
  if (existing?.pane === shown.pane) {
    moveTab(layout, tab, other.id, other.tabs.length);
    return undefined;
  }
  if (!existing) layout.focused = layout.panes.indexOf(other);
  return openTab(layout, tab, options);
}

/** Moves a tab into a new pane to the right of its pane. */
export function splitTab(layout: Layout, tab: Tab): void {
  const found = findTab(layout, tab);
  if (!found || layout.panes[found.pane]!.tabs.length < 2) return;
  const from = layout.panes[found.pane]!;
  from.size /= 2;
  const id = newPaneId(layout);
  layout.panes.splice(found.pane + 1, 0, { id, tabs: [], active: 0, size: from.size });
  moveTab(layout, tab, id, 0);
}

/** Whether a stored tab has what its kind needs. */
function isSound(tab: Tab): boolean {
  if (!tab.hostId) return false;
  switch (tab.kind) {
    case "session":
      return !!tab.sessionId;
    case "file":
      return !!tab.cwd && !!tab.path;
    case "terminal":
      return !!tab.terminalId;
    default:
      return false;
  }
}

/** The tabs all devices show, unlike previews. */
const isShared = (tab: Tab, hostId: string): boolean => tab.hostId === hostId && !tab.preview;

function toOpenTab(tab: Tab): OpenTab {
  const { hostId: _, ...shown } = copyTab(tab);
  return { key: tabKey(tab), ...shown };
}

function fromOpenTab(hostId: string, tab: OpenTab): Tab {
  const { key: _, ...shown } = tab;
  return { ...shown, hostId } as Tab;
}

/** What a host has to be told of the tabs opened, moved and closed here; undefined for nothing. */
export function tabsUpdate(layout: Layout, hostId: string, moved: ReadonlySet<string>): TabsUpdateParams | undefined {
  const known = new Set(layout.shared?.[hostId]);
  const open: TabPlace[] = [];
  const here = new Set<string>();
  for (const pane of layout.panes) {
    const tabs = pane.tabs.filter(tab => isShared(tab, hostId));
    const keys = tabs.map(tabKey);
    for (const [index, tab] of tabs.entries()) {
      const key = keys[index]!;
      here.add(key);
      if (!known.has(key) || moved.has(key))
        open.push({ tab: toOpenTab(tab), after: keys[index - 1], before: keys[index + 1] });
    }
  }
  const close = [...known].filter(key => !here.has(key));
  return open.length || close.length ? { open, close } : undefined;
}

/**
 * Opens and closes what other devices did, and takes over their order. What was opened or closed only
 * here stays so. A tab closed elsewhere that would lose input here becomes a preview.
 * Returns the tabs it closed.
 */
export function mergeTabs(
  layout: Layout,
  hostId: string,
  list: readonly OpenTab[],
  losesInput: (tab: Tab) => boolean,
): Tab[] {
  // A newer page may have opened kinds this one does not know: they are left alone.
  const tabs = list.map(tab => fromOpenTab(hostId, tab)).filter(isSound);
  const order = new Map(tabs.map((tab, index) => [tabKey(tab), index]));
  const known = new Set(layout.shared?.[hostId]);

  const gone = layout.panes.flatMap(pane =>
    pane.tabs
      .filter(tab => isShared(tab, hostId) && known.has(tabKey(tab)) && !order.has(tabKey(tab)))
      .map(tab => ({ ...tab })),
  );
  const closed = gone.filter(tab => !losesInput(tab));
  for (const tab of gone) {
    const { pane, index } = findTab(layout, tab)!;
    if (!closed.includes(tab)) layout.panes[pane]!.tabs[index]!.preview = true;
    else if (tab.kind === "terminal") leaveTerminal(layout, tab, false);
    else closeTab(layout, tab);
  }

  for (const [index, tab] of tabs.entries()) {
    if (known.has(tabKey(tab))) continue;
    const after = tabs.slice(0, index).findLast(other => findTab(layout, other));
    openTab(layout, tab, { after, background: true });
  }

  for (const pane of layout.panes) arrange(pane, tab => (isShared(tab, hostId) ? order.get(tabKey(tab)) : undefined));
  layout.shared = { ...layout.shared, [hostId]: [...order.keys()] };
  return closed;
}

/** Sorts the tabs that have a rank, in the places they have together. */
function arrange(pane: Pane, rankOf: (tab: Tab) => number | undefined): void {
  const ranked = pane.tabs.flatMap((tab, index) => {
    const rank = rankOf(tab);
    return rank === undefined ? [] : [{ tab: { ...tab }, index, rank }];
  });
  const sorted = ranked.toSorted((a, b) => a.rank - b.rank);
  if (sorted.every((item, at) => item === ranked[at])) return;
  const { active } = pane;
  for (const [at, { index }] of ranked.entries()) {
    pane.tabs[index] = sorted[at]!.tab;
    if (sorted[at]!.index === active) pane.active = index;
  }
}

/** Reads a stored layout; undefined when it is not one. */
export function parseLayout(json: string | null): Layout | undefined {
  if (!json) return undefined;
  try {
    const layout = JSON.parse(json) as Layout;
    // Layouts stored when there were only sessions do not name the kind.
    for (const { tabs } of layout.panes) for (const tab of tabs) tab.kind ??= "session";
    const valid =
      layout.panes.length > 0 &&
      layout.panes[layout.focused] !== undefined &&
      layout.panes.every(pane => Number(pane.id) > 0 && pane.size > 0 && pane.tabs.every(isSound));
    return valid ? layout : undefined;
  } catch {
    return undefined;
  }
}
