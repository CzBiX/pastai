import { createSignal } from "solid-js";
import {
  BinaryDownload,
  BinaryUpload,
  type BlobParams,
  type BlobResult,
  ChunkSize,
  type ErrorCode,
  type FileParams,
  type Hello,
  type ServerFrame,
  type UploadResult,
  Version,
} from "../protocol.gen";

export type ConnectionStatus =
  | "connecting"
  | "online"
  /** Lost; reconnects by itself. */
  | "offline"
  /** The credential is not accepted (any more). */
  | "unauthorized"
  /** This page and the daemon speak different protocol versions. */
  | "incompatible";

/** The daemon closes the connection on a larger message (maxFrame); this leaves room for the frame around it. */
const MAX_MESSAGE = 1024 * 1024 - 1024;

/** Whether a request with these parameters can be sent. */
export const fitsMessage = (params: object): boolean =>
  new TextEncoder().encode(JSON.stringify(params)).length <= MAX_MESSAGE;

/** A failed request. `disconnected`: the answer was lost, so the outcome is unknown. */
export class RequestError extends Error {
  readonly code: ErrorCode | "disconnected";
  constructor(code: ErrorCode | "disconnected", message: string) {
    super(message);
    this.code = code;
  }
}

interface Pending {
  resolve: (value: never) => void;
  reject: (error: Error) => void;
}

interface Download {
  mime: string;
  parts: Uint8Array<ArrayBuffer>[];
  left: number;
  resolve: (blob: Blob) => void;
  reject: (error: Error) => void;
}

/** The binary frames that follow the answer to a request, both ways, under its id. */
export interface Stream<T> {
  /** The answer to the request. */
  opened: Promise<T>;
  /** Dropped once the connection it was opened on is lost. */
  send: (kind: number, data: Uint8Array) => void;
  /** Stops listening. */
  close: () => void;
}

const REVOKED = 4001;
const MAX_RETRY_DELAY = 10_000;
/** A returning page gives up on a socket after this long without a sign of life. */
const PROBE_TIME = 3000;
/** The same in PROBE_TIMEs during an upload: the answer waits behind bytes in the system's buffers. */
const UPLOAD_PROBES = 5;
/** Upload bytes allowed to wait in the socket, so other messages are not stuck behind them. */
const UPLOAD_WINDOW = 4 * ChunkSize;

export function socketUrl(base: string): string {
  const url = new URL("/ws", base);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  return url.href;
}

function open(url: string, method: string, params: object): Promise<{ socket: WebSocket; hello: Hello }> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url);
    socket.binaryType = "arraybuffer";
    const timer = setTimeout(() => socket.close(), 15_000);
    socket.onopen = () =>
      socket.send(JSON.stringify({ id: 1, method, params: { protocolVersion: Version, ...params } }));
    socket.onclose = () => {
      clearTimeout(timer);
      reject(new RequestError("disconnected", "Could not connect to the daemon"));
    };
    socket.onmessage = event => {
      clearTimeout(timer);
      const frame = JSON.parse(event.data as string) as ServerFrame;
      socket.onclose = null;
      if (frame.error) {
        socket.close();
        reject(new RequestError(frame.error.code, frame.error.message));
      } else {
        resolve({ socket, hello: frame.result as Hello });
      }
    };
  });
}

/** Pairs this device; the answer holds its credential. */
export async function pair(base: string, token: string, deviceName: string): Promise<Hello> {
  const { socket, hello } = await open(socketUrl(base), "pair", { token, deviceName });
  socket.close();
  return hello;
}

/** An authenticated connection that reconnects until it is closed or refused. */
export class Connection {
  readonly status: () => ConnectionStatus;
  readonly hello: () => Hello | undefined;
  readonly #setStatus: (status: ConnectionStatus) => void;
  readonly #setHello: (hello: Hello) => void;
  readonly #url: string;
  readonly #credential: string;
  readonly #onOnline: (hello: Hello) => void;
  readonly #onEvent: (event: string, data: unknown) => void;

  #socket: WebSocket | undefined;
  #nextId = 1;
  #pending = new Map<number, Pending>();
  #downloads = new Map<number, Download>();
  #streams = new Map<number, (kind: number, data: Uint8Array) => void>();
  #retry: ReturnType<typeof setTimeout> | undefined;
  #failures = 0;
  #connecting = false;
  #closed = false;
  #uploading = 0;
  /** Bytes given to the current socket; less its bufferedAmount, those that left. */
  #written = 0;

