import { createSignal } from "solid-js";
import type { AbortResult, DequeueResult, QueueParams, RestoredMessage } from "../../protocol.gen";
import { openSession } from "../../state/app";
import type { Session } from "../../state/host";
import { attempt, showToast } from "../../state/toast";

/** Puts messages omp gave back in front of the draft. */
function takeBack(session: Session, messages: RestoredMessage[]): void {
  const images = messages
    .flatMap(message => message.images ?? [])
    .map(({ mime, data }) => {
      const file = new Blob([Uint8Array.fromBase64(data)], { type: mime });
      return { file, name: "Image", url: URL.createObjectURL(file) };
    });
  session.prepend(
    messages.map(message => message.text),
    images,
  );
}

/** Sends the draft and follows it when it opened another session. */
export async function send(session: Session, followUp: boolean): Promise<void> {
  const sessionId = await session.send(followUp);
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
