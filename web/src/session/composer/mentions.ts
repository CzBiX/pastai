import { createEffect, createMemo, createSignal } from "solid-js";
import {
  arrange,
  fileMention,
  type GitKind,
  inScope,
  isSpread,
  Match,
  match,
  matchModel,
  matchPath,
  type MentionQuery,
  type Scope,
  SCOPES,
  type Section,
} from "../../lib/mention";
import type { FileMentionResult, GitRefs, ModelRow, ModelsResult } from "../../protocol.gen";
import type { Session } from "../../state/host";
import type { TextBox } from "./text-box";

const ICONS = {
  models: "icon-[carbon--machine-learning-model]",
  chat: "icon-[carbon--chat]",
  branch: "icon-[carbon--branch]",
  commit: "icon-[carbon--commit]",
  tag: "icon-[carbon--tag]",
  diff: "icon-[carbon--compare]",
};
const LABELS = { ...Object.fromEntries(SCOPES.map(({ id, label }) => [id, label])), scopes: "Categories" } as Record<
  Section<unknown>["scope"],
  string
>;

const FILE_DELAY = 80;
const MODEL_DELAY = 150;
/** So many models are offered with their thinking levels. */
const WITH_EFFORTS = 3;
/** How long an answer serves later mentions. */
const FRESH = 15_000;
const MAX_ITEMS = 25;
/** So many of each kind when nothing was typed for the scope of git. */
const GIT_SAMPLE = 3;

export interface Mention {
  key: string;
  label: string;
  detail?: string;
  /** Said at the end of the row. */
  note?: string;
  icon: string;
  /** Set for the first of a section when there are several. */
  heading?: string;
  /** What replaces the typed mention. */
  text: string;
  /** More follows: a directory or a scope. */
  open?: boolean;
  match: Match;
}

/** Something to choose from that is loaded as a whole, again for a mention some time later. */
function createSource<T>(session: () => Session, wanted: () => boolean, load: (from: Session) => Promise<T>) {
  const [value, setValue] = createSignal<T | undefined>(() => void session());
  const [failed, setFailed] = createSignal<boolean>(() => (session(), false));
  let loaded: { from: Session; at: number } | undefined;
  createEffect(
    createMemo(() => (wanted() && session().host.connection.status() === "online" ? session() : undefined)),
    from => {
      if (!from || (loaded?.from === from && Date.now() - loaded.at < FRESH)) return;
      const current = (loaded = { from, at: Date.now() });
      load(from).then(
        value => {
          if (session() !== from) return;
          setValue(() => value);
          setFailed(false);
        },
        () => {
          // The next mention tries again.
          if (loaded === current) loaded = undefined;
          if (session() === from) setFailed(true);
        },
      );
    },
  );
  return { value, failed, loading: () => value() === undefined };
}

const cwdOf = (session: Session) => session.data.state.cwd;

/**
 * What the host finds for a text. While the next answer is on its way, it is
 * what still matches of the last.
 */
function createSearch<T>(
  session: () => Session,
  text: () => string | undefined,
  delay: number,
  load: (from: Session, text: string) => Promise<T[]>,
  names: (entry: T) => string,
) {
  const [found, setFound] = createSignal<{ text: string; entries: T[] } | undefined>(() => void session());
  const [failed, setFailed] = createSignal<boolean>(() => (session(), false));
  createEffect(
    () => ({ from: session(), wanted: text(), online: session().host.connection.status() === "online" }),
    ({ from, wanted, online }) => {
      if (wanted === undefined || !online) return;
      let current = true;
      const timer = setTimeout(
        () => {
          load(from, wanted).then(
            entries => {
              if (!current) return;
              setFound({ text: wanted, entries });
              setFailed(false);
            },
            () => current && setFailed(true),
          );
        },
        wanted ? delay : 0,
      );
      return () => {
        current = false;
        clearTimeout(timer);
      };
    },
  );
  const entries = createMemo((): T[] => {
    const last = found();
    const wanted = text();
    if (!last || wanted === undefined || last.text === wanted) return last?.entries ?? [];
    if (!wanted.startsWith(last.text) && !last.text.startsWith(wanted)) return [];
    return last.entries.filter(entry => isSpread(wanted.toLowerCase(), names(entry).toLowerCase()));
  });
  return { entries, failed, loading: () => text() !== undefined && found()?.text !== text() };
}

const best = (items: Mention[]) => items.sort((a, b) => a.match - b.match).slice(0, MAX_ITEMS);

