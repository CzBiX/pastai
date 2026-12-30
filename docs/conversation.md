# Conversation features

## Side questions (`/btw`)

- `/btw <question>` is intercepted by the daemon, which uses the `btw` command of the RPC instead. It runs in parallel to the main session, does not interrupt the current turn, and its content does not enter the conversation. omp runs only one at a time.
- Question and answer are shown in a card above the composer, where one can follow up, stop, copy and close; it is synchronized across devices. Esc in the composer first stops or closes the side question, and only then applies to the current turn, as in the TUI.
- `/btw` alone opens the history. omp stores it next to the session and it is shared with the TUI; pastai does not store it.
- An `<inject>` block in an answer is a message omp drafted for the main session. It is sent only when "Send as steer" is clicked, and only once. When it starts with `/`, a space is put in front so that it is not run as a command. The RPC does not have the TUI's `btw → main` message type, so it appears in the conversation as a user message. Only answers received while the current daemon has been running can be sent.
- Not supported by the RPC: attaching images to the question, turning an answer into a branch.

## Subagents and background tasks

Each has a button above the composer that shows how many are running, or the total once all have ended; clicking it opens the list, on phones as a bottom sheet. The layout follows paseo. The buttons share a row with the agent's status line: status on the left, buttons on the right; when there is not enough width, the buttons show only icon and number while the agent works. The row takes no space when it is empty; while the phone's keyboard is open it is shown only while the agent works. Whenever there is anything above the composer, a separator line divides it from the conversation; with only the composer there is none.

- **Subagents**: shows the state, what it is doing, type, model, number of tool calls, tokens and duration; each can be stopped individually. Opening one shows its conversation read-only, updated continuously while it runs; its messages appear once they are complete, not as they are streamed. The card of the `task` tool also lists the subagents it started. Nested subagents (which omp names `Parent.Child`) are indented.
- The state comes from `set_subagent_subscription` of the RPC and is pushed at most once per second. omp does not keep subagents that have ended, so the daemon remembers them; without a process they are read from the directory next to the session (`<session file name>/<id>.jsonl`), in which case tool calls, tokens and cost are missing.
- The conversation of a subagent is a read-only session with the ID `<session ID>/<subagent ID>`; it is not in the session list and does not start omp.
- **Background tasks**: shows the purpose, the command, the end of the output (8 KB), duration and exit code; can be stopped. omp keeps them for a while after they end, then they disappear from the list.
- The RPC has no list of background tasks. The omp extension reads it once per second and reports changes with `setStatus`; stopping calls the internal command `/pastai-stop-job`. This uses internal interfaces of omp: after upgrading omp, rerun `TestBackgroundJobs`.
- **Waiting**: the `wait` tool has no parameter that says what it waits for, so its card takes the awaited tasks and subagents from its progress and result (`details.jobs`). After the intent of the `wait`, the title shows the purpose of the first unfinished task, and once the wait is over, that of the first finished one; without a purpose it shows the command, and the others are counted (`+2`). On phones only the task is shown, and the intent only when it is unknown what is awaited. Expanded, it lists each with state, command, current step and duration, and subagents can be opened. When waiting for a named service or a message, omp does not say for what, so there is only the intent.
- **Named services**: long-running processes started by the bash tool with `name`. omp's own daemon manages them; they belong to the project directory and keep running after the omp process of the session stops. They are shown in the same panel as background tasks, in groups: "Tasks" are the tasks, "Services" are the services this session started. Services that other sessions of the same project started and that are still running are at the bottom, in the collapsed "Services of other sessions", where one can view logs and stop them; when there are only these, no button appears above the composer. The number on the button counts only tasks.
- Which session a service belongs to is decided by its `owner`, the ID of the session that started it; for a subagent it is the subagent's own session ID, which is in the header of its file. For forked, branched and continued sessions, `parentSession` in the file header is followed upwards, and services started by the source sessions and their subagents count as the session's own too; with the `forkTrigger` `linked` it is only a reference and does not count. Services without an `owner` (omp has `launch.ownerNotifications` turned off) are shown in all sessions of the project. omp keeps no record of services that a session merely uses but did not start.
- Services are not read through the extension, because they would become invisible once the omp process is reclaimed. pastai's daemon connects directly to omp's daemon (Unix socket, one JSON per line, the same protocol `omp ps` uses): first `watch`, then `list`, after which changes are pushed; logs are long-polled with `logs` and a cursor, and only read when expanded; stopping uses `stop`.
- All of pastai uses a single connection, held only while someone is viewing a session: omp's daemon does not exit for being idle while there is a connection. pastai never starts it; while it is not running, the records of services that have ended cannot be seen.
- This is an internal protocol of omp, with a version number (currently 1). When the version does not match, the UI says that services cannot be read; there is no fallback. After upgrading omp, rerun `TestServices`.
- Entries of `kind` `proc` also include omp's shared browsers (`omp.browser.headless`, `omp.browser.headed`), which are not shown. omp keeps the records of ended services forever; only those that ended within the last hour are shown.
- Tasks started with `&` are not named services: after the omp process is reclaimed for being idle they keep running, but omp no longer manages them and they no longer appear in the list.

