import { createStore, snapshot } from "solid-js";
import type { GitBase } from "../protocol.gen";
import { isMobile } from "../state/ui";

const KEY = "pastai.files";
export const MIN_WIDTH = 220;
export const MAX_WIDTH = 640;

export interface Root {
  hostId: string;
  cwd: string;
}

interface PanelState {
  open: boolean;
  width: number;
  view: "files" | "changes";
  /** What changes are compared with. */
  base: GitBase;
  /** Long lines of files and diffs are wrapped. */
  wrap: boolean;
  /** The directory shown: that of the last tab which had one. */
  root: Root | null;
}

function load(): PanelState {
  const state: PanelState = { open: false, width: 300, view: "files", base: "head", wrap: isMobile(), root: null };
  try {
    const stored = JSON.parse(localStorage.getItem(KEY) ?? "{}") as Partial<PanelState>;
    if (typeof stored.width === "number") state.width = Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, stored.width));
    state.open = stored.open === true;
    if (stored.view === "changes") state.view = "changes";
    if (stored.base === "branch") state.base = "branch";
    if (typeof stored.wrap === "boolean") state.wrap = stored.wrap;
    if (stored.root?.hostId && stored.root.cwd) state.root = stored.root;
  } catch {
    // Not ours: use the defaults.
  }
  return state;
}

const [panel, setPanel] = createStore<PanelState>(load());
export { panel };

export function changePanel(change: (state: PanelState) => void): void {
  setPanel(draft => {
    change(draft);
    localStorage.setItem(KEY, JSON.stringify(snapshot(draft)));
  });
}