function fileItems(entries: FileMentionResult["entries"], query: MentionQuery): Mention[] {
  return entries.map(({ path, directory, changed }) => {
    const cut = path.lastIndexOf("/") + 1;
    return {
      key: `file:${path}`,
      label: path.slice(cut) + (directory ? "/" : (query.lines ?? "")),
      detail: path.slice(0, Math.max(0, cut - 1)),
      note: changed ? "changed" : undefined,
      icon: directory ? "icon-[carbon--folder]" : "icon-[carbon--document]",
      text: fileMention(path, directory === true, query),
      open: directory,
      match: query.text ? matchPath(query.text, path) : Match.medium,
    };
  });
}

function modelItems(rows: readonly ModelRow[], query: MentionQuery): Mention[] {
  const seen = new Set<string>();
  const items: Mention[] = [];
  let withEfforts = 0;
  for (const { provider, id, name, efforts } of rows) {
    const selector = `${provider}/${id}`;
    // A recent model is listed twice.
    if (seen.has(selector)) continue;
    seen.add(selector);
    // A provider alone would bring up all its models beside the files.
    const names = query.scope ? [id, name, selector] : [id, name];
    const found = query.text ? matchModel(query.text, names) : Match.medium;
    if (!found && !query.scope) continue;
    const add = (effort?: string) => {
      const suffix = effort ? `:${effort}` : "";
      items.push({
        key: `model:${selector}${suffix}`,
        label: name || id,
        detail: selector,
        note: effort,
        icon: ICONS.models,
        text: `^${selector}${suffix}`,
        match: found ?? Match.weak,
      });
    };
    const typed = query.effort;
    // Some models have a colon in their name.
    if (typed === undefined || (typed !== "" && id.toLowerCase().includes(`:${typed}`))) {
      add();
      continue;
    }
    // omp takes a level that the model does not have for plain text.
    const fitting = (efforts ?? []).filter(effort => effort.startsWith(typed));
    if (fitting.length > 0 && withEfforts++ < WITH_EFFORTS) for (const effort of fitting) add(effort);
  }
  return best(items);
}

function chatItems(session: Session, query: MentionQuery): Mention[] {
  const items: Mention[] = [];
  const others = Object.values(session.host.list.sessions)
    .filter(entry => entry.id !== session.id && entry.cwd === cwdOf(session))
    .sort((a, b) => b.modifiedAt - a.modifiedAt);
  for (const { id, title, preview } of others) {
    const label = title || preview;
    if (!label) continue;
    const found = query.text ? match(query.text, [label], query.scope === "chat") : Match.medium;
    if (!found) continue;
    items.push({
      key: `session:${id}`,
      label,
      icon: ICONS.chat,
      text: `session://${id}`,
      match: found,
    });
  }
  return best(items);
}

const countFiles = (count: number) => `${count} ${count === 1 ? "file" : "files"}`;

function gitItems(refs: GitRefs, query: MentionQuery): Mention[] {
  const items: Mention[] = [];
  const counts: Partial<Record<GitKind, number>> = {};
  const add = (kind: GitKind, label: string, ref: string, names: string[], detail?: string) => {
    if (query.gitKind && query.gitKind !== kind) return;
    const found = query.text ? match(query.text, names, query.scope === "git") : Match.medium;
    if (!found) return;
    const count = (counts[kind] = (counts[kind] ?? 0) + 1);
    if (!query.text && !query.gitKind && count > GIT_SAMPLE) return;
    const text = `git://${kind}${ref && `/${ref}`}`;
    items.push({ key: text, label, detail, note: kind, icon: ICONS[kind], text, match: found });
  };
  if (refs.changed)
    add("diff", "Uncommitted changes", "", ["diff", "uncommitted", "changes"], countFiles(refs.changed));
  if (refs.staged) add("diff", "Staged changes", "staged", ["diff", "staged", "changes"], countFiles(refs.staged));
  if (refs.base && refs.branch) {
    add("diff", `Changes since ${refs.base}`, refs.base, ["diff", "branch", "changes", refs.base], refs.branch);
  }
  if (refs.branch) add("branch", refs.branch, refs.branch, [refs.branch], "current branch");
  for (const name of refs.branches) if (name !== refs.branch) add("branch", name, name, [name]);
  for (const { hash, subject } of refs.commits) add("commit", hash, hash, [hash, subject], subject);
  for (const name of refs.tags) add("tag", name, name, [name]);
  return best(items);
}

