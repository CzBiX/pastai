# Files and git

A paired device is equivalent to a shell, so paths are not sandboxed, but nothing can be called before authentication.

## Files

- `files.list` lists one level at a time, directories first, marks symbolic links and entries ignored by git, and does not show `.git`. Only visible directories are loaded.
- `files.search` finds files by fuzzy matching of the path, for "Go to file" in the panel and Ctrl/Cmd+P. Inside a repository it uses `git ls-files` (including untracked, excluding ignored files), with the list cached for 5 seconds; outside of one it walks level by level, up to 20,000 entries or 2 seconds, skips `node_modules` and does not follow links.
- `files.mention` serves the `@` of the composer, with the rules of the TUI: an empty query lists changed files and the directory itself; one that ends with `/` or points outside of the directory (`../`, `~/`, `/`) lists that directory; anything else is a fuzzy search below the directory at the start of the path, whose results include directories, with changed ones first when scores are equal. Without a match it lists the entries of that directory level by prefix, so ignored files can be referenced too.
- `files.read` returns the text and a revision (hash of the content). When the client already has the current revision, the text is not sent again. Images go through `files.image` as binary frames.
- Up to 512 KB can be edited, larger files can only be viewed, and beyond 2 MB they are not shown; files that are not valid UTF-8 or not writable can only be viewed too.
- `files.write` carries the revision it is based on, and returns `file_changed` when the file was changed or deleted; the user then chooses Reload or Overwrite. Writing goes to a temporary file first, and the revision is checked once more before the rename; it writes to the target of a symbolic link, and keeps permissions, ACLs, extended attributes, CRLF and whether there is a newline at the end. When renaming would change the owner or break hard links, the directory is not writable, an ACL forbids replacing, or attributes cannot be copied (such as on macOS volumes without cloning), the original file is written directly, which is no longer atomic but still keeps the original content when the disk is full. Files with mixed line endings are saved as they are.

## File tabs

- Opened from the file tree, the search, the list of changes or a tool card, a file is a preview at first and is kept once editing starts. A file has only one tab. Each tab can switch between File, Diff and, for some formats, Preview; opened from the list of changes, it shows Diff first.
- Preview shows the text being edited, also when it is not saved:
  - Markdown is rendered as in the conversation.
  - CSV and TSV are a table whose first record is the header. The delimiter of a `.csv` file (comma, semicolon, tab or `|`) is detected from its first line. "Wrap long lines" also applies to the cells. At most 200 columns are shown.
  - SVG is drawn as an image, so its scripts do not run.
  - HTML is a static page in a sandboxed frame: scripts do not run, only images embedded as `data:` are loaded, and links open in a new tab.
- Unsaved text is stored locally in the browser, survives reloading or closing the page, and is marked on the tab; when it does not fit there, the user is asked before the page closes. When several windows have the same file open, each stores its own copy without affecting the others; what a closed window leaves behind is taken over by the next one that opens the file. Closing the tab asks whether to save or discard.
- When the file changes on disk and there are no unsaved edits, it is updated directly without moving the visible lines; otherwise a conflict is reported.
- On phones a file opens read-only, and typing is possible only after tapping Edit; otherwise selecting text would bring up the keyboard.

## Changes

- `git.status` shows the changes of the whole repository, even if the directory is only a part of it. The base of the comparison can be chosen: uncommitted changes (against HEAD, the default), or all changes since leaving the default branch (against the merge base). The default branch is `origin/HEAD`, otherwise `init.defaultBranch`, `main` and `master` are tried in this order; when none is found or there is no common ancestor, the second option is not offered.
- Untracked files count too; the daemon counts their lines itself. At most 2000 files are listed.
- Uncommitted changes are split into the groups "Staged changes" and "Changes"; partially staged files are in both, and when nothing is staged there is only the latter. The comparison with the default branch has no groups, nor the operations below.
- `git.refs` lists the branches and tags that can be referenced (at most 500 each, newest first), the last 80 commits, and the number of changed and of staged files.
- `git.diff` gets the patch of one file at a time, up to 2 MB. The repository is determined by the location of the file, so diffs also work in submodules and other repositories inside the directory. A partially staged file opened from the list of changes shows only the changes of the group that was clicked; in all other cases all changes against the base are shown.
- In a diff, the parts of a changed line that differ from its paired line are highlighted more strongly, as on GitHub; lines that are too unlike each other are only colored as a whole.
- git runs in the environment of the login shell with a timeout of 20 seconds (2 minutes for operations that change the repository), without external diff, textconv or pager, and without taking locks when only reading; user configuration that affects the format is overridden.
- `git.stage`, `git.unstage` and `git.discard` work on files, or on a whole group, but not on hunks. The status is read again before they run, and paths that no longer have such a change are skipped.
  - Staging a conflicted file individually marks it as resolved; staging all skips conflicted files and untracked other repositories.
  - Discarding restores a file to its content in the index, so the staged part is kept; untracked files are deleted outright, not moved to the trash, so it always asks first. Conflicted files, submodules and other repositories cannot be discarded.
  - While `omp commit` runs, these operations are unavailable on the page, because it changes the index itself.
- The Commit button at the bottom of the Changes view runs `omp commit` in a built-in terminal, because it asks before splitting into several commits. It runs in the root of the repository, and omp decides what to commit: when there are staged changes, only those (the button says "Commit staged"), otherwise all changes, including those the agent is not finished with. Without uncommitted changes the button is unavailable (in the comparison with the default branch this cannot be determined, so it is always available).
- Only one runs per repository at a time; meanwhile the button becomes "Committing…" and clicking it shows its terminal, and closing the terminal asks first. The terminal stays afterwards so that the result can be read; the next commit closes the previous one.

## Refreshing

Directories, status, diffs and open files are read again when: a tool or a turn ends in a session in the same directory or one above or below it, the page returns to the foreground, after saving, on clicking the refresh button, and every 10 seconds while the page is visible. Except for saving and refreshing by hand, there are at least 3 seconds between two reads; nothing is read while the page is hidden.

## Sending code

- Selecting lines in a file or diff brings up the "Send to agent" button; the shortcut is Ctrl/Cmd+Shift+L. One can select text or click line numbers: on PC by dragging or holding Shift, on phones by tapping the first and then the last line.
- What is added to the end of the draft is the path relative to the session's directory with the line numbers, such as `src/a.ts:10-20`, and a code block, whose fence is longer than any fence in the code. When both deleted and other lines are selected in a diff, the code has `+` and `-` signs and the line numbers are those of the new file; when only deleted lines are selected, the old line numbers are used, with a note. It is not sent automatically. Beyond 50,000 characters only the path and line numbers are added.
- By default it goes to the most recently focused session that has the same directory or contains the file; the menu offers other sessions or a new one. When there is no suitable session, a new one is created. It then switches to that session and focuses the composer; with split panes on PC, the session is shown in another pane so that the file stays visible.

## Rules for the code

- Run git only through `Git.run`: it keeps the user's configuration from changing the output, takes no locks (unless `writes` is set) and has a timeout. A new option of git that changes a format has to be pinned there or in `diffOptions`.
- Discarding (`internal/git/index.go`) acts on what `git status` says at that moment, never on the kind of change the client saw.
- Committing is `omp commit` in a terminal (`internal/hub/commit.go`); pastai itself never commits.
- Unsaved text is in `localStorage`, one entry per window (`web/src/state/unsaved.ts`).
