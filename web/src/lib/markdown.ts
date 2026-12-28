import DOMPurify from "dompurify";
import { Lexer, Marked, type Token, type TokensList } from "marked";

const TAGS = new Set(
  (
    "a b blockquote br code del details div em h1 h2 h3 h4 h5 h6 hr i ins kbd li mark ol p pre q s samp small span strong sub summary sup " +
    "table tbody td tfoot th thead tr u ul var"
  ).split(" "),
);
const ATTRIBUTES = ["href", "title", "align", "start", "colspan", "rowspan", "open", "data-lang"];

const escape = (text: string) =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const markdown = new Marked({
  gfm: true,
  breaks: true,
  renderer: {
    // Agents write things like <Component> without backticks: show unknown tags instead of dropping them.
    html: ({ text }) =>
      text.replace(/<(?=\/?([a-z][\w:-]*))/gi, (bracket, tag: string) =>
        TAGS.has(tag.toLowerCase()) ? bracket : "&lt;",
      ),
    code: ({ text, lang }) =>
      `<pre data-lang="${escape(lang?.match(/^\S+/)?.[0] ?? "")}"><code>${escape(text)}</code></pre>`,
    checkbox: ({ checked }) => (checked ? "☑ " : "☐ "),
    // Loading a remote image would tell its server what the agent put in the URL.
    image: ({ href, text }) => `<a href="${escape(href)}">${escape(text || href)}</a>`,
  },
});

const purify = DOMPurify();
purify.addHook("afterSanitizeAttributes", node => {
  if (node.nodeName !== "A") return;
  const href = node.getAttribute("href") ?? "";
  if (/^(https?:|mailto:)/i.test(href)) {
    node.setAttribute("target", "_blank");
    node.setAttribute("rel", "noopener noreferrer");
  } else {
    // Paths in the project lead nowhere from here.
    node.removeAttribute("href");
    if (href && !/^[a-z]+:/i.test(href)) node.setAttribute("title", href);
  }
});

/**
 * Returns a function that splits markdown into its top-level blocks as
 * sanitized HTML. While a text grows, only its last blocks are read again.
 * Code blocks have a button marked `data-copy`.
 */
export function createMarkdownRenderer(): (text: string) => string[] {
  /** The start of the text whose blocks can no longer change, their HTML and the links they define. */
  let settled = "";
  let settledHtml: string[] = [];
  let settledLinks: Links = {};
  let allLinks = "{}";
  /** HTML by block source, and the keys of the blocks after `settled`. */
  const cache = new Map<string, string>();
  let open = new Set<string>();

  return source => {
    // The lexer does the same, and lengths must agree with it.
    const text = source.replace(/\r\n?/g, "\n");
    if (!text.startsWith(settled)) [settled, settledHtml, settledLinks] = ["", [], {}];
    let tokens = lex(text.slice(settled.length), settledLinks);
    const links = JSON.stringify(tokens.links);
    if (links !== allLinks) {
      allLinks = links;
      // A definition also changes the blocks before it that refer to it.
      if (settled) {
        [settled, settledHtml, settledLinks] = ["", [], {}];
        tokens = lex(text, {});
      }
    }

    // The last block still grows, and can turn out to continue the one before it ("1. a\n\n2" + ". b").
    const last = tokens.findLastIndex(token => token.type !== "space");
    const settle = tokens.findLastIndex((token, index) => index < last && token.type !== "space");
    const html: string[] = [];
    const used = new Set<string>();
    let length = settled.length;
    tokens.forEach((token, index) => {
      if (index === settle) settledHtml = [...settledHtml, ...html.splice(0)];
      if (index < settle) length += token.raw.length;
      if (token.type === "space") return;
      if (token.type === "def") {
        if (index < settle) settledLinks[token.tag] = tokens.links[token.tag]!;
        return;
      }
      const key = token.raw.includes("[") ? links + token.raw : token.raw;
      let rendered = cache.get(key);
      if (rendered === undefined) cache.set(key, (rendered = render(token, tokens.links)));
      if (index >= settle) used.add(key);
      html.push(rendered);
    });
    settled = text.slice(0, length);
    for (const key of open) if (!used.has(key)) cache.delete(key);
    open = used;
    return [...settledHtml, ...html];
  };
}

type Links = TokensList["links"];

function lex(text: string, links: Links): TokensList {
  const lexer = new Lexer(markdown.defaults);
  Object.assign(lexer.tokens.links, links);
  return lexer.lex(text);
}

function render(token: Token, links: Links): string {
  const list = Object.assign([token], { links }) as TokensList;
  const content = purify.sanitize(markdown.parser(list), {
    ALLOWED_TAGS: [...TAGS, "#text"],
    ALLOWED_ATTR: ATTRIBUTES,
    ALLOW_DATA_ATTR: false,
    ALLOW_ARIA_ATTR: false,
    RETURN_DOM_FRAGMENT: true,
  });
  if (!content) return "";
  for (const pre of content.querySelectorAll("pre")) decorateCode(pre);
  for (const table of content.querySelectorAll("table")) {
    const frame = document.createElement("div");
    frame.className = "md-table";
    frame.tabIndex = 0;
    table.replaceWith(frame);
    frame.append(table);
  }
  const root = document.createElement("div");
  root.append(content);
  return root.innerHTML;
}

function decorateCode(pre: HTMLElement): void {
  const frame = document.createElement("div");
  frame.className = "md-code";
  const lang = document.createElement("span");
  lang.textContent = pre.dataset.lang ?? "";
  const button = document.createElement("button");
  button.type = "button";
  button.title = "Copy code";
  button.setAttribute("aria-label", "Copy code");
  button.setAttribute("data-copy", "");
  button.innerHTML =
    '<span class="icon-[carbon--copy]" aria-hidden="true"></span><span class="icon-[carbon--checkmark]" aria-hidden="true"></span>';
  const head = document.createElement("div");
  head.append(lang, button);
  pre.replaceWith(frame);
  frame.append(head, pre);
}
