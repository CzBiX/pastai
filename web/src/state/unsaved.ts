/** What was not saved of a file, as kept in this browser. */
export interface Unsaved {
  /** The content the text is based on. */
  revision: string;
  crlf: boolean;
  text: string;
  /** When it was stored. */
  at: number;
}

/** A page that was just left may take a moment to let go of its texts. */
const LEAVING = 1000;

/**
 * Where an open file keeps its unsaved text. Several windows can have the same
 * file open, so each has an entry of its own, marked by a lock as in use while
 * the window lives. What a closed window left is taken over by the next one.
 */
export class UnsavedStore {
  readonly #prefix: string;
  #key: string;
  #release: (() => void) | undefined;
  #closed = false;

  constructor(prefix: string) {
    this.#prefix = `${prefix}#`;
    this.#key = this.#prefix + crypto.getRandomValues(new Uint32Array(2)).join("");
  }

  #entries(): { key: string; unsaved: Unsaved }[] {
    const entries: { key: string; unsaved: Unsaved }[] = [];
    for (let index = 0; index < localStorage.length; index++) {
      const key = localStorage.key(index)!;
      if (!key.startsWith(this.#prefix)) continue;
      try {
        const unsaved = JSON.parse(localStorage.getItem(key)!) as Unsaved;
        if (typeof unsaved.text === "string") entries.push({ key, unsaved });
      } catch {
        // Not ours.
      }
    }
    return entries.toSorted((a, b) => b.unsaved.at - a.unsaved.at);
  }

  /** The latest text, which may belong to another window: `adopt` finds out. */
  peek(): Unsaved | undefined {
    return this.#entries()[0]?.unsaved;
  }

  /** Takes over the latest text that no other window has open and `accept` still wants; undefined when there is none. */
  async adopt(accept: (unsaved: Unsaved) => boolean): Promise<Unsaved | undefined> {
    for (const { key } of this.#entries()) {
      const release = await hold(key, LEAVING);
      if (!release) continue;
      // It may have changed or gone while waiting.
      const unsaved = this.#entries().find(entry => entry.key === key)?.unsaved;
      if (!unsaved || this.#closed || this.#release || !accept(unsaved)) {
        release();
        continue;
      }
      this.#key = key;
      this.#release = release;
      return unsaved;
    }
    return undefined;
  }

  /** Throws when there is no room. */
  write(unsaved: Omit<Unsaved, "at">): void {
    if (!this.#release) {
      let left = (): void => {};
      this.#release = () => left();
      void hold(this.#key).then(release => {
        left = release ?? left;
        if (this.#closed) left();
      });
    }
    try {
      localStorage.setItem(this.#key, JSON.stringify({ ...unsaved, at: Date.now() } satisfies Unsaved));
    } catch (error) {
      this.remove();
      throw error;
    }
  }

  remove(): void {
    localStorage.removeItem(this.#key);
  }

  close(): void {
    this.#closed = true;
    this.#release?.();
  }
}

/** Locks a name until the result is called; undefined when it stays locked elsewhere for `patience` ms. */
function hold(name: string, patience?: number): Promise<(() => void) | undefined> {
  // Locks exist only on HTTPS and localhost.
  if (!navigator.locks) return Promise.resolve(() => {});
  return new Promise(resolve => {
    navigator.locks
      .request(
        name,
        { signal: patience === undefined ? undefined : AbortSignal.timeout(patience) },
        () => new Promise<void>(release => resolve(release)),
      )
      .catch(() => resolve(undefined));
  });
}
