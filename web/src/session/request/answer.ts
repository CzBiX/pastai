import { createEffect, createMemo, createSignal } from "solid-js";
import { RequestError } from "../../lib/connection";
import type { Request } from "../../protocol.gen";
import { keepSession, tabOf } from "../../state/app";
import type { Session } from "../../state/host";
import { showToast } from "../../state/toast";

export type Answer =
  | { value: string }
  | { confirmed: boolean }
  | { data: Record<string, unknown> }
  | { cancelled: true };

export interface RequestProps {
  session: Session;
  request: Request;
}

export interface Answering {
  /** The answer on its way. It stays set once accepted: the request then goes away by itself. */
  sent: () => Answer | undefined;
  send: (answer: Answer) => void;
}

/** Clicks this soon after the panels moved were meant for what was there before. */
const SETTLE_MS = 350;

export function createAnswering(props: RequestProps): Answering {
  const [sent, setSent] = createSignal<Answer>();
  let movedAt = performance.now();
  // A request that comes or goes, wherever it was answered, moves the others under the pointer.
  const panels = createMemo(() => props.session.data.requests.map(request => request.id).join());
  createEffect(
    () => panels(),
    () => void (movedAt = performance.now()),
  );
  let sending = false;
  // After a lost connection the request may turn out to be handled by our own first try.
  let retried = false;

  const send = async (answer: Answer): Promise<void> => {
    if (sending || performance.now() - movedAt < SETTLE_MS) return;
    sending = true;
    setSent(answer);
    // An answer keeps the tab like a message does.
    keepSession(tabOf(props.session));
    try {
      await props.session.call("answer", { requestId: props.request.id, ...answer });
      return;
    } catch (error) {
      const code = error instanceof RequestError ? error.code : undefined;
      if (code === "already_handled") {
        showToast("info", retried ? "This request was already handled" : "Handled on another device");
        return;
      }
      if (code === "disconnected") {
        retried = true;
        showToast("warning", "Connection lost, try again once it is back");
      } else {
        showToast("error", error instanceof Error ? error.message : String(error));
      }
    }
    sending = false;
    setSent(undefined);
  };
  return { sent, send: answer => void send(answer) };
}
