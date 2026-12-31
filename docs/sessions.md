# Sessions

## Session identity and tabs

omp's session ID is used directly as the fixed identifier of a session (`hostId + sessionId` with multiple hosts); pastai has no session ID of its own. One session is one tab.

- **Just viewing leaves no tab behind.** This matches the preview tabs of VS Code: an opened session (including a newly created empty one) is a preview at first, with its title in italics, and is replaced when the next session is opened in the same pane. It is kept once a message is sent or an `ask` form or approval is answered; double-clicking the session in the sidebar or its tab, choosing "Keep open", moving it or splitting also keeps it. A session opened from "Needs input", "Ready to review" or "Working" in the sidebar is kept right away, and so is a forked one. When replacing it would lose unsent content (images, or the text of a session that is not in the list), it is kept instead. Going back returns to the replaced session.
- **A changed ID is a new session.** When a fork or similar produces a new ID, a new tab opens and is switched to; the original tab stays and still points to the original session.
- **The process follows the new session.** `fork` and `branch` of the RPC move the current process to the new session, so the daemon attaches the process to the new ID. The original session becomes not running, and gets a process again when the next message is sent.
- **Any turn can be forked from.** Below each reply is a fork button, which uses the `entryId` of `fork` to copy only the history up to the end of that turn; the session menu and `/fork` still copy the whole session.
- **Fork is available only while the session is idle.** While the agent is producing output, or bash, compaction or the like is in progress, omp returns `session_busy`. The UI disables fork then; if the error arrives anyway, it says to try again later and does not retry automatically.
- **Creating a session**: the daemon generates a UUID first and starts a new process with `--session-id`, rather than switching inside an existing process. The tab has a fixed ID from the start. A new session is a draft at first: `session.create` only registers the ID and directory in memory, and the tab opens immediately. It enters the session list only after the first message was sent, even if omp was started earlier. While a draft is shown on the page, the daemon starts omp in the background and shows the model, thinking level and context usage once it is ready, as in the TUI; the page does not wait for it. While the draft is shown it is not reclaimed for being idle, or this information would be lost; closing the tab stops the process at once, and after a disconnect (reload, lock screen, closing the browser) it stops after 10 idle minutes, counted from the disconnect. omp writes the session file only after the first message. When starting fails, the message returns to the composer and the draft is kept. A session that is stopped without ever having sent a message goes back to being a draft; drafts are lost when the daemon restarts.
- **Operations that keep the ID stay in the original tab**: `/clear`, compaction, renaming, and `navigate_tree` switching branches within the same file.
- **Involuntary change of ID**: when the session turns out to be taken by another omp while writing, omp moves the current conversation to a new file and a new ID, and emits a `notice` with `source: "session-persistence"`. This opens a new tab too, with an explanation; the original tab is marked as in use elsewhere.
- The responses of `fork` and `branch` do not contain the new ID. After commands that switch the session, after the `notice` above and at the end of every turn, the daemon checks `sessionId` with `get_state`. Until it is confirmed which session the process belongs to, its events are held back, so that they are not written to the wrong tab.

## Tab synchronization

The open tabs (sessions, files, terminals) are the same on all devices paired with a host: opening, closing or dragging a tab on one device changes the others at once. The daemon stores the list of its own host in SQLite; with multiple hosts, the tabs of each host are synchronized separately.

- **Not synchronized**: preview tabs (only once they are kept), which tab is shown, panes and their widths, and the view a file tab is switched to later. Tabs opened by another device appear in the background and do not take the focus.
- **Order**: the tabs within each pane follow the shared order; tabs of other hosts and previews stay where they are.
- **Opening and closing while disconnected is not lost**: the device remembers the list it last knew and, after reconnecting, compares it with the daemon's list and the local tabs, so that what was opened and closed on either side takes effect. Reordering by dragging while disconnected is not kept. When a device synchronizes for the first time, the tabs it already has are merged into the shared list.
- **No input is lost**: when a tab is closed elsewhere while this device has unsaved text, unsent images or the like in it, it becomes a preview on this device; when the user goes on editing, sends, or opens the next preview in the same pane, it is kept again, and thus opens again on all devices.
- **Removing a host** closes only the tabs on this device; other devices are unchanged.
- Closing the tab of a terminal ends the terminal, so it disappears on all devices; the devices that follow do not ask again.

## Addresses

- The address follows the focused tab: a session is `/h/<hostId>/session/<sessionId>`, a file is `/h/<hostId>/file?cwd=…&path=…`, a terminal is `/h/<hostId>/terminal/<terminalId>`, and without a tab it is `/`. Opening such an address shows its content; if the device is not paired yet, it pairs first and then shows it.
- The layout is not part of the address; it is stored locally in the browser. Which tabs are open in it is synchronized between devices, see above. Opening `/` restores the last layout.
- Switching to another tab adds a history entry. Going back returns to the previous one, and reopens it if it was closed; except for terminals that have ended, which are skipped. Merely moving the focus between panes, or moving to a neighboring tab after closing one, only replaces the current entry; when a neighboring entry already is the target, it moves to that entry, to avoid two equal ones in a row.
- On Android, while an overlay (drawer, bottom sheet, dialog, menu and so on) is open, the system's Back closes only the topmost one and does not switch sessions. This is implemented with `CloseWatcher` and adds no history entries; browsers without it do not have this behavior.

