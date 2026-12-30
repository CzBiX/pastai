import { expect, test } from "vitest";
import { detectDelimiter, parseCsv } from "./csv";

test("quoted fields keep separators, line breaks and quotes", () => {
  expect(parseCsv('a,b\n"1,5","say ""hi""\nthere"\n"",x\n')).toEqual([
    ["a", "b"],
    ["1,5", 'say "hi"\nthere'],
    ["", "x"],
  ]);
});

test("a quote inside of a field or never closed is an ordinary character", () => {
  expect(parseCsv('size,name\n5" pipe,x\n"open,y\nz,1')).toEqual([
    ["size", "name"],
    ['5" pipe', "x"],
    ['"open', "y"],
    ["z", "1"],
  ]);
});

test("empty fields count, empty lines do not, whatever ends a line", () => {
  expect(parseCsv("\uFEFFa,b,\r\n\r\n,,\r1,2,3\n\n")).toEqual([
    ["a", "b", ""],
    ["", "", ""],
    ["1", "2", "3"],
  ]);
  expect(parseCsv("a,b\n1,")).toEqual([
    ["a", "b"],
    ["1", ""],
  ]);
  expect(parseCsv('a\n""\nb')).toEqual([["a"], [""], ["b"]]);
  expect(parseCsv("")).toEqual([]);
});

test("the delimiter is found in the first line, outside of quotes", () => {
  expect(detectDelimiter('\n"a,b,c";d;e\n1,2,3,4,5')).toBe(";");
  expect(detectDelimiter("a\tb, c\td")).toBe("\t");
  expect(detectDelimiter("one")).toBe(",");
  expect(parseCsv("a,b\tc", "\t")).toEqual([["a,b", "c"]]);
});
