# Terminals and the TUI

## Terminals

- The processes are held by the supervisor, without a separate process for this: each terminal has its own session (in the Unix sense) and controlling terminal. When the daemon restarts or crashes, the program, its recent output and the title are all kept; on a full stop they end with it.
- A terminal runs the user's `$SHELL` (as a login shell), in the same environment as omp, plus `TERM=xterm-256color` and `COLORTERM=truecolor`. The directory is that of the current tab, or the home directory if there is none.
- **Output**: the daemon keeps the last 512 KB of each terminal. Each connection reads at its own position, without queueing copies; a client that fell too far behind clears its screen and replays from the start of what is kept. More is sent only after the browser confirmed displaying it (at most 256 KB unconfirmed), so Ctrl+C still takes effect immediately while `yes` floods the screen.
- **Replay**: when the beginning was cut off, it starts after a complete character and control sequence, and restores the terminal modes set before that (alternate screen, bracketed paste, mouse, cursor and so on); colors and the scroll region are not restored. Queries in the replay (such as cursor position or colors) were answered before and are not answered again; a query made while there was no client is not answered after 3 seconds either, because the answer would become input of the next program. Queries a program makes while the daemon is stopped get no answer.
- **Takeover**: when the daemon saves state, it sets the output position to the start of what is kept, so that a new daemon gets these 512 KB again. Without a daemon, the supervisor holds at most 2 MB and then stops reading, which blocks the program until a new daemon takes over.
- **Size**: clients share one size, decided by the client that was used last; the others display it at that size. Only this client answers the queries of the program, too.
- **Suspending**: the main program of a terminal has no shell above it, so once suspended (such as by omp's Ctrl+Z) nobody could make it continue; the supervisor therefore continues it immediately. Jobs inside a shell are not affected. When a terminal is ended, suspended jobs are continued first as well, so that they can receive the hangup.
- **Closing the tab ends the terminal**: it is hung up first (SIGHUP), and killed if it has not exited after 5 seconds. If a program other than the shell is in the foreground, the user is asked first. Terminals without a tab are listed in the sidebar under their workspace, where they can be opened or closed; the terminal of a TUI is named after its session.
- After the program exits, the tab shows the exit code and offers to restart or close; the same goes for terminals the daemon no longer knows. Terminals that have exited are not kept across daemon restarts.
- When the text of a link in the output differs from its address, clicking it shows the address first and asks for confirmation; hovering shows the address too.
- Copy and paste: Cmd+C / Cmd+V on macOS, Ctrl+Shift+C / Ctrl+Shift+V on other systems; Ctrl+C always goes to the program. While a terminal has the focus, shortcuts with Ctrl (such as Ctrl+P) belong to the program and do not open the file search.
- Phone: above the keyboard are two rows of keys: Esc, Tab, Ctrl and Alt (one press applies to the next key), Home, End, PgUp, PgDn, arrow keys, common symbols, paste and the button that enables or disables the on-screen keyboard (while disabled, tapping the terminal does not open it); swiping up or down scrolls, to the side it opens a drawer.
- **Selecting text by touch**: holding a finger on the terminal puts its text over it as plain text, history included, with the lines in the same place and wrapped lines joined. There the selection and the copy menu of the system work, which also copies over plain HTTP. "Select all" takes only this text, because outside of content (sessions, files, errors) no text can be selected; a session or file in a pane beside it is included. The text does not change while the program goes on; typing or Back closes it. Of a full-screen program there is only the current screen.
- Like CodeMirror, xterm.js is loaded only on first use and is not part of the PWA's precache.
- Character widths go by Unicode grapheme clusters (`@xterm/addon-unicode-graphemes`), the same as omp: `⚠️`, flags and combined emoji all take two cells. Its table only reaches Unicode 13; `terminal/width.ts` adds newer emoji from the browser's data.

## Opening in the terminal UI

"Open in terminal UI" in the session menu hands the session to omp's own terminal interface, running in a built-in terminal. When a command that exists only in the TUI is refused on sending, this button is also offered above the composer. Only one process writes a session at a time; otherwise omp would move the conversation to a new ID.

- **Opening**: the session has to be idle. While a turn, a request waiting for an answer, a side question, a compaction, a subagent or a background task is unfinished, `session_busy` is returned, because stopping the process would interrupt them. Then the RPC process is stopped, and once it has exited and released the session, `omp --resume <session file>` runs. Two devices opening it at the same time get the same terminal.
- **Meanwhile**: the session belongs to this terminal, and `terminal` in its state gives the terminal ID. Every operation that would start omp or change the session returns `session_in_use`; archiving, read marks and viewing history work as usual. The conversation on the page is read-only and follows the session file every 0.5 seconds, without showing text as it is streamed. Whether the session is working or waiting for the user is judged by the messages at the end of the file and the terminal title of the TUI.
- **Ending**: after the TUI exits or the tab is closed, the session is read again and is immediately usable on the page. An omp that just exited may hold the session for a moment longer; the daemon waits at most 5 seconds. The terminal tab closes and, if it was on screen, is replaced by the tab of the session, but without changing another pane the user is working in; exiting with a nonzero code within 15 seconds of starting counts as a failed start, and the output is kept.
- **Closing**: when the terminal is hung up, omp saves the session itself. If the agent is working, the user is asked first. When omp does not show its state in the title, the messages at the end of the file are used instead.
- **Daemon restart**: the saved state of the terminal contains the session ID, and a new daemon gives the session back to it before accepting connections; if the TUI exited while the daemon was stopped, the session is usable right away.
- When the user switches to another session inside the TUI, the original session still belongs to this terminal until the TUI exits, and goes on afterwards; the session switched to is treated as in use elsewhere. For a session deleted in the TUI, the tab closes after the TUI exits; for one moved to another directory, the new file is found by ID.

Some special cases:

- **Selected branch**: omp continues from the last entry of the file. When another branch was selected on the page, the RPC process switches to it first, and then the omp extension writes a `custom` entry, which does not enter the context, to record the position. This is not possible when the model is unavailable or the extension is not loaded, and opening is refused.
- **Model unavailable**: the TUI switches to the default model by itself; with `retry.modelFallback` turned off omp exits right away, and its error is shown.
- **Draft**: started with `--session-id`, with the model and thinking level chosen on the page. If it exits without a message having been sent, it is still a draft and the choices are unchanged.
- **The conversation went on in another file** (`continuationOf`): `--resume` would open that session instead, so this is refused, with a hint to open that one.

After upgrading omp, rerun `go test ./internal/server -run TerminalUI`.

## Rules for the code

- Output goes to the ring of `terminal.Terminal`, from which each connection pulls at its own position (`conn.output`). Input goes from the read loop straight to the supervisor.
- What the supervisor keeps of a terminal starts at the start of the ring, together with the terminal modes set before it (`internal/terminal/tracker.go`). Its limit for unsaved output must stay above the size of the ring, or the program blocks for good.
- `Hub.Close` closes the connection to the supervisor, so `terminal.Manager.Close` comes before it.
- `Hub.New` gives the sessions named in the saved state of terminals back to them, before a client can connect.
