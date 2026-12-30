import { createSignal, createStore, flush, type Store, untrack } from "solid-js";
import { Connection, fitsMessage, RequestError } from "../lib/connection";
import type {
  Hello,
  HostTitle,
  Page,
  PromptResult,
  SessionEvent,
  SessionImage,
  SessionList,
  SessionListChange,
  SessionParams,
  SessionState,
  SessionSummary,
  ShellView,
  Snapshot,
  SubscribeResult,
  TabList,
  TerminalList,
  Workspace,
} from "../protocol.gen";
import { AccountUsage } from "./account-usage";
import { ChangeFeed } from "./change-feed";
import { FileDocument } from "./document";
import { hasArrived, holdUnsent, loadUnsent, storeUnsent, type Unsent, whenAbandoned } from "./outbox";
import {
  applyEvent,
  applySnapshot,
  asksUser,
  emptySession,
  isBusy,
  prependPage,
  type SessionData,
  turnEnded,
} from "./session-data";
import { TabSync } from "./tab-sync";
import { Terminals } from "./terminals";
import { showToast } from "./toast";

/** A paired daemon as stored in this browser. */
export interface HostRecord {
  id: string;
  /** What it was called last, for when it is out of reach. */
  name: string;
  url: string;
  credential: string;
}

export interface HostList {
  /** False until the first list arrived. */
  loaded: boolean;
  workspaces: Workspace[];
  sessions: Record<string, SessionSummary>;
}

/** One daemon: its connection, session list and the sessions open here. */
export class Host {
  readonly id: string;
  readonly record: HostRecord;
  readonly connection: Connection;
  /** What the user calls it, or else the name of the computer. */
  readonly name: () => string;
  /** The name given by the user, if any. */
  readonly title: () => string;
  readonly list: Store<HostList>;
  readonly usage = new AccountUsage(() => this.request("usage.limits"));
  /** Tells when an agent may have changed files. */
  readonly changes = new ChangeFeed();
  readonly terminals = new Terminals((method, params) => this.request(method, params));
  readonly tabs: TabSync;
  readonly #setName: (name: string) => void;
  readonly #setTitle: (title: string) => void;
  readonly #setList: (change: (list: HostList) => void) => void;
  readonly #sessions = new Map<string, Session>();
  /** Files open here, by absolute path. */
  readonly #documents = new Map<string, FileDocument>();
  /** Released while sending: dropped once that ended, unless opened again. */
  readonly #released = new Set<string>();
  readonly #onMoved: (from: Session, event: SessionEvent) => void;
  /** A turn ended, or waits for the user. */
  readonly #onAttention: (host: Host, session: SessionSummary) => void;
  readonly #onRenamed: (host: Host) => void;

  constructor(
    record: HostRecord,
    onMoved: (from: Session, event: SessionEvent) => void,
    onAttention: (host: Host, session: SessionSummary) => void,
    onRenamed: (host: Host) => void,
    /** Tabs were opened or closed, maybe on another device. */
    onTabs: (host: Host, list: TabList) => void,
  ) {
    this.id = record.id;
    this.record = record;
    this.#onMoved = onMoved;
    this.#onAttention = onAttention;
    this.#onRenamed = onRenamed;
    this.tabs = new TabSync(
      record.id,
      (method, params) => this.request(method, params),
      list => onTabs(this, list),
    );
    const [name, setName] = createSignal(record.name);
    const [title, setTitle] = createSignal("");
    this.name = name;
    this.title = title;
    this.#setName = setName;
    this.#setTitle = setTitle;
    const [list, setList] = createStore<HostList>({ loaded: false, workspaces: [], sessions: {} });
    this.list = list;
    this.#setList = change =>
      setList(draft => {
        change(draft);
      });
    this.connection = new Connection(
      record.url,
      record.credential,
      hello => this.#online(hello),
      (event, data) => this.#event(event, data),
    );
  }

  request<T>(method: string, params?: object): Promise<T> {
    return this.connection.request<T>(method, params);
  }

  /** The live state of a session. It stays subscribed until `release`. */
  session(id: string): Session {
    this.#released.delete(id);
    let session = this.#sessions.get(id);
    if (!session) {
      session = new Session(this, id);
      this.#sessions.set(id, session);
      if (this.connection.status() === "online") void session.subscribe();
    }
    return session;
  }

