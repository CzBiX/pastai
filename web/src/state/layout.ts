/** What all tabs have. */
interface AnyTab {
  hostId: string;
  /** Only looked at: the next tab opened in its pane takes its place. At most one per pane. */
  preview?: boolean;
}

export interface SessionTab extends AnyTab {
  kind: "session";
  sessionId: string;
}

/** What a tab shows. */
export type Tab = SessionTab;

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
}

export const emptyLayout = (): Layout => ({ panes: [{ id: "1", tabs: [], active: 0, size: 1 }], focused: 0 });

export const sessionTab = (hostId: string, sessionId: string): SessionTab => ({ kind: "session", hostId, sessionId });

/** Tells tabs apart. */
export const tabKey = (tab: Tab): string => `${tab.hostId}:${tab.sessionId}`;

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
      layout.panes.every(
        pane => Number(pane.id) > 0 && pane.size > 0 && pane.tabs.every(tab => tab.hostId && tab.sessionId),
      );
    return valid ? layout : undefined;
  } catch {
    return undefined;
  }
}
