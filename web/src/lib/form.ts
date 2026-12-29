/**
 * The HTML form of omp's `ask` tool, parsed into plain data. Only what is
 * recognized here is ever shown: the markup itself never reaches the page.
 * Field semantics (grouping, "Other", submitted shapes) follow omp's own form
 * parser, which checks the answer and fails the whole `ask` on a mismatch.
 */

export type SpanStyle = "code" | "strong" | "em" | "mark";
export interface Span {
  text: string;
  style?: SpanStyle;
}

export interface Choice {
  value: string;
  label: Span[];
  checked: boolean;
  disabled: boolean;
}

export interface ChoiceField {
  kind: "choice";
  name: string;
  multi: boolean;
  select: boolean;
  /** The user may type an answer of their own. */
  other: boolean;
  label: Span[];
  options: Choice[];
  required: boolean;
}

export interface TextField {
  kind: "text";
  name: string;
  type: string;
  label: Span[];
  value: string;
  placeholder: string;
  required: boolean;
  min?: number;
  max?: number;
  step?: number;
  pattern?: string;
  minLength?: number;
  maxLength?: number;
}

export type Field = ChoiceField | TextField;

export type FormBlock =
  | { kind: "text"; spans: Span[]; heading: boolean }
  | { kind: "list"; items: Span[][]; ordered: boolean }
  | { kind: "pre"; text: string }
  | { kind: "table"; rows: Span[][][]; headerRows: number }
  | { kind: "image"; src: string; alt: string }
  /** `optionsEnd`: just past the last block that stands between the options of a group. */
  | { kind: "field"; field: Field; optionsEnd?: number };

export interface Card {
  name: string;
  blocks: FormBlock[];
  yes: string;
  no: string;
}

export interface Section {
  title: Span[];
  blocks: FormBlock[];
  /** A top-level fieldset, with or without a legend; false for what is outside of them. */
  fieldset: boolean;
}

export interface Form {
  sections: Section[];
  fields: Field[];
  cards: Card[];
}

export type FormValue = string | string[] | boolean;
export type FormData = Record<string, FormValue>;

/** The user's input for one field: checked option indexes plus "Other" text, or the text. */
export interface FieldInput {
  checked: number[];
  text: string;
  /** "Other" is chosen; `text` is its answer. */
  other: boolean;
}

const SKIPPED = new Set([
  "button",
  "head",
  "iframe",
  "link",
  "meta",
  "noscript",
  "script",
  "style",
  "template",
  "title",
]);
const BLOCKS = new Set(
  "address article aside blockquote dd details div dl dt figure figcaption footer form header li main nav p section td th tr".split(
    " ",
  ),
);
const HEADINGS = new Set(["h1", "h2", "h3", "h4", "h5", "h6", "summary"]);
const STYLES: Record<string, SpanStyle> = {
  b: "strong",
  strong: "strong",
  code: "code",
  kbd: "code",
  samp: "code",
  tt: "code",
  em: "em",
  i: "em",
  mark: "mark",
};
const IGNORED_INPUTS = new Set(["button", "file", "hidden", "image", "reset", "submit"]);
const CONTROLS = "input, select, textarea";

/** The value of a `yes`/`no` attribute; undefined when blank. */
function sideLabel(element: Element, name: "yes" | "no"): string | undefined {
  return element.getAttribute(name)?.replace(/\s+/g, " ").trim() || undefined;
}

/** Whether a control asks something: hidden inputs, buttons and file pickers do not. */
function isField(control: Element): boolean {
  return control.localName !== "input" || !IGNORED_INPUTS.has(control.getAttribute("type")?.toLowerCase() ?? "");
}

/** Radios or checkboxes with the same key are one field; undefined for other controls. */
function groupKey(control: Element): string | undefined {
  const type = control.getAttribute("type")?.toLowerCase();
  if (control.localName !== "input" || (type !== "radio" && type !== "checkbox")) return undefined;
  return `${type}\0${control.getAttribute("name") ?? ""}`;
}