  /** The live state of a session if it is open here. */
  opened(id: string): Session | undefined {
    return this.#sessions.get(id);
  }

  /** Whether closing a session would lose unsent input: images, or the text of one that no list shows. */
  losesInput(id: string): boolean {
    if (this.#sessions.get(id)?.attachments().length) return true;
    return !this.list.sessions[id] && localStorage.getItem(draftKey(this.id, id)) !== null;
  }

  release(id: string): void {
    const session = this.#sessions.get(id);
    if (!session) return;
    if (session.inFlight) {
      this.#released.add(id);
      void session.inFlight.then(() => {
        if (this.#released.has(id)) this.release(id);
      });
      return;
    }
    this.#released.delete(id);
    this.#sessions.delete(id);
    session.dispose();
    this.request("session.unsubscribe", { sessionId: id }).catch(() => {});
  }

  /** An open file. It stays in memory until `closeDocument`. */
  document(cwd: string, path: string): FileDocument {
    let document = this.#documents.get(path);
    if (!document) {
      document = new FileDocument(this, cwd, path);
      this.#documents.set(path, document);
    }
    return document;
  }

  /** Forgets an open file and what was not saved of it. */
  closeDocument(path: string): void {
    this.#documents.get(path)?.dispose();
    this.#documents.delete(path);
  }

  /** Starts a new session in a directory and returns its id. */
  async create(cwd: string): Promise<string> {
    return (await this.request<SessionParams>("session.create", { cwd })).sessionId;
  }

  /** Names this host on every device; an empty title goes back to the name of the computer. */
  async rename(title: string): Promise<void> {
    await this.request("host.rename", { title } satisfies HostTitle);
  }

  #titled(title: string, computer: string): void {
    this.#setTitle(title);
    const name = title || computer;
    if (name === this.record.name) return;
    this.record.name = name;
    this.#setName(name);
    this.#onRenamed(this);
  }

  close(): void {
    this.tabs.stop();
    this.connection.close();
    for (const session of this.#sessions.values()) session.dispose();
    this.#sessions.clear();
    this.#documents.clear();
  }

  #online(hello: Hello): void {
    this.#titled(hello.hostTitle ?? "", hello.hostName);
    this.tabs.stop();
    const listed = this.request<SessionList>("sessions.watch").then(
      ({ workspaces, sessions }) =>
        this.#setList(list => {
          // Turns may have ended or asked while the connection was down. The first list is no news.
          if (list.loaded) this.#reportAttention(list, sessions);
          list.loaded = true;
          list.workspaces = workspaces;
          list.sessions = Object.fromEntries(sessions.map(session => [session.id, session]));
        }),
      () => {},
    );
    // Whether closing a session loses its draft depends on the list. An older daemon refuses.
    listed.then(() => this.tabs.load()).catch(() => {});
    this.request<TerminalList>("terminals.watch").then(
      list => this.terminals.replace(list),
      () => {},
    );
    for (const session of this.#sessions.values()) void session.subscribe();
  }

  /** Compares new summaries with the list they are about to change. */
  #reportAttention(list: HostList, sessions: SessionSummary[]): void {
    for (const session of sessions) {
      // A new session is listed with its first message, perhaps only once that turn ended.
      const before = list.sessions[session.id] ?? { status: "idle", modifiedAt: 0 };
      if (turnEnded(before, session) || asksUser(before, session)) this.#onAttention(this, session);
    }
  }

  #event(event: string, data: unknown): void {
    if (event === "sessions") {
      const change = data as SessionListChange;
      this.#setList(list => {
        if (change.workspaces) list.workspaces = change.workspaces;
        this.#reportAttention(list, change.upserts ?? []);
        for (const session of change.upserts ?? []) {
          const before = list.sessions[session.id];
          if (!isBusy(session) && (!before || isBusy(before) || session.modifiedAt > before.modifiedAt))
            this.changes.announce(session.cwd);
          list.sessions[session.id] = session;
        }
        for (const id of change.removed ?? []) delete list.sessions[id];
      });
    } else if (event === "host") {
      this.#titled((data as HostTitle).title, untrack(this.connection.hello)!.hostName);
    } else if (event === "tabs") {
      this.tabs.changed(data as TabList);
    } else if (event === "terminals") {
      const list = data as TerminalList;
      const committed = list.terminals.filter(
        ({ id, commit, exit }) => commit && exit && !untrack(() => this.terminals.find(id)?.exit),
      );
      this.terminals.replace(list);
      for (const { cwd } of committed) this.changes.announce(cwd, true);
    } else if (event === "session") {
      const change = data as SessionEvent;
      const session = this.#sessions.get(change.sessionId);
      // Messages end with the results of tools; subagents report while they work.
      if (session && ["tool_end", "items", "agents"].includes(change.type))
        this.changes.announce(session.data.state.cwd);
      if (session?.apply(change) && change.type === "moved") this.#onMoved(session, change);
    }
  }
}

