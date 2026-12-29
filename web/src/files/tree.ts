import type { FileEntry } from "../protocol.gen";
import { joinPath } from "../lib/path";

/** A directory as last listed. */
export interface Listing {
  entries: FileEntry[];
  truncated: boolean;
  error?: string;
}

/** Directories by absolute path. */
export interface TreeState {
  listings: Record<string, Listing>;
  expanded: Record<string, boolean>;
}

export interface TreeRow {
  /** Absolute; that of the directory for a row that says something about it. */
  path: string;
  /** The directory it is listed in. */
  parent: string;
  depth: number;
  entry?: FileEntry;
  expanded?: boolean;
  /** Set instead of an entry: the directory is empty, cut off, unreadable or not loaded yet. */
  note?: string;
}

/** The rows of a tree, as far as it is open. */
export function treeRows(tree: TreeState, root: string): TreeRow[] {
  const rows: TreeRow[] = [];
  const add = (dir: string, depth: number) => {
    const listing = tree.listings[dir];
    const note = (text: string) => rows.push({ path: dir, parent: dir, depth, note: text });
    if (!listing) {
      note("Loading…");
      return;
    }
    if (listing.error) {
      note(listing.error);
      return;
    }
    for (const entry of listing.entries) {
      const path = joinPath(dir, entry.name);
      const expanded = entry.kind === "directory" && tree.expanded[path] === true;
      rows.push({ path, parent: dir, depth, entry, expanded });
      if (expanded) add(path, depth + 1);
    }
    if (listing.truncated) note("More entries are not shown");
    else if (listing.entries.length === 0) note("Empty");
  };
  add(root, 0);
  return rows;
}