export function spansText(spans: readonly Span[]): string {
  return spans.map(span => span.text).join("");
}

function append(spans: Span[], text: string, style?: SpanStyle): void {
  const last = spans.at(-1);
  if (last && last.style === style) last.text += text;
  else spans.push(style ? { text, style } : { text });
}

/** Collapses whitespace as HTML layout does. */
function normalize(spans: Span[]): Span[] {
  const out: Span[] = [];
  for (const span of spans) append(out, span.text.replace(/[^\S\n]+/g, " ").replace(/ ?\n ?/g, "\n"), span.style);
  if (out.length > 0) {
    out[0]!.text = out[0]!.text.trimStart();
    out.at(-1)!.text = out.at(-1)!.text.trimEnd();
  }
  return out.filter(span => span.text !== "");
}

/** The non-empty parts in one line. */
function joinSpans(parts: Span[][]): Span[] {
  const joined: Span[] = [];
  for (const part of parts) {
    if (part.length === 0) continue;
    if (joined.length > 0) append(joined, " · ");
    for (const span of part) append(joined, span.text, span.style);
  }
  return joined;
}

function number(element: Element, name: string): number | undefined {
  const raw = element.getAttribute(name);
  const value = Number(raw);
  return raw?.trim() && Number.isFinite(value) ? value : undefined;
}

/** The cells of a table's own rows. */
function tableRows(table: Element): Element[][] {
  return [...table.querySelectorAll("tr")]
    .filter(row => row.closest("table") === table)
    .map(row => [...row.children].filter(cell => cell.localName === "td" || cell.localName === "th"));
}

class Builder {
  readonly sections: Section[] = [];
  readonly fields: Field[] = [];
  readonly cards: Card[] = [];
  readonly #groups = new Map<
    string,
    { field: ChoiceField; section: Section; block: Extract<FormBlock, { kind: "field" }> }
  >();
  readonly #labels = new Map<string, Element>();
  #section: Section = { title: [], blocks: [], fieldset: false };
  #inline: Span[] = [];
  #inCard = false;
  #depth = 0;

