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

// Reports the generation speed that the composer of omp's terminal UI shows
// (AgentSession.tokenRate). RPC only knows the average of the last finished message.
const RATE = "pastai-rate";
const RATE_INTERVAL = 1000;
let metering = false;

async function reportRate(ctx) {
  const agents = await import("@oh-my-pi/pi-coding-agent/registry/agent-registry");
  let sent;
  while (true) {
    // Looked up every time: the process can move to another session.
    const rate = agents.AgentRegistry.global().get(agents.MAIN_AGENT_ID)?.session?.tokenRate.rate();
    const text = rate ? rate.toFixed(1) : undefined;
    if (text !== sent) ctx.ui.setStatus(RATE, (sent = text));
    await new Promise(resolve => setTimeout(resolve, RATE_INTERVAL).unref());
  }
}

function watchRate(pi) {
  pi.on("session_start", (_event, ctx) => {
    // Subagents load the extension too.
    if (metering || !ctx.hasUI) return;
    metering = true;
    // Not awaited: it goes on until the process ends.
    reportRate(ctx).catch(error => ctx.ui.setStatus(RATE, String(error)));
  });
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
  watchRate(pi);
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