/** An image chosen for the next message; uploaded when the message is sent. */
export interface Attachment {
  file: Blob;
  name: string;
  /** Object URL for the preview. */
  url: string;
}

/** A message being sent: how many of its images are uploaded. */
export interface Sending {
  uploaded: number;
  images: number;
}

/** What is open of the work beside the agent: the subagents, one of them, or the background tasks and services. */
export type WorkPanel = { kind: "agents"; agentId?: string } | { kind: "jobs" };

const draftKey = (hostId: string, sessionId: string) => `pastai.draft.${hostId}.${sessionId}`;
const unsentKey = (hostId: string, sessionId: string) => `pastai.unsent.${hostId}.${sessionId}`;

export class Session {
  readonly host: Host;
  readonly id: string;
  readonly data: Store<SessionData>;
  /** Why the session could not be opened. */
  readonly error: () => RequestError | undefined;
  readonly draft: () => string;
  readonly attachments: () => Attachment[];
  readonly setAttachments: (attachments: Attachment[]) => void;
  /** Set while a message is on its way; the next one has to wait, so they arrive in order. */
  readonly sending: () => Sending | undefined;
  /** Why the draft, a command, needs omp's terminal UI. */
  readonly terminalOnly: () => string | undefined;
  readonly loadingMore: () => boolean;
  readonly panel: () => WorkPanel | undefined;
  readonly showPanel: (panel: WorkPanel | undefined) => void;
  /** Set until the composer took the focus it is asked to take. */
  readonly focusWanted: () => boolean;
  readonly wantFocus: (wanted: boolean) => void;
  readonly #setData: (change: (data: SessionData) => void) => void;
  readonly #setError: (error: RequestError | undefined) => void;
  readonly #setDraft: (draft: string) => void;
  readonly #setSending: (sending: Sending | undefined) => void;
  readonly #setTerminalOnly: (reason: string | undefined) => void;
  readonly #setLoadingMore: (loading: boolean) => void;
  /** The image to scroll to, until the conversation did. */
  readonly target: () => SessionImage | undefined;
  readonly goTo: (image: SessionImage | undefined) => void;
  /** Plain copies: a signal shows a write only after the next flush. */
  #cursorLost = false;
  /** Older messages on their way; never rejects. */
  #loading: Promise<void> | undefined;
  #subscribing = 0;
  #disposed = false;
  #checkedUnsent = false;
  /** The send going on; never rejects. */
  inFlight: Promise<unknown> | undefined;
  /** Commands of bash calls as last loaded, by tool call; `version` tells how far the call was. */
  readonly commands = new Map<string, { version: string; view: ShellView }>();
  readonly #images = new Map<string, Promise<string>>();

  constructor(host: Host, id: string) {
    this.host = host;
    this.id = id;
    const [data, setData] = createStore<SessionData>(emptySession());
    this.data = data;
    this.#setData = change =>
      setData(draft => {
        change(draft);
      });
    const [error, setError] = createSignal<RequestError>();
    this.error = error;
    this.#setError = value => setError(() => value);
    const [draft, setDraft] = createSignal(localStorage.getItem(draftKey(host.id, id)) ?? "");
    this.draft = draft;
    this.#setDraft = value => setDraft(value);
    const [attachments, setAttachments] = createSignal<Attachment[]>([]);
    this.attachments = attachments;
    this.setAttachments = value => setAttachments(value);
    const [sending, setSending] = createSignal<Sending>();
    this.sending = sending;
    this.#setSending = value => setSending(value);
    const [terminalOnly, setTerminalOnly] = createSignal<string>();
    this.terminalOnly = terminalOnly;
    this.#setTerminalOnly = value => setTerminalOnly(value);
    const [loadingMore, setLoadingMore] = createSignal(false);
    this.loadingMore = loadingMore;
    this.#setLoadingMore = value => setLoadingMore(value);
    const [target, setTarget] = createSignal<SessionImage>();
    this.target = target;
    this.goTo = value => setTarget(() => value);
    const [panel, setPanel] = createSignal<WorkPanel>();
    this.panel = panel;
    this.showPanel = value => setPanel(value);
    const [focusWanted, setFocusWanted] = createSignal(false);
    this.focusWanted = focusWanted;
    this.wantFocus = value => setFocusWanted(value);
  }

