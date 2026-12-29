import { createEffect, createSignal } from "solid-js";
import { insidePath } from "../lib/path";
import type { Host } from "../state/host";

/** Changes come in bursts while an agent works. */
const SETTLE = 400;
/** Least time between two reads that nobody asked for. */
const PAUSE = 3000;
/** Programs other than the agent change files too. */
const POLL = 10_000;

interface Source {
  host: Host;
  cwd: string;
}

/**
 * Loads what `source` names, and again when it may have changed: after an agent
 * did something in the directory or around it, when the page comes back, and
 * from time to time. Nothing is loaded while the page is hidden or offline.
 * `isCurrent` turns false when the source changed: an answer is then of no use.
 */
export function createRefresh<S extends Source>(
  source: () => S | undefined,
  load: (source: S, isCurrent: () => boolean) => Promise<unknown>,
) {
  const [loading, setLoading] = createSignal(false);
  let run = (): void => {};
  createEffect(
    () => {
      const current = source();
      return current?.host.connection.status() === "online" ? current : undefined;
    },
    current => {
      if (!current) return;
      const { host, cwd } = current;
      let timer: number | undefined;
      let running = false;
      let again = false;
      let last = 0;
      let stopped = false;
      const now = async (): Promise<void> => {
        clearTimeout(timer);
        timer = undefined;
        again = running;
        if (running) return;
        running = true;
        setLoading(true);
        await load(current, () => !stopped);
        running = false;
        last = Date.now();
        if (stopped) return;
        setLoading(false);
        if (again) void now();
      };
      run = () => void now();
      const soon = (delay: number) => {
        if (document.visibilityState !== "visible") return;
        timer ??= window.setTimeout(run, Math.max(delay, last + PAUSE - Date.now()));
      };
      const back = () => soon(0);
      const forget = host.changes.listen((where, own) => {
        if (!insidePath(where, cwd) && !insidePath(cwd, where)) return;
        if (own) run();
        else soon(SETTLE);
      });
      const poll = setInterval(back, POLL);
      document.addEventListener("visibilitychange", back);
      window.addEventListener("focus", back);
      run();
      return () => {
        stopped = true;
        clearTimeout(timer);
        clearInterval(poll);
        forget();
        document.removeEventListener("visibilitychange", back);
        window.removeEventListener("focus", back);
        setLoading(false);
      };
    },
  );
  return { loading, refresh: (): void => run() };
}
