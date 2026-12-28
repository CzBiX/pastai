// omp extension of pastai, see WriteExtension. Predicts the user's next message
// as omp's terminal composer does (composer-prediction-controller.ts), which RPC
// mode leaves out. omp records the reply in the session, where pastai reads it.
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

export default function (pi) {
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
