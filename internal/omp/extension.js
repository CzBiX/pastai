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

export default function (pi) {
  watchWakes(pi);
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
}