## Bash commands

Consecutive tool calls (including the thinking between them) are combined into one group across messages, whose title summarizes what was done, such as `Edited 2 files and ran 3 commands`; a single call gets no group. Only the latest call expands automatically, and its group with it; it collapses again when a new call or a new message follows (thinking does not count). What the user expanded or collapsed by hand is not affected, and a group containing something expanded by hand does not collapse automatically either.

While the agent works, the status line stays fixed above the composer instead of scrolling with the conversation, and shows what the agent is doing, the elapsed time and the live speed; when the turn ends it disappears, and duration and statistics are shown below the reply of that turn (see "Usage statistics"). The rules for its content are those of the TUI: the intent of the latest running tool call (parameter `i`, without the details after the colon), or the thinking title written by the model (omp's `thinkingTitles` setting); when the model goes on thinking after the tool finished, the phrase stays, and it is cleared once the reply is complete. When there is none, it shows `Working`. By default omp has the model write intents only in the TUI, so the omp extension turns `tools.intentTracing` on when the user has not set it. The RPC does not provide this phrase; the daemon derives it from the events and puts it into the session state. While waiting, it is replaced by what is awaited: `Waiting for background job X` when the agent stopped to wait for a background task or subagent, `Waiting for review by advisor X` while waiting for a review by the advisor; the session still counts as working then and can be stopped. The advisor's name comes from RPC events; the RPC does not provide the names of background tasks, so the omp extension reads them inside the process once per second, and when they cannot be read it shows `Waiting for background work`.

After opening an image in the conversation, one can move between the images of the same group: with the left and right arrow keys, the buttons on both sides, by swiping on touch screens, or by clicking a thumbnail below; it wraps around at the ends. A group is all images of adjacent tool calls (an agent often reads only one image per call), or the images of one user message; identical images appear only once. With a single image no thumbnails are shown.

By default a bash card shows the command as parsed by omp (the Pseudo view of the TUI): one step per line, marked with effects such as network, write and delete, and with the exit code and duration of each step; while running, the current step is highlighted. It can be switched to the original text; copying always copies the original. Approvals show only the original.

- The parser is in omp's native module and has no command line or RPC entry. The daemon calls it by running a small script with the Bun that comes with omp (`BUN_BE_BUN=1`); for an omp installed by a package manager it uses `bun`. The script starts on demand, exits after 1 idle minute, and does not open a session.
- The result of each step comes from `details.trace` in the bash result, so past sessions show it too. Without a trace only the command itself is parsed.
- The duration, exit code and background task notes that are written for the model at the end of the output are moved from the text to the bottom of the card; changes of the working directory and truncation notes stay.
- Parsing commands uses an internal interface of omp: after upgrading omp, rerun `TestCommandView`. When a call fails, the original is shown.

## Running commands directly (`!`)

Entering `!<command>` runs it directly in the user's own shell, without the model; the output enters the context, where the model sees it with the next message. `!!<command>` does the same, but the model does not see it, and the card is marked. A lone `!` is treated as an ordinary message. The semantics match the TUI.

- It also works while the agent is working. The result is written to the session only when the turn ends; until then the card stays at the end of the conversation.
- The last 8 KB of the output are shown live. Stop on the card or Esc in the composer stops it; Esc stops the current turn first, then the command. Only one runs at a time. While a command runs, the omp process is not reclaimed, and the session cannot be opened in the terminal UI.
- `!cd <directory>` moves the session to that directory (that is, `/move`); refused while the agent is working.
- The command cannot be given input, nor can images be attached. Use a terminal for interactive commands.
- After entering `!`, the composer changes color and explains what it is for, and does not complete words or `@` references. The terminal width is taken from the width of the composer, so the columns of `ls` fit on phones too.
- `bash` of the RPC provides no live output and does not use the user's shell, so the internal command `/pastai-shell` of the omp extension calls the `executeBash` that the TUI uses and reports with `setStatus`; stopping uses `abort_bash` of the RPC. omp holds back results that finish during a turn until the next message is sent; the extension writes them as soon as the turn ends. This uses internal interfaces of omp: after upgrading omp, rerun `TestShell`.
- For a session in which only commands were run, the list uses the first command as the preview.

## Input prediction

The composer has both of omp's predictions, shown in gray after the cursor: Tab or the right arrow key accepts them; they are never sent automatically.

- **Next message** (`composer.predictions`, on by default in omp): after a turn ends normally, the current model predicts what the user will say next, at the cost of one more billed request per turn. It is requested only when a page that has the session open sees the turn end and the composer is empty, at most once per turn. On phones, the button at the right of the composer accepts it.
- **Word completion** (`spelling.autocomplete`): calls `predict_word` of the RPC directly. When the session has no omp process, starting to type starts one. Not shown on touch screens, as phone keyboards have their own completion.
- The RPC has no entry for the next message. On startup the daemon writes the extension `omp-extension.js` to the data directory, and omp processes load it with `--extension`; the daemon triggers it with the internal command `/pastai-predict`. The extension uses omp's own prompt and settings.
- omp records the prediction in a `model_usage` entry of the session file, so it survives restarts and is shared with the TUI; it becomes void when there is a new message.
- The extension uses internal modules of omp: after upgrading omp, rerun `TestPredictions`. A failure is only logged and does not affect the conversation.

## Usage statistics

In the composer toolbar, the cost is always shown to the left of the context ring; it is hidden when space is very narrow, and together with the ring when something is typed during a run. The panel that opens on clicking the ring has the cache hit rate, and tokens and cost of input, output, cache reads and cache writes.

- **The working time of each turn** is shown below its reply (`Worked for 2m 3s`), counted from when the agent received the message to the last reply or tool result, including the time for running tools and waiting for background tasks; hovering replaces it with the end time, and on touch screens a tap shows that for 3 seconds. The icon next to it opens the statistics of the turn: model, speed, total duration, model time, time to first token, steps, tokens and cost (including subagents); on PC by hovering or clicking, on touch screens as a bottom sheet. The layout follows paseo.
- The daemon accumulates the statistics of each turn along the session tree and attaches them to every reply, so the numbers are complete even when paging cuts a turn apart, and past sessions have them too.
- **The average generation speed of each turn** is shown only in the statistics panel: the sum of the output tokens of its messages divided by the sum of their generation times (`usage.output` and `duration` in the session file), without the time for running tools; like omp, it ignores messages shorter than 100 milliseconds.
- **The live generation speed** is shown only while running, in the status line above the composer, and comes from omp's live meter (`composer.tokenRate` in the TUI). `tokensPerSecond` of the RPC is only the average of the previous message, so the omp extension reads the meter once per second and reports changes with `setStatus`. It is pushed as a separate `rate` event and does not trigger an update of the session list; not shown without an omp process.
- The other numbers come from the session file, so past sessions show them too. Cost is calculated at list prices and includes subagents; not shown when the model has no price.
- The live speed uses an internal interface of omp: after upgrading omp, rerun `TestRate`.

The bottom of the sidebar shows the limits of each account, following paseo: one group per account, with a usage bar and percentage per time window; clicking it shows all limits and their reset times. They are those of the current host (`currentHost()`), not of all hosts together; with several hosts, the title of the details names it.

- The data comes from `omp usage --json`, which reads all accounts at once; the account limits in the context ring use the same data.
- The details show when omp obtained the data of each account (`fetchedAt`), and it can be refreshed by hand. Refreshing by hand only reads again and does not clear omp's cache: if the provider refused the request after clearing, the limits of that account would disappear altogether.
- It is read every 5 minutes while both the sidebar and the page are visible (omp itself also caches for 5 minutes); on failure the last numbers stay and it retries after 1 minute.
- When a window has several limits, the bottom shows only the first, which is the general one; at most three rows, the rest is in the details. Limits without a ratio (such as unlimited ones) are not shown.

## ask forms

The form of an `ask` is HTML generated by the model. The frontend parses it by an allowlist into its own components and does not insert it into the page. Before submitting, it is validated against the constraints of the form, because an invalid answer makes the whole `ask` fail in omp.

As in omp's TUI, several questions are shown one at a time: every `fieldset`, every field outside a `fieldset` and every card of a `booldeck` is one question. Tabs switch between them and mark which are answered, unanswered or invalid. Text before the first question is always shown above the tabs. Enter moves to the next field, and after choosing on a card the next one comes up automatically; the form can be submitted at any time. With only one question there are no tabs.