## Session list

The Go daemon reads omp's session files directly, without starting an omp process. omp's `/resume` scans these files too, but it has only a terminal interface, and the RPC has no corresponding command.

- It scans `<project>/*.jsonl` in omp's session directory, by default `~/.omp/agent/sessions`; `PI_CODING_AGENT_DIR`, profiles and the XDG directories of Linux have to be supported too.
- Of each file it usually reads only the first 4 KiB and the last 32 KiB, for the title, the directory, the first message, the modification time, and the time and state of the last message. When there is no message at the end, it reads further back.
- Unread state, the displayed time and the order all go by the time of the last message, not by the file's modification time (unless there is no message yet): omp also writes to the file when it opens or closes a session or refreshes caches.
- While the agent works, the row shows how long the current turn has taken instead of that time, counted as in the conversation. For sessions of another omp process or the terminal UI, the start of the turn is read from the file.
- A session is marked as read when it is opened, once it has been on screen for half a second, so that the rows of the sidebar do not move during a double click. New messages that arrive while it is on screen are marked as read right away. Nothing is marked while the page is in the background; that happens when the user comes back to it. The menu only offers marking as unread. A session marked as unread while on screen, on this or another device, stays unread until new messages arrive or it is opened again. When switching between a session and the tab of its terminal UI, the session remains on screen.
- Several files of the same conversation are folded by the rules of omp's `/resume`: by `continuationOf` in the file header and the automatically produced `forkTrigger` values (`rewind`, `edit`, `retry`). Sessions the user forked deliberately are shown separately. Folding affects only the list, not tabs that are already open.
- The pinned state is read from omp's `session-pins.json`.
- Results are cached only in memory; the file's modification time and size decide whether it is read again.
- Read-only: session files are not modified. Operations such as renaming are left to omp.
- JSONL is an internal format of omp; the current session header has `version: 3`. An unknown version must be reported clearly, and omp upgrades are regression-tested with sample files.

Measured with the Go implementation: listing the 542 sessions of the local machine takes 51 ms the first time; after that only changed files are read again, about 3 ms.

Rejected:

- `omp read session://`: lists only the current project, at most 30 entries, as a Markdown table.
- Calling omp's `SessionManager` with Bun: machines with only the omp binary installed do not have the required npm packages.
- `omp acp`: needs one more process just for the list.

## Message history

omp's entries are the common format. Reading from disk and reading through RPC share the same Go conversion code, which produces the messages the UI uses.

- **Without a process**: the daemon reads the JSONL directly and does not start omp.
- **With a process**: `get_entries(since)` fetches incrementally, and the returned `leafId` is the current position. On `unknown_since` everything is fetched again. A new session may not have a file before the first reply; it is read through RPC then too.
- **`get_messages` is not used**: it returns only the compacted context. Measured: of the 317 messages of a compacted session it returned only 269, one of which was the compaction summary. `get_messages_page` also returns `session_busy` while the agent runs.
- The Go side walks back from the current position along `parentId` to get the current branch. Without a process, the last entry of the file is the current position.
- At the message where branches diverge, `1/3 < >` is shown at its bottom; it switches to the latest entry of the chosen branch. Without a process this only switches the display and does not start omp; `navigate_tree` follows once a process is started. With a process it is called immediately, and it is disabled while busy. omp stores the new position in the file only after writing a new entry, so after a daemon restart the session may be back on the original branch.
- "Restart from here" on a user message matches omp's Esc Esc: `navigate_tree` goes back to before that message within the same session, the text and images of the message replace the content of the composer, and what came after remains as a branch; no new tab opens. `branch` of the RPC is not used, because it creates a new session.
- A compaction is shown as a separator, and earlier messages can still be viewed; the content before a `/clear` is collapsed by default.
- Images are stored as `blob:sha256:` references; the daemon reads omp's blob directory on demand.
- History is sent to the frontend in pages. An incomplete line at the end is ignored until the next read; format versions are handled as in "Session list".

The price is having to adapt when omp changes its file format.

## Session titles

Titles are generated by omp; pastai does not compose titles of its own, nor store them.

RPC mode turns off omp's automatic trigger (`PI_NO_TITLE=1`), but the generator can still be called explicitly: by sending `/rename` without arguments through `prompt`. omp generates the title with its own title model and title settings.

1. When reply content first appears in a new session, the daemon checks whether the session has a title, and sends `/rename` if not.
2. The response comes back at once and generation goes on in the background. When it is done, omp emits `session_info_update`, by which the daemon updates the list.
3. If no title was generated, it tries again at the end of every turn. An interruption by the user cancels the generation; when there is too little content (only a greeting, for example), omp refuses to generate one.
4. Until there is a title, the UI shows the beginning of the first message as a placeholder, which is not written to omp.

- Verified with the fake model under `rpc-ui`: titles are generated both while idle and while the agent runs, without affecting the current turn or becoming a message of the conversation.
- `/rename` produces `command_output` frames. Such output is not shown in the conversation when the daemon triggered it automatically.
- omp marks titles generated this way as named by the user, so they do not update with the conversation later. The UI offers "Regenerate title" and renaming by hand.