  /** Calls `session.<method>` of this session. */
  call<T = void>(method: string, params: object = {}): Promise<T> {
    return this.host.request<T>(`session.${method}`, { sessionId: this.id, ...params });
  }

  /** Text of the composer; survives a reload. */
  setDraft(text: string): void {
    const key = draftKey(this.host.id, this.id);
    if (text) localStorage.setItem(key, text);
    else localStorage.removeItem(key);
    this.#setDraft(text);
    this.#setTerminalOnly(undefined);
  }

  /** Adds a text at the end of the draft. */
  append(text: string): void {
    const draft = this.draft().trimEnd();
    this.setDraft(draft ? `${draft}\n\n${text}` : text);
  }

  /** Puts text and images in front of the draft, which may have grown meanwhile. */
  prepend(texts: string[], attachments: Attachment[] = []): void {
    this.setDraft([...texts, this.draft()].filter(text => text.trim()).join("\n\n"));
    if (attachments.length > 0) this.setAttachments([...attachments, ...this.attachments()]);
  }

  /**
   * Sends the draft and its images; what fails comes back. Resolves to the session a command opened.
   * `columns` is how wide the output of a shell command can be.
   */
  async send(followUp: boolean, columns?: number): Promise<string | undefined> {
    if (this.inFlight) return undefined;
    const sending = this.#send(followUp, columns);
    this.inFlight = sending;
    holdUnsent(unsentKey(this.host.id, this.id), sending);
    const sessionId = await sending;
    this.inFlight = undefined;
    return sessionId;
  }

