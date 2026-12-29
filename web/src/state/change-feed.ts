/** `own`: this page changed a file itself, so what shows it should follow at once. */
type Listener = (cwd: string, own: boolean) => void;

/** Tells those who show files that something worked in a directory. */
export class ChangeFeed {
  readonly #listeners = new Set<Listener>();

  listen(listener: Listener): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  announce(cwd: string, own = false): void {
    if (cwd) for (const listener of this.#listeners) listener(cwd, own);
  }
}
