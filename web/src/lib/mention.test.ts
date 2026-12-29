import { expect, test } from "vitest";
import { arrange, fileMention, isSpread, Match, match, matchModel, matchPath, mentionQuery } from "./mention";

const at = (draft: string) => mentionQuery(draft, draft.length);

test("a mention starts where omp would read it", () => {
  expect(at("see @src/a")).toEqual({ from: 4, text: "src/a" });
  expect(at("@")).toEqual({ from: 0, text: "" });
  expect(at("one\n(@a")).toEqual({ from: 5, text: "a" });
  expect(mentionQuery("@abc def", 2)).toEqual({ from: 0, text: "a" });
  for (const draft of ["me@example.com", "@a ", "看@a", "@a@b", "no mention", "", '@"a b" '])
    expect(at(draft)).toBeUndefined();
  expect(mentionQuery("@a", -1)).toBeUndefined();
});

test("the syntax tells what is meant", () => {
  expect(at("@./a")).toEqual({ from: 0, text: "./a", scope: "files" });
  expect(at("@../")).toEqual({ from: 0, text: "../", scope: "files" });
  expect(at('x @"my dir/a b')).toEqual({ from: 2, text: "my dir/a b", scope: "files", quoted: true });
  expect(at("@a.ts:4-20")).toEqual({ from: 0, text: "a.ts", scope: "files", lines: ":4-20" });
  expect(at("@Chat:fix")).toEqual({ from: 0, text: "fix", scope: "chat" });
  expect(at("@git:branch:ma")).toEqual({ from: 0, text: "ma", scope: "git", gitKind: "branch" });
  expect(at("@git:")).toEqual({ from: 0, text: "", scope: "git" });
  expect(at("@other:x")).toEqual({ from: 0, text: "other:x" });
  expect(at("use ^opus:h")).toEqual({ from: 4, text: "opus", scope: "models", effort: "h" });
  expect(at("@m:qwen3:8b")).toEqual({ from: 0, text: "qwen3:8b", scope: "models" });
  expect(at("2^3")).toBeUndefined();
});

test("a path is quoted when omp would not read all of it", () => {
  expect(fileMention("src/a.ts", false, {})).toBe("@src/a.ts");
  expect(fileMention("src/a.ts", false, { lines: ":4" })).toBe("@src/a.ts:4");
  expect(fileMention("src/a.ts", false, { quoted: true })).toBe('@"src/a.ts"');
  expect(fileMention("my file", false, {})).toBe('@"my file"');
  expect(fileMention("logo@2x.png", false, {})).toBe('@"logo@2x.png"');
  expect(fileMention("(group)/page.tsx", false, {})).toBe('@"(group)/page.tsx"');
  expect(fileMention("app/[id]/page.tsx", false, {})).toBe("@app/[id]/page.tsx");
  expect(fileMention('5" disk', false, {})).toBe(`@'5" disk'`);
  expect(fileMention("src", true, {})).toBe("@src/");
  expect(fileMention("my dir", true, {})).toBe('@"my dir/');
});

test("better matches have a lower number", () => {
  expect(match("main", ["Main"])).toBe(Match.exact);
  expect(match("ui", ["feature/ui"])).toBe(Match.strong);
  expect(match("ain", ["main"])).toBe(Match.medium);
  expect(match("mn", ["main"])).toBeUndefined();
  expect(match("mn", ["main"], true)).toBe(Match.weak);
  expect(matchPath("button", "src/button.ts")).toBe(Match.exact);
  expect(matchPath("btn", "src/button.ts")).toBe(Match.weak);
  expect(matchModel("opus48", ["claude-opus-4-8"])).toBe(Match.medium);
  expect(matchModel("claudeopus", ["claude-opus-4-8"])).toBe(Match.strong);
  expect(matchModel("-", ["gpt"])).toBeUndefined();
  expect(isSpread("sb", "src/button")).toBe(true);
});

test("files come first, unless only something else matches well", () => {
  const items = (count: number, tier: Match) => Array.from({ length: count }, (_, index) => ({ index, match: tier }));
  const shape = (sections: ReturnType<typeof arrange>) => sections.map(({ scope, items }) => [scope, items.length]);
  const models = { scope: "models" as const, items: items(9, Match.strong) };
  const chat = { scope: "chat" as const, items: items(9, Match.medium) };
  expect(shape(arrange(items(9, Match.weak), [chat]))).toEqual([["files", 9]]);
  expect(shape(arrange(items(9, Match.exact), [models, chat]))).toEqual([
    ["files", 6],
    ["models", 2],
  ]);
  expect(shape(arrange(items(9, Match.weak), [models, chat]))).toEqual([["models", 9]]);
  expect(shape(arrange([], [models, { scope: "git", items: items(1, Match.exact) }]))).toEqual([
    ["models", 5],
    ["git", 1],
  ]);
  expect(arrange([], [chat])).toEqual([]);
});
