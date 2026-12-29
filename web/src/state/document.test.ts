import { flush } from "solid-js";
import { beforeEach, expect, test, vi } from "vitest";
import { RequestError } from "../lib/connection";
import type { FileContent, FileReadParams, FileWriteParams } from "../protocol.gen";
import { ChangeFeed } from "./change-feed";
import { FileDocument } from "./document";
import type { Host } from "./host";

/** A daemon with one file, whose revision is its text. */
class Disk {
  text: string | undefined = "one\n";
  kind: FileContent["kind"] = "text";
  /** Runs after the next write, before its answer. */
  afterWrite: (() => void) | undefined;

  open(): FileDocument {
    const request = (method: string, params: FileReadParams & FileWriteParams): Promise<unknown> =>
      Promise.resolve().then(() => (method === "files.write" ? this.#write(params) : this.#read(params)));
    return new FileDocument({ id: "h", request, changes: new ChangeFeed() } as unknown as Host, "/w", "/w/a");
  }

  #read({ known }: FileReadParams): FileContent {
    if (this.text === undefined) throw new RequestError("not_found", "gone");
    const content: FileContent = { kind: this.kind, size: this.text.length, revision: this.text };
    return known === this.text ? { ...content, unchanged: true } : { ...content, text: this.text };
  }

  #write({ text, revision, overwrite }: FileWriteParams) {
    if (!overwrite && revision !== this.text) throw new RequestError("file_changed", "changed");
    this.text = text;
    this.afterWrite?.();
    return { revision: text, size: text.length };
  }
}

const type = (document: FileDocument, text: string) => {
  document.edited(text.length, () => text);
  flush();
};
const show = ({ state }: FileDocument) => {
  flush();
  return [state.unsaved && "unsaved", state.conflict && "conflict", state.gone && "gone"].filter(Boolean).join(" ");
};
const settled = () => new Promise(resolve => setTimeout(resolve));
const load = async (document: FileDocument) => {
  await document.load();
  flush();
};

/** Locks as browsers have them: windows wait for each other, and one that goes lets go of its own. */
class Locks {
  readonly held = new Set<string>();

  async request(name: string, { signal }: { signal?: AbortSignal }, run: () => Promise<void>): Promise<void> {
    while (this.held.has(name)) {
      if (signal?.aborted) throw new Error("aborted");
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    this.held.add(name);
    await run();
    this.held.delete(name);
  }
}

let disk: Disk;
let locks: Locks;
beforeEach(() => {
  localStorage.clear();
  locks = new Locks();
  vi.stubGlobal("navigator", { locks });
  disk = new Disk();
});

test("an edit is unsaved until it is saved or taken back", async () => {
  const document = disk.open();
  await load(document);
  type(document, "two\n");
  expect(show(document)).toBe("unsaved");
  type(document, "one\n");
  expect(show(document)).toBe("");
  type(document, "two\n");
  expect(await document.save()).toBe(true);
  expect([disk.text, show(document)]).toEqual(["two\n", ""]);
});

test("an unsaved text survives the page, and notices what happened to the file meanwhile", async () => {
  const before = disk.open();
  await load(before);
  type(before, "mine\n");
  before.store();
  await settled();
  locks.held.clear();
  const same = disk.open();
  await load(same);
  expect([same.text(), show(same)]).toEqual(["mine\n", "unsaved"]);
  await settled();
  locks.held.clear();
  disk.text = "theirs\n";
  const changed = disk.open();
  await load(changed);
  expect([changed.text(), show(changed)]).toEqual(["mine\n", "unsaved conflict"]);
  disk.text = undefined;
  await load(changed);
  expect(show(changed)).toBe("unsaved conflict gone");
});

test("a conflict ends with either text", async () => {
  for (const overwrite of [true, false]) {
    localStorage.clear();
    disk.text = "one\n";
    const document = disk.open();
    await load(document);
    type(document, "mine\n");
    disk.text = "theirs\n";
    expect(await document.save()).toBe(false);
    await vi.waitFor(() => expect(document.state.content?.text).toBe("theirs\n"));
    expect([disk.text, show(document)]).toEqual(["theirs\n", "unsaved conflict"]);
    if (overwrite) await document.save(true);
    else document.revert();
    const kept = overwrite ? "mine\n" : "theirs\n";
    expect([disk.text, document.text(), show(document)]).toEqual([kept, kept, ""]);
  }
});

test("typing during a save stays unsaved", async () => {
  const document = disk.open();
  await load(document);
  type(document, "a");
  disk.afterWrite = () => type(document, "ab");
  await document.save();
  expect([disk.text, document.text(), show(document)]).toEqual(["a", "ab", "unsaved"]);
  disk.afterWrite = undefined;
  expect(await document.save()).toBe(true);
  expect([disk.text, show(document)]).toEqual(["ab", ""]);
});

test("a save whose answer was lost is found on the disk", async () => {
  const document = disk.open();
  await load(document);
  type(document, "mine\n");
  disk.afterWrite = () => {
    throw new RequestError("disconnected", "lost");
  };
  expect(await document.save()).toBe(false);
  expect(show(document)).toBe("unsaved");
  await load(document);
  expect(show(document)).toBe("");
});

test("windows with the same file leave each other's unsaved text alone", async () => {
  const [a, b] = [disk.open(), disk.open()];
  await Promise.all([load(a), load(b)]);
  type(a, "from a\n");
  a.store();
  b.dispose();
  const c = disk.open();
  await load(c);
  type(c, "from c\n");
  c.store();
  await settled();
  // The browser goes; both texts are still there, the later one first.
  locks.held.clear();
  const texts = [];
  for (let count = 0; count < 2; count++) {
    const document = disk.open();
    await load(document);
    await settled();
    texts.push(document.text());
    document.revert();
    document.dispose();
    await settled();
  }
  expect(texts.toSorted()).toEqual(["from a\n", "from c\n"]);
  expect(localStorage).toHaveLength(0);
});

test("a window does not take over what is being edited in another one", async () => {
  const a = disk.open();
  await load(a);
  type(a, "from a\n");
  a.store();
  const b = disk.open();
  await load(b);
  await vi.waitFor(() => expect(show(b)).toBe(""), 3000);
  expect(b.text()).toBe("one\n");
  b.dispose();
  expect(localStorage).toHaveLength(1);
});

test("a file that became binary is a text again after it was overwritten", async () => {
  const document = disk.open();
  await load(document);
  type(document, "mine\n");
  disk.kind = "binary";
  disk.text = "\0";
  await load(document);
  expect(show(document)).toBe("unsaved conflict");
  disk.kind = "text";
  expect(await document.save(true)).toBe(true);
  await load(document);
  expect(document.state.content).toMatchObject({ kind: "text", text: "mine\n" });
});
