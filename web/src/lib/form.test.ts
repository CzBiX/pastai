import { expect, test } from "vitest";
import {
  type ChoiceField,
  type FieldInput,
  fieldValue,
  fieldWarning,
  formData,
  formQuestions,
  initialInput,
  isAnswered,
  parseForm,
  sectionParts,
  spansText,
} from "./form";

const choice = (html: string) => parseForm(`<form>${html}</form>`).fields[0] as ChoiceField;
const input = (change: Partial<FieldInput> = {}): FieldInput => ({ checked: [], text: "", other: false, ...change });
const labels = (field: ChoiceField) => field.options.map(option => spansText(option.label));

const DB = `
  <label><input type="radio" name="db" value="pg" checked> Postgres</label>
  <label><input type="radio" name="db" value="lite"> SQLite</label>
  <label><input type="radio" name="db" value="old" disabled> Old</label>`;

test("controls of one name and type are one field, in document order", () => {
  const form = parseForm(`<form>${DB}
    <label><input type="checkbox" name="db" value="x"> X</label>
    <label>Name <input name="n" value="v"></label></form>`);
  expect(form.fields.map(field => [field.kind, field.name])).toEqual([
    ["choice", "db"],
    ["choice", "db"],
    ["text", "n"],
  ]);
  expect(labels(form.fields[0] as ChoiceField)).toEqual(["Postgres", "SQLite", "Old"]);
});

test("only groups of two or more without their own Other take a free answer", () => {
  expect(choice(DB).other).toBe(true);
  expect(choice(`<label><input type="checkbox" name="a"> A</label>`).other).toBe(false);
  expect(
    choice(
      `<label><input type="radio" name="a" value="1"> A</label><label><input type="radio" name="a" value="2"> Other thing</label>`,
    ).other,
  ).toBe(false);
  expect(choice(`<select name="a"><option>1</option><option>2</option></select>`).other).toBe(false);
});

test("a free answer replaces a radio and joins checkboxes", () => {
  const radio = choice(DB);
  expect(fieldValue(radio, input({ other: true, text: " mysql " }))).toBe("mysql");
  expect(fieldValue(radio, input({ checked: [1], text: "left over" }))).toBe("lite");
  const boxes = choice(DB.replaceAll("radio", "checkbox"));
  expect(fieldValue(boxes, input({ checked: [0], other: true, text: "mysql" }))).toEqual(["pg", "mysql"]);
  expect(fieldValue(boxes, input({ checked: [0], other: true, text: "pg" }))).toEqual(["pg"]);
});

test("the value of a disabled option is never sent, and the user is told", () => {
  for (const html of [DB, DB.replaceAll("radio", "checkbox")]) {
    const field = choice(html);
    const typed = input({ other: true, text: "old" });
    expect(fieldValue(field, typed)).toEqual(field.multi ? [] : undefined);
    expect(fieldWarning(field, typed)).toBeTruthy();
  }
  expect(
    initialInput(
      choice(
        `<input type="checkbox" name="a" value="1" checked disabled><input type="checkbox" name="a" value="2" checked>`,
      ),
    ).checked,
  ).toEqual([1]);
});

test("groups submit arrays, single choices a string or nothing", () => {
  const lone = choice(`<label><input type="checkbox" name="a" value="yes"> A</label>`);
  expect(fieldValue(lone, input({ checked: [0] }))).toBe("yes");
  expect(fieldValue(lone, input())).toBeUndefined();
  const select = choice(`<select name="s" multiple><option>1</option><option>2</option></select>`);
  expect(fieldValue(select, input())).toEqual([]);
  expect(fieldValue(select, input({ checked: [1] }))).toEqual(["2"]);
  // Two options of the same value: omp refuses a repeated value.
  const twice = choice(`<input type="checkbox" name="a" value="1"><input type="checkbox" name="a" value="1">`);
  expect(fieldValue(twice, input({ checked: [0, 1] }))).toEqual(["1"]);
});

