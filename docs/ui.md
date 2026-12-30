# User interface

Follows paseo.

- **PC**: three columns. The left one lists the sessions that are "Needs input / Ready to review / Working" first, the others grouped by workspace; in the middle are the tabs, which can be split into panes, and when they do not fit, a button that lists all tabs appears at the right of the tab bar; on the right are files and changes, with the Commit button at the bottom of the changes view. The right column is collapsed by default, opened by the button at the right end of the tab bar, and its width can be adjusted.
- **Multiple hosts**: "Needs input / Ready to review / Working" combines the sessions of all hosts, each row naming its host; below them, a dropdown menu with the name of the host chooses whose other sessions are listed, grouped by workspace. Each device remembers its choice, and changing the tab does not change it. A search covers all hosts, with the results grouped by host first. New sessions, terminals and the files panel follow the host of the current tab, and the dialogs for a new session and for adding a workspace can switch the host. With only one host, this level is not shown.
- **Phone (width below 600px)**: the current tab is in the middle, with drawers on both sides (sessions on the left, files and changes on the right); menus become bottom sheets, and terminals have a bar of helper keys. Tapping the title in the header lists the open tabs; swiping the header left or right turns to the next or previous one, in the order of the list and without wrapping around.
- **Keyboard shortcuts for tabs**: they act on the focused pane, and only when pastai is installed as an app with a window of its own; in a browser tab these keys belong to the browser. Firefox cannot install it on macOS and Linux; Chrome and Edge can. While a dialog or menu is open they do nothing. On Linux they go to the program while a terminal has the focus, like all shortcuts with Ctrl.

  | Shortcut | Action |
  |---|---|
  | Ctrl/Cmd+W | Close the tab, with the usual question before something is lost; without a tab it closes the window |
  | Ctrl/Cmd+T | New terminal |
  | Ctrl/Cmd+N | New session |
  | Ctrl/Cmd+1…9 | Show the tab at that position |
  | Ctrl/Cmd+Shift+[ and ] | Show the previous or next tab, wrapping around |

- **omp features**: approvals, `ask` forms, plan confirmation, todo, subagents, queued messages, model and thinking level, context usage, `/` commands.
- **Model status**: the composer toolbar shows model and thinking level in the style of the TUI's status bar, such as `Opus 5.6 · ◒ high`: the model name without the `Claude ` prefix, the thinking level as an icon and abbreviation (`min`, `med`). Both are in one button, which opens the model window, where both are set. The window does not close after selecting a model, so that the thinking level of the new model can be chosen next; selecting the current model again closes it.
- **advisor**: after the model button in the composer toolbar is a separate eye button (in the TUI it directly follows the model name); clicking it toggles the advisor, the same as `/advisor on` and `/advisor off`. When off it is a gray crossed-out eye, and it is not shown while omp is not running. The switch applies only to the current omp process; after omp restarts, `advisor.enabled` of the configuration applies again. The colors follow the TUI: green is normal, red is an error, yellow is quota exhausted, gray is no advisor available; hovering shows the name, state and model of each advisor. The TUI changes to a closed eye when a review is finished; the RPC does not provide this state, so the page makes no distinction.
- **Model selection**: order, search and `@` roles are decided by omp's `get_model_picker`, as in the TUI. It cannot filter and has no information such as context size or price, so the daemon fetches all results, adds what `get_available_models` provides, and filters by provider, reasoning and image input. The RPC does not distinguish free from unknown prices, so zero prices are not shown and there is no filter for free models.
- **Commands (`/`)**: the list has the last used commands first, then the others in omp's order. While a name is typed, better matches come first: the exact name, then names that start with the text, then names that contain it; the last use decides among equal ones. A command counts as used when it is sent. Each device remembers its own order, for all hosts and sessions.
- **References (`@`)**: typing `@` lists what can be referenced. The syntax, the inserted text and the rule that files take precedence match the TUI, and omp resolves them after sending.
  - The scopes are Files, Models (`@m:` or `^`), Chat (`@chat:`, other sessions in the same directory) and Git (`@git:`, which can be narrowed with `branch:`, `commit:`, `tag:`, `diff:`); the buttons above the list switch between them. A lone `@` lists changed files and the current directory.
  - Selecting a directory goes on to list its contents. Paths with spaces or other characters at which omp would cut them off are quoted automatically. `@a.ts:10-20` keeps the line numbers but, as in the TUI, omp does not attach the content of the file.
  - `^` lists only the thinking levels the model supports, because omp treats unsupported ones as ordinary text.
  - File and git references are read by the daemon directly, without the omp process; models are queried from omp, which starts the process.
  - Not done: GitHub PRs and issues, MCP resources, SSH hosts, secrets, other running omp instances (`agent://`). Typing their full form by hand still works.

The interface, CLI output and error messages are in English, without switching between languages; dates, times and numbers use the browser's locale, and relative times (`5m ago`) are English.

From tern we borrow features, not the way of drawing: idle sleep, hints for pending states, approvals on the phone, sending selected code to the agent. In tern, omp describes its interface through the Surface Protocol and tern draws it natively; copying that on the web would amount to rewriting a renderer.
