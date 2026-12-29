import { expect, test } from "vitest";
import { predictionRest, settleSpace, wordQuery, wordRest } from "./ghost";

test("a draft shows the rest of the first prediction it starts", () => {
  const predictions = ["run the tests", "run the linter"];
  expect(predictionRest(predictions, "")).toBe("run the tests");
  expect(predictionRest(predictions, "run the l")).toBe("inter");
  expect(predictionRest(predictions, "run the tests")).toBeUndefined();
  expect(predictionRest(predictions, "Run")).toBeUndefined();
});

test("a completion stays while its word is typed", () => {
  const word = { before: "please re", suffix: "view" };
  expect(wordRest(word, "please re")).toBe("view");
  expect(wordRest(word, "please revi")).toBe("ew");
  expect(wordRest(word, "please review")).toBeUndefined();
  expect(wordRest(word, "please rex")).toBeUndefined();
  expect(wordRest(word, "please r")).toBeUndefined();
});

test("only a word at the end of a line is completed", () => {
  expect(wordQuery("one tw\nthree", 6)).toBe("one tw");
  expect(wordQuery("继续", 2)).toBe("继续");
  expect(wordQuery("one two", 5)).toBeUndefined();
  expect(wordQuery("one ", 4)).toBeUndefined();
  expect(wordQuery("/mod", 4)).toBeUndefined();
  expect(wordQuery("!gi", 3)).toBeUndefined();
});

test("the added space gives way to a space and to closing punctuation", () => {
  const space = { draft: "review \nmore", end: 7 };
  expect(settleSpace(space, "review  \nmore", 8)).toBe(7);
  expect(settleSpace(space, "review ,\nmore", 8)).toBe(6);
  expect(settleSpace(space, "review ，\nmore", 8)).toBe(6);
  expect(settleSpace(space, "review a\nmore", 8)).toBeUndefined();
  expect(settleSpace(space, "review \nmore,", 13)).toBeUndefined();
});
