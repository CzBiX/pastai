import { createSignal } from "solid-js";
import type {
  AbortResult,
  DequeueResult,
  ForkResult,
  QueueParams,
  RestoredImage,
  RestoredMessage,
} from "../../protocol.gen";
import { keepTab, openSession, tabOf } from "../../state/app";
import type { Attachment, Host, Session } from "../../state/host";
import { sessionTab } from "../../state/layout";
import { attempt, showToast } from "../../state/toast";

function toAttachment({ mime, data }: RestoredImage): Attachment {
  const file = new Blob([Uint8Array.fromBase64(data)], { type: mime });
  return { file, name: "Image", url: URL.createObjectURL(file) };
}

/** Puts messages omp gave back in front of the draft. */
function takeBack(session: Session, messages: RestoredMessage[]): void {
  session.prepend(
    messages.map(message => message.text),
    messages.flatMap(message => message.images ?? []).map(toAttachment),
  );
}

/** Goes back to before a user message, which replaces the draft as in omp; false when that failed. */
export async function rewind(session: Session, itemId: string): Promise<boolean> {
  const message = await attempt(session.call<RestoredMessage>("rewind", { itemId }));
  if (!message) return false;
  for (const { url } of session.attachments()) URL.revokeObjectURL(url);
  session.setDraft(message.text);
  session.setAttachments((message.images ?? []).map(toAttachment));
  return true;
}

/** Copies a session, up to a reply if one is given, and opens the copy; false when that failed. */
export async function fork(host: Host, sessionId: string, itemId?: string): Promise<boolean> {
  showToast("info", "Forking session…");
  const copy = await attempt(host.request<ForkResult>("session.fork", { sessionId, itemId }));
  if (!copy) return false;
  openSession(host.id, copy.sessionId);
  keepTab(sessionTab(host.id, copy.sessionId));
  return true;
}

/** Sends the draft, which keeps the tab, and follows it when it opened another session. */
export async function send(session: Session, followUp: boolean, columns?: number): Promise<void> {
  keepTab(tabOf(session));
  const sessionId = await session.send(followUp, columns);
  if (sessionId) openSession(session.host.id, sessionId, session);
}

/** Stops turns; queued messages come back into the draft. */
export function createStop() {
  const [stopping, setStopping] = createSignal(false);
  const stop = async (session: Session): Promise<void> => {
    if (stopping()) return;
    setStopping(true);
    const result = await attempt(session.call<AbortResult>("abort"));
    if (result?.restored?.length) takeBack(session, result.restored);
    setStopping(false);
  };
  return { stopping, stop };
}

/** Takes a message out of the queue; undefined when it was too late. */
export function removeQueued(
  session: Session,
  message: string,
  queue: QueueParams["queue"],
): Promise<DequeueResult | undefined> {
  return attempt(session.call<DequeueResult>("queue.remove", { message, queue }));
}

/** Moves a queued message into the draft; false when it was too late. */
export async function editQueued(session: Session, message: string, queue: QueueParams["queue"]): Promise<boolean> {
  const result = await removeQueued(session, message, queue);
  if (!result) return false;
  takeBack(session, [{ text: message, images: result.images }]);
  if (result.imagesDropped)
    showToast("warning", "The images in the message were too large to restore. Add them again.");
  return true;
}
