// omp extension of pastai, see WriteExtension: what omp's terminal UI has and RPC
// mode leaves out.

// Predicts the user's next message as the composer does
// (composer-prediction-controller.ts). omp records the reply in the session, where
// pastai reads it.
const COMMAND = "pastai-predict";

async function predict(pi, ctx, signal) {
  const [prediction, settings, cache] = await Promise.all([
    import("@oh-my-pi/pi-coding-agent/session/composer-prediction"),
    import("@oh-my-pi/pi-coding-agent/modes/settings"),
    import("@oh-my-pi/pi-catalog/compat/side-turn-cache"),
  ]);
  const own = pi.pi.settings;
  if (!settings.cfgComposerPredictions.get(own) || !ctx.isIdle()) return;
  if (!ctx.model || !cache.canCacheTurnEndSideTurn(ctx.model)) return;
  const deadline = AbortSignal.timeout(settings.cfgComposerPredictionTimeoutMs.get(own));
  try {
    await ctx.runEphemeralTurn({
      promptText: prediction.renderComposerPredictionPrompt(settings.cfgComposerPredictionAlternatives.get(own)),
      minimizeEffort: true,
      purpose: prediction.COMPOSER_PREDICTION_USAGE_PURPOSE,
      signal: AbortSignal.any([signal, deadline]),
    });
  } catch (error) {
    if (!deadline.aborted) throw error;
  }
}

// Reports what a paused run waits for, as the working row names it
// (AgentSession.wakeSources), until it goes on or ends.
const WAKES = "pastai-wakes";
const WAKES_INTERVAL = 1000;

async function reportWakes(ctx, signal) {
  const [wake, jobs, agents] = await Promise.all([
    import("@oh-my-pi/pi-coding-agent/session/owner-wake"),
    import("@oh-my-pi/pi-coding-agent/async/job-manager"),
    import("@oh-my-pi/pi-coding-agent/registry/agent-registry"),
  ]);
  let sent;
  while (!signal.aborted) {
    const sources = wake.computeOwnerWake(
      jobs.AsyncJobManager.instance(),
      agents.AgentRegistry.global(),
      agents.MAIN_AGENT_ID,
    );
    const text = JSON.stringify({ jobs: sources.jobs, agents: sources.agents });
    if (text !== sent) ctx.ui.setStatus(WAKES, (sent = text));
    await new Promise(resolve => setTimeout(resolve, WAKES_INTERVAL).unref());
  }
}

function watchWakes(pi) {
  let waiting;
  const stop = ctx => {
    if (!waiting) return;
    waiting.abort();
    waiting = undefined;
    ctx.ui.setStatus(WAKES, undefined);
  };
  for (const event of ["agent_start", "session_switch", "session_branch", "session_tree"])
    pi.on(event, (_event, ctx) => stop(ctx));
  pi.on("agent_end", (event, ctx) => {
    stop(ctx);
    if (!event.awaitingAsyncWork) return;
    waiting = new AbortController();
    // Not awaited: the wait outlasts the event.
    reportWakes(ctx, waiting.signal).catch(error => ctx.ui.setStatus(WAKES, JSON.stringify({ error: String(error) })));
  });
}

// Reports what `read` returns under a status key whenever it changed, as long as
// the process lives. `read` gets the main session, which is looked up every time:
// the process can move to another one.
const REPORT_INTERVAL = 1000;

async function report(ctx, key, read) {
  const agents = await import("@oh-my-pi/pi-coding-agent/registry/agent-registry");
  let sent;
  while (true) {
    const session = agents.AgentRegistry.global().get(agents.MAIN_AGENT_ID)?.session;
    const text = session && read(session);
    if (text !== sent) ctx.ui.setStatus(key, (sent = text));
    await new Promise(resolve => setTimeout(resolve, REPORT_INTERVAL).unref());
  }
}

// The generation speed that the composer of omp's terminal UI shows
// (AgentSession.tokenRate). RPC only knows the average of the last finished message.
const RATE = "pastai-rate";

function readRate(session) {
  const rate = session.tokenRate.rate();
  return rate ? rate.toFixed(1) : undefined;
}

