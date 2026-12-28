import { expect, test } from "vitest";
import { diffStat, parseDiff, parsePartial, plainText } from "./text";

test("terminal codes and overwritten progress disappear", () => {
  expect(plainText("\x1b[1;31mred\x1b[0m \x1b]8;;http://a\x1b\\link\x1b]8;;\x07 \x1b(Bx")).toBe("red link x");
  expect(plainText("a\r\nb\r\n10%\r50%\r100%\ndone")).toBe("a\nb\n100%\ndone");
});

test("every prefix of streamed arguments parses to what is known", () => {
  const args = { path: 'a"b\\\u4e2d.ts', list: [{ n: 12, ok: true }], i: "Reading \n file" };
  const json = JSON.stringify(args).replace("中", "\\u4e2d");
  for (let end = 0; end <= json.length; end++) {
    const { path } = parsePartial(json.slice(0, end));
    const complete = end > json.indexOf(',"list"');
    const known = complete ? path === args.path : path === undefined || args.path.startsWith(path as string);
    expect(known, json.slice(0, end)).toBe(true);
  }
  expect(parsePartial(json)).toEqual(args);
  expect(parsePartial('{"command":"ls -l')).toEqual({ command: "ls -l" });
  expect(parsePartial('{"command":"ls","time')).toEqual({ command: "ls" });
});

test("diff lines, gaps and the next file", () => {
  const diff = "  7|a\n\n-18|b|c\n+18|\n 392|  }\n 35|x";
  expect(parseDiff(diff).map(line => `${line.sign}${line.number}:${line.text}`)).toEqual([
    " 7:a",
    " 0:",
    "-18:b|c",
    "+18:",
    " 392:  }",
    " 0:",
    " 35:x",
  ]);
  expect(diffStat(diff)).toEqual({ added: 1, removed: 1 });
});
