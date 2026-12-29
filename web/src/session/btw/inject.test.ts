import { expect, test } from "vitest";
import { splitInject } from "./inject";

test("an answer without a block is not split", () => {
  expect(splitInject("plain")).toBeUndefined();
  expect(splitInject("</inject> alone")).toBeUndefined();
});

test("a block is taken out of the text around it", () => {
  expect(splitInject("Sure.\n<inject> use tabs </inject>\nDone")).toEqual({
    before: "Sure.\n",
    inject: "use tabs",
    after: "\nDone",
    closed: true,
  });
});

test("the last closed block counts, not a tag mentioned elsewhere", () => {
  expect(splitInject("<inject>a</inject> then <inject>b</inject> and <inject>")).toMatchObject({
    before: "<inject>a</inject> then ",
    inject: "b",
    after: " and <inject>",
  });
  expect(splitInject("<inject>a</inject> <inject/>")).toMatchObject({ before: "<inject>a</inject> ", inject: "" });
  expect(splitInject("<inject /> <inject>b</inject>")).toMatchObject({ before: "<inject /> ", inject: "b" });
});

test("a block that still streams runs to the end", () => {
  expect(splitInject("Ok <inject>half a")).toEqual({ before: "Ok ", inject: "half a", after: "", closed: false });
});