// The background jobs of the session and its subagents, as /jobs lists them.
// Subagents run as jobs too, but RPC reports those. inspectAsyncJob is no source
// for the output: it counts as showing the job's widget, which a model then writes.
const JOBS = "pastai-jobs";
const JOB_OUTPUT = 8 * 1024;

// The end of what a job printed. What the shell started with & writes to a stream
// of the run; so do commands into pipes and files, which is all there is to see of
// "server > log".
function jobOutput(job) {
  const streams = job.process?.streams;
  const ofStreams = () => {
    const written = (streams?.list() ?? []).filter(info => info.total > 0);
    const info =
      written.find(({ kind }) => kind === "output") ?? written.sort((a, b) => b.modified - a.modified)[0];
    if (!info) return undefined;
    const chunk = streams.read(info.id, Math.max(0, info.total - JOB_OUTPUT));
    return chunk && new TextDecoder().decode(chunk.data);
  };
  const own = job.status === "running" ? job.progressText : (job.resultText ?? job.errorText ?? job.progressText);
  // Its result is only "exit 0".
  const text = job.origin === "shellChild" ? ofStreams() || own : own || ofStreams();
  return text?.slice(-JOB_OUTPUT);
}

function readJobs(manager, session) {
  const tree = session.getAsyncJobTree();
  const jobs = [...(tree?.running ?? []), ...(tree?.recent ?? [])].filter(job => job.type !== "task");
  if (jobs.length === 0) return undefined;
  return JSON.stringify(
    jobs.map(({ id, type, status, intent, command, label, ownerId, startTime, endTime }) => {
      const job = manager.getJob(id);
      return {
        id,
        kind: type,
        status,
        title: intent,
        command: command ?? label,
        owner: ownerId === tree.rootId ? undefined : ownerId,
        startedAt: startTime,
        endedAt: endTime,
        exitCode: job?.latestDetails?.exitCode,
        output: job && jobOutput(job),
      };
    }),
  );
}

let watching = false;

function watchProcess(pi) {
  pi.on("session_start", (_event, ctx) => {
    // Subagents load the extension too.
    if (watching || !ctx.hasUI) return;
    watching = true;
    // Not awaited: they go on until the process ends.
    report(ctx, RATE, readRate).catch(error => ctx.ui.setStatus(RATE, String(error)));
    import("@oh-my-pi/pi-coding-agent/async/job-manager")
      .then(jobs => report(ctx, JOBS, session => readJobs(jobs.AsyncJobManager.instance(), session)))
      .catch(error => ctx.ui.setStatus(JOBS, String(error)));
  });
}

// omp opens a session at its last entry, so an entry at the end of a branch keeps
// the session there. The model does not see it.
const KEEP_BRANCH = "pastai-keep-branch";

const STOP_JOB = "pastai-stop-job";

async function stopJob(id) {
  const { AsyncJobManager } = await import("@oh-my-pi/pi-coding-agent/async/job-manager");
  AsyncJobManager.instance()?.cancel(id);
}

// Runs a shell command of the user as `!` does in the terminal UI
// (command-controller.ts): in the user's own shell, beside a turn. The `bash` of RPC
// uses another shell and tells nothing before the end.
const SHELL = "pastai-shell";
const SHELL_INTERVAL = 150;
const SHELL_OUTPUT = 8 * 1024;
const SHELL_ROWS = 40;

// omp turns PTYs off in RPC mode (PI_NO_PTY), as nothing there could show those of
// the agent. That of a user's command needs no screen: zsh and fish complain without
// one. omp reads `pty` right before it looks at the variable, with nothing but
// settled promises in between, so the agent's commands never see it unset.
function allowPty() {
  const before = process.env.PI_NO_PTY;
  if (before === undefined) return;
  delete process.env.PI_NO_PTY;
  setImmediate(() => (process.env.PI_NO_PTY = before));
}