  constructor(
    base: string,
    credential: string,
    onOnline: (hello: Hello) => void,
    onEvent: (event: string, data: unknown) => void,
  ) {
    const [status, setStatus] = createSignal<ConnectionStatus>("connecting");
    const [hello, setHello] = createSignal<Hello>();
    this.status = status;
    this.hello = hello;
    this.#setStatus = setStatus;
    this.#setHello = value => setHello(() => value);
    this.#url = socketUrl(base);
    this.#credential = credential;
    this.#onOnline = onOnline;
    this.#onEvent = onEvent;
    document.addEventListener("visibilitychange", this.#wake);
    window.addEventListener("online", this.#wake);
    void this.#connect();
  }

  close(): void {
    this.#closed = true;
    clearTimeout(this.#retry);
    document.removeEventListener("visibilitychange", this.#wake);
    window.removeEventListener("online", this.#wake);
    this.#socket?.close();
  }

  /** A phone may have slept: reconnect at once, or find out whether the socket still works. */
  readonly #wake = (): void => {
    if (document.visibilityState !== "visible" || this.#closed) return;
    const socket = this.#socket;
    if (!socket) {
      if (this.#retry !== undefined) {
        clearTimeout(this.#retry);
        void this.#connect();
      }
      return;
    }
    let left = this.#written - socket.bufferedAmount;
    let silent = 0;
    const timer = setInterval(() => {
      const now = this.#written - socket.bufferedAmount;
      silent = now > left ? 0 : silent + 1;
      left = now;
      if (silent >= (this.#uploading > 0 ? UPLOAD_PROBES : 1)) {
        clearInterval(timer);
        this.#lost(socket);
      }
    }, PROBE_TIME);
    this.request("ping").then(
      () => clearInterval(timer),
      () => clearInterval(timer),
    );
  };

  async #connect(): Promise<void> {
    if (this.#connecting || this.#closed) return;
    this.#connecting = true;
    this.#retry = undefined;
    try {
      const { socket, hello } = await open(this.#url, "auth", { credential: this.#credential });
      if (this.#closed) {
        socket.close();
        return;
      }
      this.#socket = socket;
      this.#nextId = 2;
      this.#written = 0;
      this.#failures = 0;
      socket.onmessage = event => this.#receive(event.data);
      socket.onclose = event => {
        if (event.code === REVOKED) this.#refused("unauthorized");
        this.#lost(socket);
      };
      this.#setHello(hello);
      this.#setStatus("online");
      this.#onOnline(hello);
    } catch (error) {
      const code = error instanceof RequestError ? error.code : "disconnected";
      if (code === "unauthorized") this.#refused("unauthorized");
      else if (code === "unsupported_version") this.#refused("incompatible");
      else this.#scheduleRetry();
    } finally {
      this.#connecting = false;
    }
  }

  #refused(status: ConnectionStatus): void {
    this.#closed = true;
    this.#setStatus(status);
  }

  #scheduleRetry(): void {
    if (this.#closed) return;
    this.#setStatus("offline");
    const delay = Math.min(MAX_RETRY_DELAY, 500 * 2 ** this.#failures++);
    this.#retry = setTimeout(() => void this.#connect(), delay);
  }

  #lost(socket: WebSocket): void {
    if (this.#socket !== socket) return;
    this.#socket = undefined;
    socket.onmessage = null;
    socket.close();
    const error = new RequestError("disconnected", "Connection lost");
    for (const pending of [...this.#pending.values(), ...this.#downloads.values()]) pending.reject(error);
    this.#pending.clear();
    this.#downloads.clear();
    this.#streams.clear();
    this.#scheduleRetry();
  }

  #receive(data: string | ArrayBuffer): void {
    if (typeof data !== "string") {
      this.#chunk(new Uint8Array(data));
      return;
    }
    const frame = JSON.parse(data) as ServerFrame;
    if (frame.event) {
      this.#onEvent(frame.event, frame.data);
      return;
    }
    const pending = this.#pending.get(frame.id!);
    this.#pending.delete(frame.id!);
    if (frame.error) pending?.reject(new RequestError(frame.error.code, frame.error.message));
    else pending?.resolve(frame.result as never);
  }

  #send(method: string, params: object): { id: number; result: Promise<unknown> } {
    const socket = this.#socket;
    const id = this.#nextId++;
    if (!socket) return { id, result: Promise.reject(new RequestError("disconnected", "Not connected to the daemon")) };
    const result = new Promise<never>((resolve, reject) => this.#pending.set(id, { resolve, reject }));
    const frame = JSON.stringify({ id, method, params });
    socket.send(frame);
    this.#written += frame.length;
    return { id, result };
  }

  request<T>(method: string, params: object = {}): Promise<T> {
    return this.#send(method, params).result as Promise<T>;
  }

  /** Fetches an image with a method answered by a BlobResult; its bytes follow in binary frames. */
  async download(method: "blob.get" | "files.image", params: BlobParams | FileParams): Promise<Blob> {
    const { id, result } = this.#send(method, params);
    // The first chunk can arrive before `await` goes on, so register now.
    const bytes = new Promise<Blob>((resolve, reject) => {
      this.#downloads.set(id, { mime: "", parts: [], left: Number.POSITIVE_INFINITY, resolve, reject });
    });
    bytes.catch(() => {});
    try {
      const { size, mime } = (await result) as BlobResult;
      const download = this.#downloads.get(id);
      if (download) {
        const received = download.parts.reduce((sum, part) => sum + part.length, 0);
        download.mime = mime;
        download.left = size - received;
        this.#finishDownload(id, download);
      }
      return await bytes;
    } catch (error) {
      this.#downloads.delete(id);
      throw error;
    }
  }

  /** Sends a request whose answer binary frames follow. */
  stream<T>(method: string, params: object, onFrame: (kind: number, data: Uint8Array) => void): Stream<T> {
    const socket = this.#socket;
    const { id, result } = this.#send(method, params);
    if (socket) this.#streams.set(id, onFrame);
    return {
      opened: result as Promise<T>,
      send: (kind, data) => {
        if (socket && socket === this.#socket) this.#sendBinary(socket, kind, id, data);
      },
      close: () => {
        if (socket === this.#socket) this.#streams.delete(id);
      },
    };
  }

  #sendBinary(socket: WebSocket, kind: number, id: number, data: Uint8Array): void {
    const frame = new Uint8Array(data.length + 5);
    frame[0] = kind;
    new DataView(frame.buffer).setUint32(1, id);
    frame.set(data, 5);
    socket.send(frame);
    this.#written += frame.length;
  }

  #chunk(data: Uint8Array<ArrayBuffer>): void {
    const id = new DataView(data.buffer).getUint32(1);
    if (data[0] !== BinaryDownload) {
      this.#streams.get(id)?.(data[0]!, data.subarray(5));
      return;
    }
    const download = this.#downloads.get(id);
    if (!download) return;
    const part = data.subarray(5);
    download.parts.push(part);
    download.left -= part.length;
    this.#finishDownload(id, download);
  }

  #finishDownload(id: number, download: Download): void {
    if (download.left > 0) return;
    this.#downloads.delete(id);
    download.resolve(new Blob(download.parts, { type: download.mime }));
  }

  /** Uploads an image in chunks and returns its id for `session.prompt`. */
  async upload(file: Blob): Promise<number> {
    this.#uploading++;
    try {
      return await this.#upload(file);
    } finally {
      this.#uploading--;
    }
  }

  async #upload(file: Blob): Promise<number> {
    const { uploadId } = await this.request<UploadResult>("upload.begin", { size: file.size, mime: file.type });
    const socket = this.#socket;
    for (let at = 0; at < file.size; at += ChunkSize) {
      const chunk = new Uint8Array(await file.slice(at, at + ChunkSize).arrayBuffer());
      while (socket && socket === this.#socket && socket.bufferedAmount > UPLOAD_WINDOW) {
        await new Promise(resolve => setTimeout(resolve, 20));
      }
      if (!socket || socket !== this.#socket) throw new RequestError("disconnected", "Upload interrupted");
      this.#sendBinary(socket, BinaryUpload, uploadId, chunk);
    }
    await this.request("upload.finish", { uploadId });
    return uploadId;
  }
}