test("preselection follows the browser", () => {
  expect(
    initialInput(choice(`<select name="s"><option disabled>-</option><option>1</option></select>`)).checked,
  ).toEqual([1]);
  expect(
    initialInput(choice(`<select name="s"><option disabled selected>-</option><option>1</option></select>`)).checked,
  ).toEqual([]);
  expect(
    initialInput(
      choice(`<input type="radio" name="a" value="1" checked><input type="radio" name="a" value="2" checked>`),
    ).checked,
  ).toEqual([1]);
});

test("warnings", () => {
  const field = (html: string) => parseForm(html).fields[0]!;
  const warns = (html: string, text: string) => fieldWarning(field(html), input({ text })) !== undefined;
  expect(warns(`<input name="a">`, "")).toBe(false);
  expect(warns(`<input name="a" required>`, "  ")).toBe(true);
  expect(warns(`<input name="a" type="number" min="1" max="5">`, "3")).toBe(false);
  expect(warns(`<input name="a" type="number" min="1" max="5">`, "9")).toBe(true);
  expect(warns(`<input name="a" type="number">`, "many")).toBe(true);
  expect(warns(`<input name="a" type="email">`, "me")).toBe(true);
  expect(warns(`<input name="a" pattern="[a-z]+">`, "abc")).toBe(false);
  expect(warns(`<input name="a" pattern="[a-z]+">`, "abc1")).toBe(true);
  expect(warns(`<input name="a" pattern="[">`, "abc")).toBe(false);
  const radio = choice(DB.replace("name", "required name").replace("checked", ""));
  expect(fieldWarning(radio, input())).toBeTruthy();
  expect(fieldWarning(radio, input({ other: true }))).toBeTruthy();
  expect(fieldWarning(radio, input({ checked: [0] }))).toBeUndefined();
});

test("data holds named answers, and cards only when answered", () => {
  const form =
    parseForm(`<form><input name="a" value="1"><input value="unnamed"><input type="hidden" name="h" value="x">
    <booldeck yes=" Fix  it "><card name="c1"><p>One</p></card><card name="c2" no="Later"><p>Two</p><input name="inside"></card></booldeck></form>`);
  const inputs = form.fields.map(initialInput);
  expect({ ...formData(form, inputs, { c2: false, stray: true }) }).toEqual({ a: "1", c2: false });
  expect(form.cards.map(card => [card.yes, card.no])).toEqual([
    ["Fix it", "No"],
    ["Fix it", "Later"],
  ]);
});

test("an empty field does not wipe the answer of another with its name", () => {
  const form = parseForm(`<form>${DB}<input name="db"></form>`);
  expect({ ...formData(form, form.fields.map(initialInput), {}) }).toEqual({ db: "pg" });
});

test("a field named like an object property is an ordinary key", () => {
  const form = parseForm(`<input name="__proto__" value="x">`);
  const data = formData(form, form.fields.map(initialInput), {});
  expect(Object.keys(data)).toEqual(["__proto__"]);
  expect(JSON.stringify({ ...data })).toBe(`{"__proto__":"x"}`);
});

test("fieldsets are sections, and the text before a group asks its question", () => {
  const form = parseForm(
    `<form><p>Intro</p><fieldset><legend>Store</legend><p>Which <code>db</code>?</p>${DB}</fieldset><p>End</p></form>`,
  );
  expect(form.sections.map(section => spansText(section.title))).toEqual(["", "Store", ""]);
  const parts = sectionParts(form.sections[1]!);
  expect(parts).toHaveLength(1);
  expect(parts[0]!.caption).toEqual([{ text: "Which " }, { text: "db", style: "code" }, { text: "?" }]);
});

