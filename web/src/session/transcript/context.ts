import { createContext, type Store } from "solid-js";
import type { Item } from "../../protocol.gen";
import type { Session } from "../../state/host";

/** What the rows of one transcript share; it outlives rows that scroll out of the page. */
export interface TranscriptState {
  session: Session;
  /** The agent works or waits for an answer. */
  busy: () => boolean;
  atEnd: () => boolean;
  /** Whether a collapsible part is open; `initial` until someone toggles it. */
  isOpen: (key: string, initial?: boolean) => boolean;
  /** `anchor` keeps its place on screen. */
  setOpen: (key: string, open: boolean, anchor?: Element) => void;
  /** Items whose cut texts were loaded in full. */
  full: Store<Record<string, Item>>;
  loadFull: (itemId: string, anchor: Element) => Promise<void>;
  zoom: (url: string) => void;
  /** Shows what is before the last /clear, or hides it again. */
  revealed: () => boolean;
  reveal: (clearId: string | undefined) => void;
  switching: () => boolean;
  /** Shows the branch that starts at an item, with its switch where that of `button` is. */
  switchBranch: (itemId: string, button: HTMLElement) => Promise<void>;
}

export const TranscriptContext = createContext<TranscriptState>();
