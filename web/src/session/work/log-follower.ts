import type { ServiceLogsParams, ServiceLogsResult } from "../../protocol.gen";

/** At least this long between two answers: a service may write all the time. */
export const LOGS_GAP = 500;
/** The pause after a failure. */
export const LOGS_RETRY = 2000;

export interface LogsState {
  /** Tells one run of the service from the next, whose output starts anew. */
  run: number;
  running: boolean;
  /** Whether requests make sense: the page is visible and online. */
  active: boolean;
}

/**
 * Reads the output of a service: once, then as it grows while the service runs, and once more after its end.
 * There is one request at a time.
 */
export class LogFollower {
  readonly #read: (cursor: ServiceLogsParams["cursor"]) => Promise<ServiceLogsResult>;
  readonly #onText: (text: string) => void;
  readonly #onError: (error: unknown) => void;
  #state: LogsState | undefined;
  /** What was read last; undefined when the next request must not wait for more. */
  #cursor: number | undefined;
  /** The output has to be read even if the service does not run. */
  #due = false;
  #loading = false;
  #closed = false;
  #pause: ReturnType<typeof setTimeout> | undefined;

  constructor(
    read: (cursor: ServiceLogsParams["cursor"]) => Promise<ServiceLogsResult>,
    onText: (text: string) => void,
    onError: (error: unknown) => void,
  ) {
    this.#read = read;
    this.#onText = onText;
    this.#onError = onError;
  }

  update(state: LogsState): void {
    const before = this.#state;
    this.#state = state;
    // What is on its way may miss the last lines of a service that just ended.
    if (state.run !== before?.run || (before.running && !state.running)) this.#due = true;
    if (state.active && !before?.active) {
      if (!this.#loading) this.#due = true;
      this.#resume();
    }
    this.#next();
  }

  close(): void {
    this.#closed = true;
    this.#resume();
  }

  #resume(): void {
    clearTimeout(this.#pause);
    this.#pause = undefined;
  }

  #next(): void {
    if (this.#closed || this.#loading || this.#pause !== undefined || !this.#state?.active) return;
    if (this.#due || this.#state.running) void this.#load();
  }

  async #load(): Promise<void> {
    const cursor = this.#due ? undefined : this.#cursor;
    this.#due = false;
    this.#loading = true;
    let pause = LOGS_GAP;
    try {
      const logs = await this.#read(cursor);
      if (this.#closed) return;
      this.#cursor = logs.cursor;
      this.#onText(logs.text);
    } catch (error) {
      if (this.#closed) return;
      this.#cursor = undefined;
      pause = LOGS_RETRY;
      this.#onError(error);
    } finally {
      this.#loading = false;
    }
    this.#pause = setTimeout(() => {
      this.#pause = undefined;
      this.#next();
    }, pause);
  }
}