async function startShell(ctx, { id, command, excluded, columns }) {
  const [agents, bash] = await Promise.all([
    import("@oh-my-pi/pi-coding-agent/registry/agent-registry"),
    import("@oh-my-pi/pi-coding-agent/exec/bash-executor"),
  ]);
  const session = agents.AgentRegistry.global().get(agents.MAIN_AGENT_ID).session;
  const sessionId = session.sessionManager.getSessionId();
  const report = state => ctx.ui.setStatus(SHELL, JSON.stringify({ id, sessionId, ...state }));
  const refuse = error => report({ error, settled: true });
  if (session.isBashRunning) return refuse("A command is already running. Stop it first");
  const moves = bash.isPersistentShellCdCommand(command);
  if (moves && session.isStreaming)
    return refuse("Wait for the current response to finish or stop it before changing directories");

  const run = { command, excluded, startedAt: Date.now(), output: "" };
  let timer;
  const onChunk = chunk => {
    run.output = (run.output + chunk).slice(-SHELL_OUTPUT);
    timer ??= setTimeout(() => {
      timer = undefined;
      report(run);
    }, SHELL_INTERVAL);
  };
  report(run);
  // Not awaited: messages sent meanwhile wait for the command to return.
  void session
    .executeBash(command, onChunk, {
      excludeFromContext: excluded,
      onRecorded: message => (run.recordedAt = message.timestamp),
      useUserShell: true,
      get pty() {
        allowPty();
        return { cols: columns, rows: SHELL_ROWS, onChunk };
      },
    })
    .finally(() => clearTimeout(timer))
    .then(async result => {
      run.output = result.output.slice(-SHELL_OUTPUT);
      run.exitCode = result.exitCode;
      run.cancelled = result.cancelled;
      run.endedAt = Date.now();
      // omp keeps what ends during a turn to itself until the next message.
      if (session.hasPendingBashMessages) report(run);
      while (session.hasPendingBashMessages) {
        if (session.isStreaming) await new Promise(resolve => setTimeout(resolve, SHELL_INTERVAL));
        else await session.flushToDisk();
      }
      // The file is written with the first reply, and the process may end before that.
      if (session.sessionManager.getSessionId() === sessionId) await session.sessionManager.ensureOnDisk();
      const cwd = moves && result.exitCode === 0 && result.workingDir;
      report({ ...run, settled: true, cwd: cwd && cwd !== session.sessionManager.getCwd() ? cwd : undefined });
    })
    .catch(error => refuse(`Command failed: ${error instanceof Error ? error.message : error}`));
}

// Has the model name the intent of each tool call, which pastai shows as what the
// agent is doing. omp does so by default in its terminal UI only; a value that the
// user configured is kept.
async function traceIntents(pi) {
  const settings = await import("@oh-my-pi/pi-coding-agent/tools/settings");
  settings.cfgToolsIntentTracing.pinDefault(pi.pi.settings);
}

export default async function (pi) {
  watchWakes(pi);
  watchProcess(pi);
  pi.registerCommand(STOP_JOB, {
    description: "Stop a background job for pastai",
    handler: args => stopJob(args.trim()),
  });
  pi.registerCommand(SHELL, {
    description: "Run a shell command for pastai",
    handler: (args, ctx) => startShell(ctx, JSON.parse(args)),
  });
  pi.registerCommand(KEEP_BRANCH, {
    description: "Record the current branch for pastai",
    handler: () => pi.appendEntry(KEEP_BRANCH),
  });
  let running;
  const cancel = () => {
    running?.abort();
    running = undefined;
  };
  for (const event of ["agent_start", "session_switch", "session_branch", "session_tree"]) pi.on(event, cancel);
  pi.registerCommand(COMMAND, {
    description: "Predict the next message for pastai",
    handler: async (_args, ctx) => {
      cancel();
      const current = new AbortController();
      running = current;
      // Not awaited: messages sent meanwhile wait for the command to return.
      void predict(pi, ctx, current.signal)
        .then(
          () => "",
          error => String(error),
        )
        .then(failure => {
          if (!current.signal.aborted) ctx.ui.setStatus(COMMAND, failure);
        });
    },
  });
  // Awaited, so that it counts for the first prompt. The rest works without it.
  await traceIntents(pi).catch(error => pi.logger.warn("pastai: no intent tracing", { error: String(error) }));
}
