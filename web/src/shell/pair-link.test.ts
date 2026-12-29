import { expect, test } from "vitest";
import { parseLink } from "./pair-link";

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
