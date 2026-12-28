import { Lexer } from "marked";
import { expect, test, vi } from "vitest";
import { createMarkdownRenderer } from "./markdown";

// DOMPurify does not work on happy-dom, so what it removes can only be checked in a browser.
const render = (text: string) => createMarkdownRenderer()(text).join("");

test("tags that could run, load or submit are shown as text", () => {
  const html = render(
    'a <script>alert(1)</script> <img src=x onerror="a()"> <form><input></form> ![c](https://evil.test/?secret)',
  );
  expect(html).not.toMatch(/<(script|img|form|input)/);
  expect(html).toContain("&lt;script&gt;");
});

test("unknown tags stay readable, known ones work", () => {
  expect(render("Use <Show when={x}> here")).toContain("&lt;Show when={x}&gt;");
  expect(render("a<br>b")).toContain("<br>");
});

const samples = [
  "# Title\n\nSome *text*\nmore\n\n1. a\n\n2. b\n   - c\n\n     d\n\n3) e\n\nSetext\n===\n\nafter",
  "- a\n- b\n\n\n- c\n\n---\n\n* d\n\n  ```js\n  x\n\n  y\n  ```\n\n```\nopen\n\n# no title\n```\ntext\n",
  "| a | b |\n|---|---|\n| 1 | 2 |\n| 3 | [x] |\n\n> q\nlazy\n\n> r\n\n\tcode\n\n\tmore\n\nend",
  "See [docs][d] and [x].\n\nplain\n\n<details>\n<summary>s</summary>\n\nt\n\n</details>\n\n[d]: https://a.test\n[x]: https://b.test 'T'\n\nLater [d], [x].\n\nend",
  "a\r\nb\r\n\r\n- c\r\n\r\n- d\r\n\r\ne\r\n\r\nf",
];

test("text that grows in any steps renders like the whole text", () => {
  for (const text of samples) {
    for (const step of [1, 3, 7]) {
      const stream = createMarkdownRenderer();
      for (let end = 0; end < text.length + step; end += step) {
        const part = text.slice(0, end);
        expect(stream(part), JSON.stringify(part)).toEqual(createMarkdownRenderer()(part));
      }
    }
  }
});

test("another text starts over", () => {
  const stream = createMarkdownRenderer();
  stream("one\n\ntwo\n\nthree\n\n[d]: https://a.test");
  expect(stream("other [d]\n\ntwo")).toEqual(createMarkdownRenderer()("other [d]\n\ntwo"));
});

test("a growing text is read from its last blocks only", () => {
  const stream = createMarkdownRenderer();
  const long = "A paragraph with `code`.\n\n".repeat(200);
  stream(long);
  const lex = vi.spyOn(Lexer.prototype, "lex");
  stream(`${long}more`);
  expect(lex.mock.calls.map(([text]) => text.length).every(length => length < 100)).toBe(true);
  lex.mockRestore();
});
