import { createMemo, untrack } from "solid-js";
import type { Session } from "../../state/host";
import type { RequestProps } from "./answer";

const drafts = new WeakMap<Session, Map<string, unknown>>();

/** What the user entered for a request. Kept outside the panel, so it survives switching tabs. */
export function createDraft<T>(props: RequestProps, create: () => T): () => T {
  return createMemo(() => {
    const { session } = props;
    const { id } = props.request;
    return untrack(() => {
      const kept = drafts.get(session) ?? new Map<string, unknown>();
      drafts.set(session, kept);
      if (!kept.has(id)) {
        for (const old of kept.keys()) if (!session.data.requests.some(request => request.id === old)) kept.delete(old);
        kept.set(id, create());
      }
      return kept.get(id) as T;
    });
  });
}
