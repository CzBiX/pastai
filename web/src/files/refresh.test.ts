import { createRoot, createSignal, flush } from "solid-js";
import { expect, test } from "vitest";
import { ChangeFeed } from "../state/change-feed";
import type { Host } from "../state/host";
import { createRefresh } from "./refresh";

test("an answer for what was shown before is not taken", async () => {
  const host = { connection: { status: () => "online" }, changes: new ChangeFeed() } as unknown as Host;
  const [base, setBase] = createSignal("old");
  const answer: Record<string, () => void> = {};
  let shown = "";
  const dispose = createRoot(end => {
    createRefresh(
      () => ({ host, cwd: "/w", base: base() }),
      async ({ base: asked }, isCurrent) => {
        await new Promise<void>(resolve => (answer[asked] = resolve));
        if (isCurrent()) shown = asked;
      },
    );
    return end;
  });
  flush();
  setBase("new");
  flush();
  answer.new!();
  await Promise.resolve();
  answer.old!();
  await new Promise(resolve => setTimeout(resolve));
  expect(shown).toBe("new");
  dispose();
});
