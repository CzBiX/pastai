import type { TabList, TabsUpdateParams } from "../protocol.gen";
import { type Layout, tabKey, type Tab, tabsUpdate } from "./layout";

/**
 * Tells a daemon which of its tabs are opened and closed here, one change after the other. What it
 * did not get, because it was out of reach, is found again by comparing with what it knew last
 * (`Layout.shared`).
 */
export class TabSync {
  readonly #hostId: string;
  readonly #request: <T>(method: string, params?: object) => Promise<T>;
  readonly #merge: (list: TabList) => void;
  /** Whether the tabs of the daemon arrived over this connection. Older daemons have none. */
  #ready = false;
  #sending = false;
  /** The layout to look at once the change on its way arrived. */
  #next: Layout | undefined;
  /** Tabs the user put in another place. */
  readonly #moved = new Set<string>();

  constructor(
    hostId: string,
    request: <T>(method: string, params?: object) => Promise<T>,
    merge: (list: TabList) => void,
  ) {
    this.#hostId = hostId;
    this.#request = request;
    this.#merge = merge;
  }

  /** The connection is gone, or new: changes wait for `load`. */
  stop(): void {
    this.#ready = false;
    this.#moved.clear();
  }

  async load(): Promise<void> {
    const list = await this.#request<TabList>("tabs.list");
    this.#ready = true;
    this.#merge(list);
  }

  /** The tabs changed on some device. */
  changed(list: TabList): void {
    // Before `load`, its answer will have them.
    if (this.#ready) this.#merge(list);
  }

  /** The next `push` has the new place of a tab. */
  moved(tab: Tab): void {
    if (this.#ready) this.#moved.add(tabKey(tab));
  }

  /** Sends what is open or closed only here. */
  push(layout: Layout): void {
    if (!this.#ready) return;
    if (this.#sending) {
      this.#next = layout;
      return;
    }
    const update = tabsUpdate(layout, this.#hostId, this.#moved);
    if (!update) return;
    this.#moved.clear();
    this.#sending = true;
    void this.#send(update);
  }

  async #send(update: TabsUpdateParams): Promise<void> {
    let sent = true;
    try {
      await this.#request("tabs.update", update);
    } catch {
      // The next change or connection tries again.
      sent = false;
    }
    this.#sending = false;
    const next = this.#next;
    this.#next = undefined;
    // The event with this change came before the answer, so only what is new since is left.
    if (sent && next) this.push(next);
  }
}
