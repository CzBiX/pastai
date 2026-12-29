/** What an `@` or `^` in a message can name, by the rules of omp's composer. */

export type Scope = "files" | "models" | "chat" | "git";

/** Files have no namespace: a mention is one unless it names another scope. */
export const SCOPES: readonly { id: Scope; label: string; namespace?: string }[] = [
  { id: "files", label: "Files" },
  { id: "models", label: "Models", namespace: "m" },
  { id: "chat", label: "Chat", namespace: "chat" },
  { id: "git", label: "Git", namespace: "git" },
];

const GIT_KINDS = ["branch", "commit", "tag", "diff"] as const;
export type GitKind = (typeof GIT_KINDS)[number];

/** The mention before the caret. */
export interface MentionQuery {
  /** Where its `@` or `^` is in the draft. */
  from: number;
  /** What to look for. */
  text: string;
  /** Set when the syntax says what is meant. */
  scope?: Scope;
  gitKind?: GitKind;
  /** The path is quoted. */
  quoted?: boolean;
  /** `:42` or `:42-80` after a path. */
  lines?: string;
  /** What was typed of a thinking level after a model, without the colon. */
  effort?: string;
}

// omp reads a mention of a file only after these.
const QUOTED = /(?:^|[\s([{<"'`])@"([^"]*)$/;
const PLAIN = /(?:^|[\s([{<"'`])@([^\s@"']*)$/;
const MODEL = /(?:^|\s)\^(\S*)$/;

function modelQuery(from: number, body: string): MentionQuery {
  const [, name, effort] = /^(.+):([a-z]*)$/.exec(body) ?? [];
  return name === undefined ? { from, scope: "models", text: body } : { from, scope: "models", text: name, effort };
}

/** The mention that ends at the caret. */
export function mentionQuery(draft: string, caret: number): MentionQuery | undefined {
  if (caret < 0) return undefined;
  const start = draft.lastIndexOf("\n", caret - 1) + 1;
  const line = draft.slice(start, caret);
  const model = MODEL.exec(line)?.[1];
  if (model !== undefined) return modelQuery(caret - model.length - 1, model);
  const quoted = QUOTED.exec(line)?.[1];
  if (quoted !== undefined) return { from: caret - quoted.length - 2, scope: "files", text: quoted, quoted: true };
  const body = PLAIN.exec(line)?.[1];
  if (body === undefined) return undefined;
  const from = caret - body.length - 1;

  const colon = body.indexOf(":");
  const namespace = colon > 0 ? body.slice(0, colon).toLowerCase() : undefined;
  const scope = namespace && SCOPES.find(entry => entry.namespace === namespace)?.id;
  if (scope) {
    const text = body.slice(colon + 1);
    if (scope === "models") return modelQuery(from, text);
    const gitKind = scope === "git" ? GIT_KINDS.find(kind => text.toLowerCase().startsWith(`${kind}:`)) : undefined;
    return gitKind ? { from, scope, gitKind, text: text.slice(gitKind.length + 1) } : { from, scope, text };
  }
  const [, path, lines] = /^(.*[./].*)(:\d+(?:-\d*)?)$/.exec(body) ?? [];
  if (path !== undefined) return { from, scope: "files", text: path, lines };
  return { from, text: body, ...(/^(\/|~\/|\.\.?\/)/.test(body) && { scope: "files" }) };
}

/** The mention of another scope with the same text; without its own syntax in the scope of files. */
export function inScope(scope: Scope, text: string): string {
  const namespace = SCOPES.find(entry => entry.id === scope)?.namespace;
  return namespace ? `@${namespace}:${text}` : `@${text}`;
}

/** What omp takes for the whole path without quotes. */
const isPlain = (path: string) => !/[\s@"']|^[`([{<]|[)\]}>.,;:!?`]$/.test(path);

/** A file as omp reads it from a message. A directory in quotes stays open for more. */
export function fileMention(path: string, directory: boolean, query: Pick<MentionQuery, "quoted" | "lines">): string {
  if (directory) return query.quoted || !isPlain(path) ? `@"${path}/` : `@${path}/`;
  const whole = path + (query.lines ?? "");
  if (!query.quoted && isPlain(whole)) return `@${whole}`;
  return whole.includes('"') ? `@'${whole}'` : `@"${whole}"`;
}

/** How well something matches, the lower the better. */
export const Match = { exact: 1, strong: 2, medium: 3, weak: 4 } as const;
export type Match = (typeof Match)[keyof typeof Match];

/** Whether the letters of a query are in a text in this order. */
export function isSpread(query: string, text: string): boolean {
  let at = 0;
  for (const letter of query) {
    at = text.indexOf(letter, at) + 1;
    if (at === 0) return false;
  }
  return true;
}

/** Matches lower case names with a query; `loose` also takes letters in order. */
export function match(query: string, names: readonly string[], loose = false): Match | undefined {
  const wanted = query.toLowerCase();
  let best: Match | undefined;
  for (const name of names.map(name => name.toLowerCase())) {
    const at = name.indexOf(wanted);
    const found =
      name === wanted
        ? Match.exact
        : at === 0 || (at > 0 && [" ", "-", "_", "/", "."].some(before => name.includes(before + wanted)))
          ? Match.strong
          : at > 0
            ? Match.medium
            : loose && isSpread(wanted, name)
              ? Match.weak
              : undefined;
    if (found && (!best || found < best)) best = found;
  }
  return best;
}

/** How well a path matches what was typed for it. */
export function matchPath(query: string, path: string): Match {
  const name = path.slice(path.lastIndexOf("/") + 1);
  return match(query, [name, name.replace(/(.)\.[^.]*$/, "$1"), path]) ?? Match.weak;
}

/** Without what separates the parts of a model's name, which people leave out. */
const squeeze = (name: string) => name.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

export function matchModel(query: string, names: readonly string[]): Match | undefined {
  const squeezed = squeeze(query);
  const found = [match(query, names), squeezed ? match(squeezed, names.map(squeeze)) : undefined].filter(
    tier => tier !== undefined,
  );
  return found.length > 0 ? (Math.min(...found) as Match) : undefined;
}

export interface Section<T> {
  scope: Scope | "scopes";
  items: T[];
}

const FILES_BESIDE_OTHERS = 6;
const OTHERS_BESIDE_FILES = 2;
const OTHERS_ALONE = 5;

/**
 * Chooses what to list for a mention that does not say what it means: files
 * first, others only when they match well, and alone when no file does.
 */
export function arrange<T extends { match: Match }>(files: T[], others: readonly Section<T>[]): Section<T>[] {
  const strong = others.filter(({ items }) => items.some(item => item.match <= Match.strong));
  if (strong.length === 0) return files.length > 0 ? [{ scope: "files", items: files }] : [];
  const filesMatch = files.some(item => item.match <= Match.medium);
  if (!filesMatch && strong.length === 1) return strong;
  const limit = files.length > 0 ? OTHERS_BESIDE_FILES : OTHERS_ALONE;
  return [
    ...(files.length > 0 ? [{ scope: "files" as const, items: files.slice(0, FILES_BESIDE_OTHERS) }] : []),
    ...strong.map(({ scope, items }) => ({ scope, items: items.slice(0, limit) })),
  ];
}