/** The scopes whose namespace starts with what was typed. */
function scopeItems(text: string): Mention[] {
  return SCOPES.flatMap(({ id, label, namespace }) =>
    namespace?.startsWith(text.toLowerCase())
      ? [
          {
            key: `scope:${id}`,
            label,
            detail: inScope(id, ""),
            icon: id === "git" ? ICONS.branch : ICONS[id as "models" | "chat"],
            text: inScope(id, ""),
            open: true,
            match: Match.strong,
          },
        ]
      : [],
  );
}

/** Offers what the `@` or `^` before the caret can name. */
export function createMentions(
  session: () => Session,
  box: TextBox,
  typed: () => MentionQuery | undefined,
  listening: () => boolean,
) {
  const query = createMemo(() => (listening() ? typed() : undefined));
  /** Whether a scope is searched: when it was named, or text could mean anything. */
  const wants = (scope: Scope) => {
    const mention = query();
    return mention !== undefined && (mention.scope ? mention.scope === scope : mention.text !== "");
  };
  const textFor = (scope: Scope) => {
    const mention = query();
    return mention && (wants(scope) || (scope === "files" && !mention.scope)) ? mention.text : undefined;
  };
  const files = createSearch(
    session,
    createMemo(() => textFor("files")),
    FILE_DELAY,
    async (from, text) =>
      (await from.host.request<FileMentionResult>("files.mention", { cwd: cwdOf(from), query: text })).entries,
    ({ path }) => path,
  );
  const models = createSearch(
    session,
    createMemo(() => textFor("models")),
    MODEL_DELAY,
    async (from, text) => (await from.call<ModelsResult>("models", { query: text })).rows,
    ({ provider, id, name }) => `${provider}/${id} ${name}`,
  );
  const refs = createSource(
    session,
    () => wants("git"),
    from => from.host.request<GitRefs>("git.refs", { cwd: cwdOf(from) }),
  );

  const search = (scope: Scope, mention: MentionQuery): Mention[] => {
    switch (scope) {
      case "files":
        return fileItems(files.entries(), mention);
      case "models":
        return modelItems(models.entries(), mention);
      case "chat":
        return chatItems(session(), mention);
      case "git": {
        const known = refs.value();
        return known ? gitItems(known, mention) : [];
      }
    }
  };
  const items = createMemo((): Mention[] => {
    const mention = query();
    if (!mention) return [];
    if (mention.scope || mention.text === "") return search(mention.scope ?? "files", mention);
    const others = (["models", "chat", "git"] as const).map(scope => ({ scope, items: search(scope, mention) }));
    const sections = arrange(search("files", mention), [
      ...others,
      { scope: "scopes", items: scopeItems(mention.text) },
    ]);
    return sections.flatMap(({ scope, items }) =>
      items.map((item, index) => (index === 0 && sections.length > 1 ? { ...item, heading: LABELS[scope] } : item)),
    );
  });

  /** What to say in place of an empty list. */
  const note = createMemo(() => {
    const mention = query();
    if (!mention || items().length > 0) return undefined;
    // Without a scope it may be no mention at all.
    if (!mention.scope && mention.text !== "") return undefined;
    const scope = mention.scope ?? "files";
    const label = LABELS[scope].toLowerCase();
    const source = { files, models, chat: undefined, git: refs }[scope];
    if (source?.failed()) return { text: `Could not load ${label}` };
    if (source?.loading()) return { text: `Loading ${label}`, loading: true };
    return { text: "No matches" };
  });

  const replace = (text: string, open: boolean) => {
    const mention = typed();
    if (!mention) return;
    const end = box.caret();
    const next = session().draft()[end];
    box.replace(mention.from, end, open || next === " " || next === "\n" ? text : `${text} `);
    // Behind the space that was there.
    if (!open && next === " ") box.move(1);
  };

  return {
    active: () => query() !== undefined,
    items,
    note,
    /** The scope that is listed alone. */
    scope: () => query()?.scope ?? (query()?.text === "" ? "files" : undefined),
    setScope: (scope: Scope) => replace(inScope(scope, typed()?.text ?? ""), true),
    choose: (mention: Mention) => replace(mention.text, mention.open === true),
    /** Whether a mention is what was typed already. */
    isTyped: (mention: Mention) =>
      !mention.open && session().draft().slice(typed()?.from, box.caret()) === mention.text,
  };
}
