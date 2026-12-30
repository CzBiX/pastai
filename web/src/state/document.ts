import { createSignal, createStore, type Store } from "solid-js";
import { fitsMessage, RequestError } from "../lib/connection";
import type { FileContent, FileReadParams, FileWriteParams, FileWriteResult } from "../protocol.gen";
import type { Host } from "./host";
import { showToast } from "./toast";
import { type Unsaved, UnsavedStore } from "./unsaved";

/** How long typing goes on before the unsaved text is stored. */
const STORE_DELAY = 400;

export interface DocumentState {
  /** The file on disk as last read; undefined until then, and while it is gone. */
  content: FileContent | undefined;
  gone: boolean;
  /** Why it could not be read. */
  error: string | undefined;
  /** The text here differs from the one on disk. */
  unsaved: boolean;
  /** The file changed, or went, under an unsaved text. */
  conflict: boolean;
  saving: boolean;
}

/** Documents whose unsaved text exists only in memory. */
const unstored = new Set<FileDocument>();
const pending = new Set<FileDocument>();

function storePending(): void {
  for (const document of pending) document.store();
}
window.addEventListener("pagehide", storePending);
document.addEventListener("visibilitychange", () => document.visibilityState === "hidden" && storePending());
window.addEventListener("beforeunload", event => {
  storePending();
  if (unstored.size > 0) event.preventDefault();
});

/** A file open in a tab: what is on disk, and the text being edited. */
export class FileDocument {
  readonly host: Host;
  /** Absolute. */
  readonly path: string;
  readonly state: Store<DocumentState>;
  /** The editor of a tab that is not on screen, as it was left. */
  parked: unknown;
  /** The line to scroll to, until the editor did. */
  readonly line: () => number | undefined;
  readonly goTo: (line: number | undefined) => void;
  /** Counts how often another stored text took the place of the one shown. */
  readonly replaced: () => number;
  readonly #setReplaced: (next: (count: number) => number) => void;
  readonly #cwd: string;
  readonly #store: UnsavedStore;
  readonly #setState: (change: Partial<DocumentState>) => void;
  /** Plain copy: a store shows a write only after the next flush. */
  readonly #now: DocumentState;
  /** The unsaved text. */
  #text: (() => string) | undefined;
  /** The unsaved text as it was stored, until it is edited. */
  #untouched: (() => string) | undefined;
  /** What the unsaved text is based on. */
  #revision = "";
  #crlf = false;
  #timer: number | undefined;
  /** Counts writes: a read that was on its way meanwhile is out of date. */
  #writes = 0;
  #disposed = false;

  constructor(host: Host, cwd: string, path: string) {
    this.host = host;
    this.path = path;
    this.#cwd = cwd;
    this.#store = new UnsavedStore(`pastai.file.${host.id}.${path}`);
    const stored = this.#store.peek();
    if (stored) this.#take(stored);
    this.#now = {
      content: undefined,
      gone: false,
      error: undefined,
      unsaved: stored !== undefined,
      conflict: false,
      saving: false,
    };
    const [state, setState] = createStore<DocumentState>({ ...this.#now });
    this.state = state;
    const [replaced, setReplaced] = createSignal(0);
    this.replaced = replaced;
    this.#setReplaced = setReplaced;
    const [line, setLine] = createSignal<number>();
    this.line = line;
    this.goTo = value => setLine(value);
    this.#setState = change => {
      Object.assign(this.#now, change);
      setState(draft => void Object.assign(draft, change));
    };
    if (stored) void this.#adopt();
  }

  /** Goes on with a stored text. */
  #take(stored: Unsaved): void {
    this.#text = () => stored.text;
    this.#untouched = this.#text;
    this.#revision = stored.revision;
    this.#crlf = stored.crlf;
  }