test("a fieldset, a field outside of them and a card are a question each", () => {
  const form = parseForm(`<form><fieldset><p>Context</p></fieldset>
    <fieldset><legend>Store</legend>${DB}<label>Notes <input name="notes"></label></fieldset>
    <p>About the rest</p><hr><p>Which cache?</p>
    <input type="radio" name="c" value="1"><p>Fast</p><input type="radio" name="c" value="2"><p>Small</p>
    <label>Port <input name="port" value="80"></label>
    <fieldset><p>Closing words</p></fieldset>
    <booldeck><card name="k"><p>Ship it?</p></card></booldeck></form>`);
  const { intro, questions } = formQuestions(form);
  expect(intro.map(section => section.blocks.length)).toEqual([1]);
  expect(questions.map(question => [question.label, question.fields])).toEqual([
    ["Store", [0, 1]],
    ["Which cache?", [2]],
    ["Port", [3]],
    ["Ship it?", []],
  ]);
  const texts = (at: number) =>
    questions[at]!.sections.flatMap(section =>
      section.blocks.flatMap(block => (block.kind === "text" ? [spansText(block.spans)] : [])),
    );
  // What stands between the options stays with them.
  expect(texts(1)).toEqual(["About the rest", "Which cache?", "Fast"]);
  expect(texts(2)).toEqual(["Small", "Closing words"]);

  const inputs = form.fields.map(initialInput);
  const answered = (cards = {}) => questions.map(question => isAnswered(form, question, inputs, cards));
  expect(answered()).toEqual([false, false, true, false]);
  inputs[1]!.text = "none";
  expect(answered({ k: false })).toEqual([true, false, true, true]);
});

test("a field without an option to choose joins the next question", () => {
  const disabled = `<p>Gone</p><input type="checkbox" name="x" value="1" disabled>`;
  const fields = (html: string) => formQuestions(parseForm(html)).questions.map(question => question.fields);
  expect(fields(`${disabled}<input name="a"><input name="b">`)).toEqual([[0, 1], [2]]);
  expect(fields(`<input name="a">${disabled}`)).toEqual([[0, 1]]);
  expect(fields(disabled)).toEqual([[0]]);
  expect(fields(`<p>Nothing asked</p>`)).toEqual([]);
});

test("the text before a control without a label asks its question", () => {
  const names = (html: string) => formQuestions(parseForm(html)).questions.map(question => question.label);
  expect(names(`<p>What is it called?</p><input name="n"><input name="log_level">`)).toEqual([
    "What is it called?",
    "log level",
  ]);
  expect(names(`<label><input type="checkbox" name="ok"> I agree</label>`)).toEqual(["I agree"]);
});

test("in a table, rows label the options of a group and headers the cells of a matrix", () => {
  const rows = parseForm(`<table><tr><th>Pick</th><th>Store</th></tr>
    <tr><td><input type="radio" name="s" value="a"></td><td>Redis</td></tr>
    <tr><td><input type="radio" name="s" value="b"></td><td>Other store</td></tr></table>`);
  expect(labels(rows.fields[0] as ChoiceField)).toEqual(["Redis", "Other store"]);
  expect(rows.fields[0]).toMatchObject({ other: false });
  const matrix = parseForm(`<table><tr><th>Finding</th><th>Fix</th><th>Skip</th></tr>
    <tr><td>One</td><td><input type="radio" name="f1" value="fix"></td><td><input type="radio" name="f1" value="skip"></td></tr></table>`);
  expect(labels(matrix.fields[0] as ChoiceField)).toEqual(["Fix", "Skip"]);
  expect(matrix.sections[0]!.blocks[0]).toMatchObject({ kind: "text", spans: [{ text: "One" }] });
});

test("markup outside the known blocks is dropped or becomes text", () => {
  const form =
    parseForm(`<form onsubmit="x()"><script>alert(1)</script><style>*{}</style><iframe srcdoc="framed"></iframe>
    <p onclick="x()">Hi <a href="javascript:alert(1)">link</a> &lt;img src=x onerror=alert(1)&gt;</p>
    <input name="n" value='"><img src=x onerror=alert(1)>' onfocus="x()"><button>Go</button><input type="file" name="f">
    <svg onload="x()"><script>alert(1)</script></svg></form>`);
  const { blocks } = form.sections[0]!;
  expect(blocks.map(block => block.kind)).toEqual(["text", "field", "image"]);
  expect(blocks[0]).toEqual({
    kind: "text",
    heading: false,
    spans: [{ text: "Hi link <img src=x onerror=alert(1)>" }],
  });
  expect(form.fields).toHaveLength(1);
  expect(form.fields[0]).toMatchObject({ value: '"><img src=x onerror=alert(1)>' });
  // An svg is only ever used as an image, where it cannot run anything.
  expect(blocks[2]).toMatchObject({ src: expect.stringMatching(/^data:image\/svg\+xml,/) });
});
