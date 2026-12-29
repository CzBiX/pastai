import type { GitChangeKind } from "../protocol.gen";

/** How each kind of change is marked. */
export const CHANGE_LOOKS: Record<GitChangeKind, { letter: string; label: string; color: string }> = {
  added: { letter: "A", label: "Added", color: "text-accent-text" },
  modified: { letter: "M", label: "Modified", color: "text-warning" },
  deleted: { letter: "D", label: "Deleted", color: "text-danger" },
  renamed: { letter: "R", label: "Renamed", color: "text-info" },
  untracked: { letter: "U", label: "Untracked", color: "text-accent-text" },
  conflicted: { letter: "!", label: "Conflicted", color: "text-danger" },
};
