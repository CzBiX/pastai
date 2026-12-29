import { createStore, type Store } from "solid-js";
import type { Terminal, TerminalCloseResult, TerminalList } from "../protocol.gen";

export interface TerminalSize {
  cols: number;
  rows: number;
}

interface TerminalsState {
  /** False until the first list arrived. */
  loaded: boolean;
  /** By id, the oldest first. */
  terminals: Record<string, Terminal>;
}

/** A guess for the first terminal; the next ones start in the size of the last one shown. */
let likelySize: TerminalSize = { cols: 80, rows: 24 };
export function rememberSize(size: TerminalSize): void {
  likelySize = size;
}

/** The terminals of a daemon. */
export class Terminals {
  readonly list: Store<TerminalsState>;
  readonly #setList: (change: (list: TerminalsState) => void) => void;
  readonly #request: <T>(method: string, params?: object) => Promise<T>;
  /** Being closed from here: their tabs go once that is confirmed. */
  readonly #closing = new Set<string>();

  constructor(request: <T>(method: string, params?: object) => Promise<T>) {
    this.#request = request;
    const [list, setList] = createStore<TerminalsState>({ loaded: false, terminals: {} });
    this.list = list;
    this.#setList = change =>
      setList(draft => {
        change(draft);
      });
  }

  replace({ terminals }: TerminalList): void {
    this.#setList(list => {
      list.loaded = true;
      const kept = new Set(terminals.map(terminal => terminal.id));
      for (const id of Object.keys(list.terminals)) if (!kept.has(id)) delete list.terminals[id];
      for (const terminal of terminals) {
        const known = list.terminals[terminal.id];
        // Only what changed: every title of any terminal sends the whole list.
        if (known) Object.assign(known, terminal);
        else list.terminals[terminal.id] = terminal;
      }
    });
  }

  find(id: string): Terminal | undefined {
    return this.list.terminals[id];
  }

  /** Whether the daemon does not know a terminal, or no more. */
  isGone(id: string): boolean {
    return this.list.loaded && !this.list.terminals[id] && !this.#closing.has(id);
  }

  create(cwd: string): Promise<Terminal> {
    return this.#request<Terminal>("terminal.create", { cwd, ...likelySize });
  }

  /** Runs `omp commit` in the repository of a directory, or finds the terminal in which it runs already. */
  commit(cwd: string): Promise<Terminal> {
    return this.#request<Terminal>("git.commit", { cwd, ...likelySize });
  }

  /** Opens a session in omp's terminal UI. */
  openSession(sessionId: string): Promise<Terminal> {
    return this.#request<Terminal>("session.openTerminal", { sessionId, ...likelySize });
  }

  /** Ends a terminal. Unless forced, resolves to the name of the program that would end with it, and does nothing. */
  async close(id: string, force: boolean): Promise<string | undefined> {
    this.#closing.add(id);
    try {
      const { running } = await this.#request<TerminalCloseResult>("terminal.close", { terminalId: id, force });
      return running;
    } finally {
      this.#closing.delete(id);
    }
  }
}
