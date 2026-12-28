import { createEffect, createMemo, createSignal, snapshot } from "solid-js";
import type { Block, Item } from "../../protocol.gen";
import type { Session } from "../../state/host";
import type { RequestProps } from "./answer";
import { createDraft } from "./draft";

export interface WholeCall {
  /** The call with all its arguments, or with cut ones until the rest arrived. */
  call: () => Block | undefined;
  /** Whether arguments are still missing, and loading them failed. */
  missing: () => "loading" | "failed" | undefined;
  retry: () => void;
}

/** The block of a tool call, and the item it is in unless it still streams. */
function findCall(session: Session, toolCallId: string | undefined): { block: Block; itemId?: string } | undefined {
  if (!toolCallId) return undefined;
  const isCall = (block: Block) => block.type === "tool" && block.toolCallId === toolCallId;
  const live = session.data.live?.blocks.find(isCall);
  if (live) return { block: live };
  const { items } = session.data;
  for (let at = items.length - 1; at >= 0; at--) {
    const block = items[at]!.blocks?.find(isCall);
    if (block) return { block, itemId: items[at]!.id };
  }
  return undefined;
}

/** Where the rest of a cut call is, and where to put it. */
interface Source {
  session: Session;
  toolCallId: string;
  itemId: string;
  keep: (block: Block) => void;
}

/**
 * The tool call a request asks about, in full. Transcript items carry long
 * arguments cut, streamed messages do not: what was seen whole is kept, else
 * the rest is loaded.
 */
export function createWholeCall(props: RequestProps): WholeCall {
  const draft = createDraft(props, () => {
    const [kept, setKept] = createSignal<Block>();
    return { kept, keep: (block: Block) => void setKept(() => block) };
  });
  const [failed, setFailed] = createSignal(false);
  const found = createMemo(() => findCall(props.session, props.request.toolCallId));

  const whole = createMemo(() => {
    const block = found()?.block;
    return block?.args && !block.truncated ? block : undefined;
  });
  createEffect(
    () => {
      const block = whole();
      return { block: block && snapshot(block), keep: draft().keep };
    },
    ({ block, keep }) => {
      if (block) keep(block);
    },
  );

  const source = createMemo<Source | undefined>(
    () => {
      const call = found();
      if (!call?.block.truncated || !call.itemId || draft().kept()) return undefined;
      return { session: props.session, toolCallId: call.block.toolCallId!, itemId: call.itemId, keep: draft().keep };
    },
    { equals: (a, b) => a?.itemId === b?.itemId },
  );
  const load = async ({ session, toolCallId, itemId, keep }: Source): Promise<void> => {
    setFailed(false);
    try {
      const item = await session.call<Item>("item", { itemId });
      const block = item.blocks?.find(other => other.toolCallId === toolCallId);
      if (block && !block.truncated) keep(block);
      else setFailed(true);
    } catch {
      setFailed(true);
    }
  };
  createEffect(
    () => source(),
    from => {
      if (from) void load(from);
    },
  );

  return {
    call: () => draft().kept() ?? found()?.block,
    missing: () => (source() ? (failed() ? "failed" : "loading") : undefined),
    retry: () => {
      const from = source();
      if (from) void load(from);
    },
  };
}