  async #send(followUp: boolean, columns?: number): Promise<string | undefined> {
    const key = unsentKey(this.host.id, this.id);
    const text = this.draft();
    if (!fitsMessage({ text })) {
      showToast("error", "The message is too long to send. Shorten it, or name a file instead of its content.");
      return undefined;
    }
    const attachments = this.attachments();
    const unsent: Unsent = { text, images: attachments.length, after: this.data.items.at(-1)?.id, prompted: false };
    storeUnsent(key, unsent);
    this.setDraft("");
    this.setAttachments([]);
    const uploads: number[] = [];
    try {
      this.#setSending({ uploaded: 0, images: attachments.length });
      for (const { file } of attachments) {
        uploads.push(await this.host.connection.upload(file));
        this.#setSending({ uploaded: uploads.length, images: attachments.length });
      }
      unsent.prompted = true;
      storeUnsent(key, unsent);
      const { sessionId } = await this.call<PromptResult>("prompt", { text, uploads, followUp, columns });
      for (const { url } of attachments) URL.revokeObjectURL(url);
      return sessionId;
    } catch (error) {
      this.prepend([text], attachments);
      const code = error instanceof RequestError ? error.code : undefined;
      if (code === "disconnected") {
        showToast(
          "warning",
          unsent.prompted
            ? "Connection lost; the message may or may not have been sent. Check the conversation before sending it again."
            : "Image upload interrupted; the message was not sent.",
        );
      } else {
        for (const uploadId of uploads) this.host.request("upload.drop", { uploadId }).catch(() => {});
        // These have their own banner.
        if (code === "terminal_only") this.#setTerminalOnly((error as Error).message);
        else if (code !== "model_unavailable") showToast("error", (error as Error).message);
      }
      return undefined;
    } finally {
      localStorage.removeItem(key);
      this.#setSending(undefined);
    }
  }

  /** Brings back a message whose page was closed before the daemon confirmed it. */
  #recoverUnsent(snapshot: Snapshot): void {
    if (this.#checkedUnsent) return;
    this.#checkedUnsent = true;
    const key = unsentKey(this.host.id, this.id);
    if (localStorage.getItem(key) === null) return;
    whenAbandoned(key, () => {
      const unsent = loadUnsent(key);
      if (!unsent || this.inFlight) return;
      if (!hasArrived(unsent, snapshot)) {
        this.prepend([unsent.text]);
        const outcome = unsent.prompted
          ? "Your last message may or may not have been sent, so it is back in the input box. Check the conversation before sending it again."
          : "Your last message was not sent. It is back in the input box.";
        showToast("warning", unsent.images > 0 ? `${outcome} Add its images again.` : outcome);
      }
      localStorage.removeItem(key);
    });
  }

  async subscribe(): Promise<void> {
    const attempt = ++this.#subscribing;
    const { cursor } = this.data;
    try {
      const { snapshot } = await this.call<SubscribeResult>("subscribe", {
        cursor: cursor && !this.#cursorLost ? { epoch: cursor.epoch, seq: cursor.seq } : undefined,
      });
      if (attempt !== this.#subscribing || this.#disposed) return;
      this.#setError(undefined);
      if (snapshot) {
        this.#cursorLost = false;
        this.#recoverUnsent(snapshot);
        this.#predictAfter(snapshot.state);
        this.#setData(data => applySnapshot(data, snapshot));
      }
    } catch (error) {
      if (attempt !== this.#subscribing || this.#disposed) return;
      if (error instanceof RequestError && error.code !== "disconnected") this.#setError(error);
    }
  }

  /** Asks for the likely next message when a turn just ended and nothing is typed. It costs a request to the model. */
  #predictAfter(state: SessionState): void {
    if (state.subagent || !isBusy(this.data.state) || state.status !== "idle") return;
    if (this.draft() === "" && this.attachments().length === 0) this.call("predict").catch(() => {});
  }

  /** Applies an event; false when it was dropped because a new snapshot is on its way. */
  apply(event: SessionEvent): boolean {
    if (this.#cursorLost) return false;
    if (event.type === "notice" && event.notice) showToast(event.notice.level, event.notice.text, event.notice.url);
    if (event.type === "editor_text") this.setDraft(event.text ?? "");
    if (event.type === "state" && event.state) this.#predictAfter(event.state);
    this.#setData(data => {
      if (!applyEvent(data, event)) this.#cursorLost = true;
    });
    if (this.#cursorLost) void this.subscribe();
    return true;
  }

  /** Loads the page before the oldest item. */
  async loadMore(): Promise<void> {
    if (this.#loading) return;
    try {
      await this.#load();
    } catch (error) {
      if (!(error instanceof RequestError && error.code === "disconnected"))
        showToast("error", (error as Error).message);
    }
  }

  /** Loads what is missing back to an item, if it is older than what is here. */
  async loadBackTo(itemId: string): Promise<void> {
    for (;;) {
      // The store shows the last page only then, which can also start loading the next one.
      flush();
      if (this.data.items.some(({ id }) => id === itemId)) return;
      if (!this.#loading) break;
      await this.#loading;
    }
    await this.#load(itemId);
    flush();
  }

  /** Loads the page before the oldest item, or all from the item `from` on. */
  #load(from?: string): Promise<void> {
    const before = this.data.items[0]?.id;
    if (!this.data.hasMore || !before) return Promise.resolve();
    this.#setLoadingMore(true);
    const loading = this.call<Page>("history", { before, from })
      .then(page =>
        this.#setData(data => {
          if (data.items[0]?.id === before) prependPage(data, page);
        }),
      )
      .finally(() => {
        this.#loading = undefined;
        this.#setLoadingMore(false);
      });
    this.#loading = loading.catch(() => {});
    return loading;
  }

  /** Object URL of an image block (`ref`) or of an image file a form shows (`path`). */
  image(source: { ref: string } | { path: string }): Promise<string> {
    const key = "ref" in source ? `ref:${source.ref}` : `path:${source.path}`;
    let url = this.#images.get(key);
    if (!url) {
      url = this.host.connection
        .download("blob.get", { sessionId: this.id, ...source })
        .then(blob => URL.createObjectURL(blob));
      this.#images.set(key, url);
      url.catch(() => this.#images.delete(key));
    }
    return url;
  }

  dispose(): void {
    this.#disposed = true;
    for (const image of this.#images.values())
      image.then(
        url => URL.revokeObjectURL(url),
        () => {},
      );
    for (const attachment of this.attachments()) URL.revokeObjectURL(attachment.url);
  }
}
