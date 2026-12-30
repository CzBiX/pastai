import { flush } from "solid-js";
import { beforeEach, expect, test, vi } from "vitest";

const COMMANDS = [["compact"], ["model", "models"], ["fork"], ["close"]];

/** Loads the module anew, as a reload or another window does: it reads the stored list only then. */
async function open() {
  vi.resetModules();
  const { byLastUse, rememberCommand } = await import("./recent-commands");
  return {
    use: (text: string) => {
      rememberCommand(text);
      flush();
    },
    order: () => byLastUse(COMMANDS, names => names).map(names => names[0]),
  };
}

beforeEach(() => localStorage.clear());

test("lists the last used command first, and unused ones in their own order", async () => {
  const { use, order } = await open();
  expect(order()).toEqual(["compact", "model", "fork", "close"]);
  use("/close");
  use("/fork");
  use("/close");
  expect(order()).toEqual(["close", "fork", "compact", "model"]);
});

test("counts an alias and a command with arguments as a use", async () => {
  const { use, order } = await open();
  use("/fork\nnow");
  use("/models opus");
  expect(order()).toEqual(["model", "fork", "compact", "close"]);
});

test("ignores messages and paths", async () => {
  const { use } = await open();
  use("close /fork");
  use("/fork/a.ts is wrong");
  use("/");
  expect(localStorage).toHaveLength(0);
});

test("keeps the order after a reload, and what another window used", async () => {
  const first = await open();
  const second = await open();
  first.use("/fork");
  second.use("/close");
  expect((await open()).order()).toEqual(["close", "fork", "compact", "model"]);
});

test("starts over when the stored list is broken", async () => {
  localStorage.setItem("pastai.recent-commands", "{");
  expect((await open()).order()).toEqual(["compact", "model", "fork", "close"]);
});
