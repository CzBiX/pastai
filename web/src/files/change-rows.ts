import type { GitChange, GitChangeList, GitPart, GitStatus } from "../protocol.gen";

export type ChangeRow =
  | { kind: "heading"; key: string; part: GitPart; list: GitChangeList }
  | {
      kind: "change";
      key: string;
      change: GitChange;
      /** Not set when the changes are not uncommitted ones only. */
      part?: GitPart;
      /** Other changes of the file are in the other part. */
      partial: boolean;
    }
  | { kind: "note"; key: string; hidden: number };

/** The changes as they are listed: what is staged first. Only uncommitted changes have headings. */
export function changeRows(status: GitStatus): ChangeRow[] {
  const rows: ChangeRow[] = [];
  const add = (list: GitChangeList, part?: GitPart, other?: ReadonlySet<string>) => {
    const prefix = part ?? "";
    if (part && list.total > 0) rows.push({ kind: "heading", key: prefix, part, list });
    for (const change of list.changes)
      rows.push({
        kind: "change",
        key: `${prefix}:${change.path}`,
        change,
        part,
        partial: other?.has(change.path) ?? false,
      });
    if (list.total > list.changes.length)
      rows.push({ kind: "note", key: `${prefix}/more`, hidden: list.total - list.changes.length });
  };
  if (status.base === "branch") add(status);
  else if (!status.staged || !status.unstaged) add(status, "unstaged");
  else {
    const names = (list: GitChangeList) => new Set(list.changes.map(change => change.path));
    add(status.staged, "staged", names(status.unstaged));
    add(status.unstaged, "unstaged", names(status.staged));
  }
  return rows;
}

/** The paths git knows a change by. */
export const pathsOf = (change: GitChange): string[] =>
  change.oldPath ? [change.oldPath, change.path] : [change.path];

/** Not another repository that git does not track. */
export const canStage = (change: GitChange): boolean => !(change.repository && change.kind === "untracked");

/** Of an unstaged change. */
export const canDiscard = (change: GitChange): boolean => !change.repository && change.kind !== "conflicted";

/** Discarding an unstaged change deletes the file: git has no other content for it. */
export const isNew = (change: GitChange): boolean => change.kind === "untracked" || change.kind === "added";