  constructor(root: ParentNode & Node) {
    this.sections.push(this.#section);
    const ids = new Set([...root.querySelectorAll(CONTROLS)].map(control => control.id).filter(Boolean));
    for (const label of root.querySelectorAll("label[for]")) {
      const id = label.getAttribute("for")!;
      if (ids.has(id) && !this.#labels.has(id)) this.#labels.set(id, label);
    }
    this.#children(root);
    this.#flush(false);
    for (const field of this.fields) {
      if (field.kind === "choice" && !field.select && field.options.length > 1) {
        field.other = !field.options.some(option => /^\s*other\b/i.test(spansText(option.label)));
      }
    }
  }

  #children(node: Node, style?: SpanStyle): void {
    for (const child of node.childNodes) this.#walk(child, style);
  }

  #walk(node: Node, style?: SpanStyle): void {
    if (node.nodeType === Node.TEXT_NODE) {
      append(this.#inline, node.textContent ?? "", style);
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const element = node as Element;
    const tag = element.localName;
    if (SKIPPED.has(tag)) return;
    switch (tag) {
      case "br":
        append(this.#inline, "\n");
        return;
      case "hr":
        this.#flush(false);
        return;
      case "input":
      case "select":
      case "textarea":
        this.#control(element);
        return;
      case "label": {
        const controls = element.querySelectorAll(CONTROLS);
        if (controls.length > 0) {
          this.#flush(false);
          const spans = this.#spans(element);
          for (const control of controls) this.#control(control, spans);
        } else if (this.#labels.get(element.getAttribute("for") ?? "") !== element) {
          this.#children(element, style);
        }
        return;
      }
      case "fieldset":
        if (this.#inCard) break;
        this.#fieldset(element);
        return;
      case "booldeck":
        if (!this.#inCard) this.#deck(element);
        return;
      case "card":
        // A card inside a card is a card of its deck, not a part of the outer one.
        if (this.#inCard) return;
        break;
      case "ul":
      case "ol":
        this.#flush(false);
        if (element.querySelector(CONTROLS)) {
          this.#children(element);
          this.#flush(false);
        } else {
          const items = [...element.children]
            .filter(child => child.localName === "li")
            .map(item => this.#spans(item))
            .filter(spans => spans.length > 0);
          if (items.length > 0) this.#push({ kind: "list", items, ordered: tag === "ol" });
        }
        return;
      case "pre":
        this.#flush(false);
        this.#push({ kind: "pre", text: (element.textContent ?? "").replace(/^\n/, "").trimEnd() });
        return;
      case "table":
        this.#flush(false);
        if (element.querySelector(CONTROLS)) this.#controlTable(element);
        else this.#table(element);
        return;
      case "img": {
        const src = element.getAttribute("src")?.trim();
        this.#flush(false);
        if (src) this.#push({ kind: "image", src, alt: element.getAttribute("alt")?.trim() ?? "" });
        return;
      }
      case "svg": {
        this.#flush(false);
        const copy = element.cloneNode(true) as Element;
        copy.setAttribute("xmlns", "http://www.w3.org/2000/svg");
        const box = copy
          .getAttribute("viewBox")
          ?.trim()
          .split(/[\s,]+/);
        // An image without a size of its own collapses.
        if (box?.length === 4 && !copy.hasAttribute("width") && !copy.hasAttribute("height")) {
          copy.setAttribute("width", box[2]!);
          copy.setAttribute("height", box[3]!);
        }
        // As an image, the markup can neither run scripts nor load anything.
        this.#push({
          kind: "image",
          src: `data:image/svg+xml,${encodeURIComponent(copy.outerHTML)}`,
          alt: element.getAttribute("aria-label") ?? element.querySelector("title")?.textContent ?? "",
        });
        return;
      }
    }
    if (HEADINGS.has(tag) || tag === "legend") {
      this.#flush(false);
      this.#children(element, style);
      this.#flush(true);
    } else if (BLOCKS.has(tag) || tag === "fieldset" || tag === "card") {
      this.#flush(false);
      this.#children(element, style);
      this.#flush(false);
    } else {
      this.#children(element, STYLES[tag] ?? style);
    }
  }

  #push(block: FormBlock): void {
    this.#section.blocks.push(block);
  }

  #flush(heading: boolean): void {
    const spans = normalize(this.#inline);
    this.#inline = [];
    if (spans.length > 0) this.#push({ kind: "text", spans, heading });
  }

  /** Inline text of an element without its controls. */
  #spans(element: Element): Span[] {
    const spans: Span[] = [];
    const visit = (node: Node, style?: SpanStyle): void => {
      if (node.nodeType === Node.TEXT_NODE) {
        append(spans, node.textContent ?? "", style);
        return;
      }
      if (node.nodeType !== Node.ELEMENT_NODE) return;
      const child = node as Element;
      const tag = child.localName;
      if (SKIPPED.has(tag) || tag === "svg" || child.matches(CONTROLS)) return;
      if (tag === "br") append(spans, "\n");
      else if (tag === "img") append(spans, child.getAttribute("alt") ?? "", style);
      else {
        if (BLOCKS.has(tag) || HEADINGS.has(tag)) append(spans, " ");
        for (const inner of child.childNodes) visit(inner, STYLES[tag] ?? style);
      }
    };
    for (const child of element.childNodes) visit(child);
    return normalize(spans);
  }

  #fieldset(fieldset: Element): void {
    this.#flush(false);
    const legend = [...fieldset.children].find(child => child.localName === "legend");
    if (this.#depth > 0) {
      if (legend) this.#walk(legend);
    } else {
      this.#startSection(legend ? this.#spans(legend) : [], true);
    }
    this.#depth++;
    for (const child of fieldset.childNodes) if (child !== legend) this.#walk(child);
    this.#flush(false);
    this.#depth--;
    if (this.#depth === 0) this.#startSection([], false);
  }

  #startSection(title: Span[], fieldset: boolean): void {
    this.#section = { title, blocks: [], fieldset };
    this.sections.push(this.#section);
  }

  #deck(deck: Element): void {
    this.#flush(false);
    const outer = this.#section;
    this.#inCard = true;
    for (const card of deck.querySelectorAll("card")) {
      this.#section = { title: [], blocks: [], fieldset: false };
      this.#children(card);
      this.#flush(false);
      this.cards.push({
        name: card.getAttribute("name") ?? "",
        blocks: this.#section.blocks,
        yes: sideLabel(card, "yes") ?? sideLabel(deck, "yes") ?? "Yes",
        no: sideLabel(card, "no") ?? sideLabel(deck, "no") ?? "No",
      });
    }
    this.#inCard = false;
    this.#section = outer;
  }

  #table(table: Element): void {
    const rows = tableRows(table);
    let headerRows = 0;
    while (headerRows < rows.length && rows[headerRows]!.every(cell => cell.localName === "th")) headerRows++;
    if (rows.some(row => row.length > 0)) {
      this.#push({ kind: "table", rows: rows.map(row => row.map(cell => this.#spans(cell))), headerRows });
    }
  }

  /**
   * A table of controls. Where a group has several options in a row, each row's
   * text becomes a line and a bare control is labeled by its column header.
   * Where a group has one option per row, the row's text labels the option.
   * The labels decide whether a group gets "Other", so this follows omp exactly.
   */
  #controlTable(table: Element): void {
    const rows = tableRows(table);
    const controlsOf = (cell: Element) => [...cell.querySelectorAll(CONTROLS)];
    const rowKeys = rows.map(row => row.flatMap(cell => controlsOf(cell).filter(isField).map(groupKey)));
    // Merged cells move the ones after them, so neither row text nor header can be trusted.
    const merged = rows.some(row =>
      row.some(cell =>
        ["rowspan", "colspan"].some(name => {
          const span = Number.parseInt(cell.getAttribute(name) ?? "1", 10);
          return !Number.isNaN(span) && span !== 1;
        }),
      ),
    );
    const hasText = rows.map(row => row.some(cell => controlsOf(cell).length === 0 && this.#spans(cell).length > 0));
    const isRowOption = (key: string | undefined): boolean =>
      !merged &&
      key !== undefined &&
      rowKeys.every(keys => keys.indexOf(key) === keys.lastIndexOf(key)) &&
      rowKeys.filter((keys, at) => hasText[at] && keys.includes(key)).length > 1;
    let header: Span[][] = [];
    for (const [index, cells] of rows.entries()) {
      if (cells.every(cell => cell.localName === "th" && controlsOf(cell).length === 0)) {
        header = cells.map(cell => this.#spans(cell));
        continue;
      }
      const plain = cells.filter(cell => controlsOf(cell).length === 0).map(cell => this.#spans(cell));
      const text = joinSpans(plain);
      const texts = plain.map(spansText);
      const keys = rowKeys[index]!;
      const optionRow = !this.#inCard && hasText[index]! && keys.length > 0 && keys.every(isRowOption);
      if (text.length > 0 && !optionRow) this.#push({ kind: "text", spans: text, heading: false });
      const asked = this.#section.blocks.at(-1)?.kind === "text" || this.#section.title.length > 0;
      const captioned = !this.#inCard && (new Set(keys.filter(isRowOption)).size > 1 || !asked);
      for (const [column, cell] of cells.entries()) {
        for (const control of controlsOf(cell)) {
          const key = groupKey(control);
          const own = control.closest("label");
          const spans = this.#spans(own && cell.contains(own) ? own : cell);
          const caption = header[column] ?? [];
          let label = spans.length > 0 ? spans : caption;
          if (optionRow) {
            const named = spans.length > 0 ? spans : this.#detachedLabel(control);
            label = joinSpans([texts.includes(spansText(named)) ? [] : named, text]);
          } else if (spans.length === 0 && isRowOption(key)) {
            const named = this.#detachedLabel(control);
            const beside = joinSpans(cells.map(other => (other === cell ? [] : this.#spans(other))));
            const rowLabel = [named, text, beside].find(candidate => candidate.length > 0);
            if (rowLabel) label = rowLabel;
          }
          if (captioned && isRowOption(key) && !this.#groups.has(key!) && caption.length > 0) {
            this.#push({ kind: "text", spans: caption, heading: false });
          }
          this.#control(control, label);
        }
      }
    }
  }

  /** The label of a control outside any wrapping `<label>`. */
  #detachedLabel(control: Element): Span[] {
    const label = this.#labels.get(control.id);
    if (label) return this.#spans(label);
    const text = control.getAttribute("aria-label") ?? control.getAttribute("title");
    return text ? normalize([{ text }]) : [];
  }

  #control(control: Element, wrapping?: Span[]): void {
    this.#flush(false);
    if (this.#inCard) return;
    if (!isField(control)) return;
    const type =
      control.localName === "input" ? (control.getAttribute("type") ?? "text").toLowerCase() : control.localName;
    const name = control.getAttribute("name") ?? "";
    const required = control.hasAttribute("required");
    const label = wrapping && wrapping.length > 0 ? wrapping : this.#detachedLabel(control);
    if (type === "select") {
      const multi = control.hasAttribute("multiple");
      const options = [...control.querySelectorAll("option")].map(option => {
        const text = (option.textContent ?? "").replace(/\s+/g, " ").trim();
        return {
          value: option.getAttribute("value") ?? text,
          label: [{ text }],
          checked: option.hasAttribute("selected"),
          disabled: option.hasAttribute("disabled"),
        };
      });
      if (!multi && !options.some(option => option.checked)) {
        const first = options.find(option => !option.disabled);
        if (first) first.checked = true;
      }
      this.#add({ kind: "choice", name, multi, select: true, other: false, label, options, required });
      return;
    }
    if (type === "radio" || type === "checkbox") {
      const value = control.getAttribute("value");
      const option = {
        value: value ?? "on",
        label: label.length > 0 ? label : [{ text: value ?? name }],
        checked: control.hasAttribute("checked"),
        disabled: control.hasAttribute("disabled"),
      };
      const key = groupKey(control)!;
      const group = this.#groups.get(key);
      if (group) {
        group.field.options.push(option);
        group.field.required ||= required;
        const { blocks } = this.#section;
        if (group.section === this.#section && blocks.at(-1) !== group.block) group.block.optionsEnd = blocks.length;
        return;
      }
      const field: ChoiceField = {
        kind: "choice",
        name,
        multi: type === "checkbox",
        select: false,
        other: false,
        label: [],
        options: [option],
        required,
      };
      this.#groups.set(key, { field, section: this.#section, block: this.#add(field) });
      return;
    }
    this.#add({
      kind: "text",
      name,
      type,
      label,
      value:
        type === "textarea" ? (control.textContent ?? "").replace(/^\r?\n/, "") : (control.getAttribute("value") ?? ""),
      placeholder: control.getAttribute("placeholder") ?? "",
      required,
      min: number(control, "min"),
      max: number(control, "max"),
      step: number(control, "step"),
      pattern: control.getAttribute("pattern") ?? undefined,
      minLength: number(control, "minlength"),
      maxLength: number(control, "maxlength"),
    });
  }

  #add(field: Field): Extract<FormBlock, { kind: "field" }> {
    const block = { kind: "field" as const, field };
    this.fields.push(field);
    this.#push(block);
    return block;
  }
}

export function parseForm(html: string): Form {
  const document = new DOMParser().parseFromString(html, "text/html");
  const builder = new Builder(document.querySelector("form") ?? document.body);
  return {
    sections: builder.sections.filter(section => section.blocks.length > 0 || section.title.length > 0),
    fields: builder.fields,
    cards: builder.cards,
  };
}

export interface SectionPart {
  block: FormBlock;
  /** The text right before a field without a label of its own: it asks the question. */
  caption: Span[];
}

/** The blocks of a section, with the text that asks a question joined to its field. */
export function sectionParts(section: Section): SectionPart[] {
  const parts: SectionPart[] = [];
  for (const block of section.blocks) {
    const previous = parts.at(-1)?.block;
    if (block.kind === "field" && block.field.label.length === 0 && previous?.kind === "text") {
      parts[parts.length - 1] = { block, caption: previous.spans };
    } else {
      parts.push({ block, caption: [] });
    }
  }
  return parts;
}

/** What the form shows at a time: a fieldset, a field outside of them, or a card. */
export interface Question {
  /** A short name, for its tab. */
  label: string;
  /** What it shows: whole sections, or the part of one that belongs to it. */
  sections: Section[];
  /** By index in the form. */
  fields: number[];
  card?: Card;
}

/** Whether the user can answer a field at all: not when every option is disabled. */
const reachable = (field: Field): boolean =>
  field.kind === "text" || field.other || field.options.some(option => !option.disabled);

const flat = (spans: readonly Span[]): string => spansText(spans).replace(/\s+/g, " ").trim();

/** The name of a control, for want of any text that asks its question. */
export const nameText = (field: Field): string => field.name.replace(/[_-]+/g, " ");

function questionLabel(sections: readonly Section[]): string {
  const asking = sections.find(section => section.blocks.some(block => block.kind === "field"))!;
  if (asking.title.length > 0) return flat(asking.title);
  for (const { block, caption } of sectionParts(asking)) {
    if (block.kind !== "field") continue;
    const { field } = block;
    const lone = field.kind === "choice" && field.options.length === 1 ? field.options[0]!.label : [];
    return flat(field.label) || flat(caption) || flat(lone) || nameText(field);
  }
  return "";
}

function cardLabel(card: Card): string {
  const text = card.blocks.find(block => block.kind === "text");
  return text ? flat(text.spans) : card.name;
}

/**
 * Splits a form into its questions, as omp's own dialog does. The sections
 * before the first question are the intro, which concerns all of them; later
 * ones without a field belong to the question after them, or to the last one.
 */
export function formQuestions(form: Form): { intro: Section[]; questions: Question[] } {
  const intro: Section[] = [];
  const groups: { sections: Section[]; fields: number[] }[] = [];
  let lead: Section[] = [];
  for (const section of form.sections) {
    const { blocks } = section;
    const asked = blocks.flatMap((block, at) =>
      block.kind === "field" ? [{ field: block.field, at, end: Math.max(at + 1, block.optionsEnd ?? 0) }] : [],
    );
    if (asked.length === 0) {
      (groups.length === 0 ? intro : lead).push(section);
      continue;
    }
    // Text between the options of a group stays with it, unless the next field is among them too.
    // A field nobody can answer is no question of its own: it joins the next one.
    const cuts = section.fieldset
      ? []
      : asked.flatMap(({ field, at, end }, index) =>
          reachable(field) ? [end <= (asked[index + 1]?.at ?? blocks.length) ? end : at + 1] : [],
        );
    cuts.splice(-1, 1, blocks.length);
    let start = 0;
    for (const cut of cuts) {
      const part = { ...section, title: start === 0 ? section.title : [], blocks: blocks.slice(start, cut) };
      groups.push({
        sections: [...lead, part],
        fields: part.blocks.flatMap(block => (block.kind === "field" ? [form.fields.indexOf(block.field)] : [])),
      });
      lead = [];
      start = cut;
    }
  }
  groups.at(-1)?.sections.push(...lead);
  const questions: Question[] = [
    ...groups.map(group => ({ ...group, label: questionLabel(group.sections) })),
    ...form.cards.map(card => ({ label: cardLabel(card), sections: [], fields: [], card })),
  ];
  return { intro, questions };
}

export function initialInput(field: Field): FieldInput {
  if (field.kind === "text") return { checked: [], text: field.value, other: false };
  const checked = field.options.flatMap((option, index) => (option.checked && !option.disabled ? [index] : []));
  // Only the last of several preselected radios counts, as in a browser.
  return { checked: field.multi ? checked : checked.slice(-1), text: "", other: false };
}

/** The "Other" answer. omp refuses the value of a disabled option, so that one is no answer. */
function otherAnswer(field: ChoiceField, input: FieldInput): { text: string; disabled: boolean } {
  const text = field.other && input.other ? input.text.trim() : "";
  const same = field.options.filter(option => option.value === text);
  const disabled = same.length > 0 && same.every(option => option.disabled);
  return { text: disabled ? "" : text, disabled };
}

/** What a field submits; undefined when it is left out of the data. */
export function fieldValue(field: Field, input: FieldInput): string | string[] | undefined {
  if (field.kind === "text") return input.text;
  // omp refuses the same value twice.
  const values = new Set(input.checked.map(index => field.options[index]!.value));
  const typed = otherAnswer(field, input).text;
  if (field.multi && field.options.length > 1) return typed ? [...values.add(typed)] : [...values];
  return typed || [...values][0];
}

const isBlank = (value: string | string[]): boolean => (typeof value === "string" ? !value.trim() : value.length === 0);

/** Why an answer may be unwanted. It is shown, not enforced: omp accepts it. */
export function fieldWarning(field: Field, input: FieldInput): string | undefined {
  if (field.kind === "choice" && field.other && input.other) {
    if (!input.text.trim()) return "Enter your other answer";
    if (otherAnswer(field, input).disabled) return "This option is not available";
  }
  const value = fieldValue(field, input);
  if (value === undefined || isBlank(value)) return field.required ? "An answer is required" : undefined;
  if (field.kind === "choice") return undefined;
  const text = String(value);
  if (field.type === "number" || field.type === "range") {
    const parsed = Number(text);
    if (!Number.isFinite(parsed)) return "Must be a number";
    if (field.min !== undefined && parsed < field.min) return `Must be at least ${field.min}`;
    if (field.max !== undefined && parsed > field.max) return `Must be at most ${field.max}`;
  }
  if (field.minLength !== undefined && text.length < field.minLength)
    return `Must be at least ${field.minLength} characters`;
  if (field.maxLength !== undefined && text.length > field.maxLength)
    return `Must be at most ${field.maxLength} characters`;
  if (field.type === "email" && !/^[^\s@]+@[^\s@]+$/.test(text)) return "Must be an email address";
  if (field.type === "url" && !URL.canParse(text)) return "Must be a full URL";
  if (field.pattern) {
    try {
      if (!new RegExp(`^(?:${field.pattern})$`, "v").test(text)) return "Does not match the required format";
    } catch {
      // The model wrote an invalid pattern.
    }
  }
  return undefined;
}

/** Whether every field of a question, or its card, has an answer nothing is wrong with. */
export function isAnswered(
  form: Form,
  question: Question,
  inputs: readonly FieldInput[],
  cards: Readonly<Record<string, boolean>>,
): boolean {
  if (question.card) return question.card.name in cards;
  return question.fields.every(index => {
    const field = form.fields[index]!;
    if (!reachable(field)) return true;
    const value = fieldValue(field, inputs[index]!);
    return value !== undefined && !isBlank(value) && fieldWarning(field, inputs[index]!) === undefined;
  });
}

export function formData(
  form: Form,
  inputs: readonly FieldInput[],
  cards: Readonly<Record<string, boolean>>,
): FormData {
  // No prototype, so a control named "__proto__" is an ordinary key.
  const data: FormData = Object.create(null);
  form.fields.forEach((field, index) => {
    const value = field.name ? fieldValue(field, inputs[index]!) : undefined;
    // Fields may share a name; an empty one must not wipe the answer of another.
    if (value !== undefined && !(isBlank(value) && field.name in data)) data[field.name] = value;
  });
  for (const card of form.cards) if (card.name && card.name in cards) data[card.name] = cards[card.name]!;
  return data;
}