  /** Makes the stored text that is shown this document's own, or lets go of it when another window has it. */
  async #adopt(): Promise<void> {
    const shown = this.#untouched!;
    // Once this text was edited, saved or given up, another one must stay where it is.
    const stored = await this.#store.adopt(({ text }) => this.#text === shown || text === shown());
    if (this.#disposed) return;
    if (this.#text !== shown) {
      // Saved or given up meanwhile. An edit is kept, in the place of what it began with.
      if (stored && !this.#text) this.#store.remove();
      else if (stored) this.store();
    } else if (!stored) this.#clean();
    else if (stored.text !== shown()) {
      this.#take(stored);
      this.#setState({
        conflict: this.#now.gone || (!!this.#now.content && this.#revision !== this.#now.content.revision),
      });
      this.#setReplaced(count => count + 1);
    }
  }

  /** The text to edit: the unsaved one, or that on disk. */
  text(): string {
    return this.#text?.() ?? this.#now.content?.text ?? "";
  }

  /** Whether the text to edit is known. */
  get ready(): boolean {
    return this.#text !== undefined || this.#now.content?.kind === "text";
  }

  /** Takes the text of the editor, which is only read when needed. Returns whether it has to be saved. */
  edited(length: number, text: () => string): boolean {
    const saved = this.#now.gone ? undefined : this.#now.content?.text;
    if (saved !== undefined && saved.length === length && saved === text()) {
      this.#clean();
      return false;
    }
    if (!this.#text && this.#now.content) this.#basedOn(this.#now.content);
    this.#text = text;
    if (!this.#now.unsaved) this.#setState({ unsaved: true });
    pending.add(this);
    this.#timer ??= window.setTimeout(() => this.store(), STORE_DELAY);
    return true;
  }

  #basedOn({ revision, crlf }: FileContent): void {
    this.#revision = revision ?? "";
    this.#crlf = crlf === true;
  }

  /** Keeps the unsaved text in this browser. */
  store(): void {
    clearTimeout(this.#timer);
    this.#timer = undefined;
    pending.delete(this);
    if (!this.#text) return;
    try {
      this.#store.write({ revision: this.#revision, crlf: this.#crlf, text: this.#text() });
      unstored.delete(this);
    } catch {
      // No room: the page asks before it is closed.
      unstored.add(this);
    }
  }

  /** Nothing is unsaved any more. */
  #clean(): void {
    clearTimeout(this.#timer);
    this.#timer = undefined;
    pending.delete(this);
    unstored.delete(this);
    this.#store.remove();
    this.#text = undefined;
    if (this.#now.content) this.#basedOn(this.#now.content);
    if (this.#now.unsaved || this.#now.conflict) this.#setState({ unsaved: false, conflict: false });
  }

  /** Reads the file again; an unsaved text stays. */
  async load(): Promise<void> {
    const writes = this.#writes;
    const isCurrent = () => writes === this.#writes && !this.#now.saving && !this.#disposed;
    const params: FileReadParams = { cwd: this.#cwd, path: this.path, known: this.#now.content?.revision };
    try {
      const next = await this.host.request<FileContent>("files.read", params);
      if (isCurrent()) this.#loaded(next);
    } catch (error) {
      if (!isCurrent() || !(error instanceof RequestError) || error.code === "disconnected") return;
      if (error.code === "not_found")
        this.#setState({ content: undefined, gone: true, error: undefined, conflict: this.#text !== undefined });
      else this.#setState({ content: undefined, gone: false, error: error.message });
    }
  }

  #loaded(next: FileContent): void {
    let content = this.#now.content!;
    if (!next.unchanged) content = { ...next, text: next.text ?? "" };
    else if (content.readOnly !== next.readOnly) content = { ...content, readOnly: next.readOnly };
    this.#setState({ content, gone: false, error: undefined });
    if (!this.#text) {
      this.#basedOn(content);
      return;
    }
    const isText = content.kind === "text";
    // Also when a save arrived whose answer was lost.
    if (isText && this.#text() === content.text) this.#clean();
    else this.#setState({ conflict: content.revision !== this.#revision });
  }

  /** Writes the unsaved text; `overwrite` does so whatever the file has become. True when it is on disk. */
  async save(overwrite = false): Promise<boolean> {
    if (this.#now.saving) return false;
    if (!this.#text) return true;
    const text = this.#text();
    const params: FileWriteParams = {
      cwd: this.#cwd,
      path: this.path,
      text,
      revision: this.#revision,
      crlf: this.#crlf,
      overwrite,
    };
    if (!fitsMessage(params)) {
      showToast("error", "The file has become too large to save from here");
      return false;
    }
    this.#writes++;
    this.#setState({ saving: true });
    try {
      const { revision, size } = await this.host.request<FileWriteResult>("files.write", params);
      const content: FileContent = { kind: "text", text, revision, size, crlf: this.#crlf };
      this.#setState({ content, gone: false, error: undefined, conflict: false, saving: false });
      this.#revision = revision;
      if (this.#text?.() === text) this.#clean();
      // Typing went on meanwhile.
      else this.store();
      this.host.changes.announce(this.#cwd, true);
      return true;
    } catch (error) {
      this.#setState({ saving: false });
      const code = error instanceof RequestError ? error.code : undefined;
      if (code === "file_changed") {
        this.#setState({ conflict: true });
        void this.load();
      } else if (code === "disconnected") {
        showToast("warning", "Connection lost; the file may or may not have been saved.");
      } else showToast("error", (error as Error).message);
      return false;
    }
  }

  /** Gives up the unsaved text for what is on disk. */
  revert(): void {
    this.#clean();
    void this.load();
  }

  dispose(): void {
    this.#clean();
    this.#store.close();
    this.#disposed = true;
  }
}
