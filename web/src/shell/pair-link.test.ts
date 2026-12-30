import { expect, test } from "vitest";
import { parseLink, parseTarget } from "./pair-link";

test("a pair link says where the host is, whatever page of it was copied", () => {
  expect(parseLink(" https://box.example.com/#pair=a-b_c \n")).toEqual({
    url: "https://box.example.com",
    token: "a-b_c",
  });
  expect(parseLink("http://192.168.1.5:7717/h/x/session/y#pair=t")).toEqual({
    url: "http://192.168.1.5:7717",
    token: "t",
  });
});

test("without an address or a token there is no host to add", () => {
  for (const text of [
    "",
    "token",
    "box.example.com/#pair=t",
    "https://box.example.com/",
    "https://box.example.com/#pair=",
    "box:7717/#pair=t",
  ])
    expect(parseLink(text), text).toBeUndefined();
});

test("a link pairs with its own address, a token alone with the host of the form", () => {
  const url = "https://box.example.com";
  expect(parseTarget("http://localhost:7717/#pair=t", url)).toEqual({ url: "http://localhost:7717", token: "t" });
  expect(parseTarget(" a-b_c ", url)).toEqual({ url, token: "a-b_c" });
  expect(parseTarget("abc%zz", url)).toEqual({ url, token: "abc%zz" });
  expect(parseTarget("token")).toBeUndefined();
});

test("an incomplete link is not taken for a token", () => {
  for (const text of [
    "",
    " ",
    "localhost:7717/#pair=t",
    "#pair=t",
    "http://localhost:7717/",
    "http://localhost:7717/#pair=",
  ])
    expect(parseTarget(text, "https://box.example.com"), text).toBeUndefined();
});
