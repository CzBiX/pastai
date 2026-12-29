import { createSignal } from "solid-js";
import type { AccountLimits, LimitsResult } from "../protocol.gen";

/** How much of their providers' limits omp's accounts used. The last answer stays while a new one is on its way. */
export class AccountUsage {
  /** Undefined until the first answer. */
  readonly accounts: () => AccountLimits[] | undefined;
  /** The last request failed. */
  readonly failed: () => boolean;
  /** A request is on its way. */
  readonly loading: () => boolean;
  readonly #request: () => Promise<LimitsResult>;
  readonly #setAccounts: (accounts: AccountLimits[]) => void;
  readonly #setFailed: (failed: boolean) => void;
  readonly #setLoading: (loading: boolean) => void;
  /** Like `loading`, but readable right after a write. */
  #busy = false;
  #loadedAt = 0;

  constructor(request: () => Promise<LimitsResult>) {
    this.#request = request;
    const [accounts, setAccounts] = createSignal<AccountLimits[]>();
    this.accounts = accounts;
    this.#setAccounts = value => setAccounts(value);
    const [failed, setFailed] = createSignal(false);
    this.failed = failed;
    this.#setFailed = value => setFailed(value);
    const [loading, setLoading] = createSignal(false);
    this.loading = loading;
    this.#setLoading = value => setLoading(value);
  }

  /** Asks again, unless the last answer is younger than `maxAge` milliseconds. Never rejects. */
  async refresh(maxAge = 0): Promise<void> {
    if (this.#busy || Date.now() - this.#loadedAt < maxAge) return;
    this.#busy = true;
    this.#setLoading(true);
    try {
      const { accounts } = await this.#request();
      this.#loadedAt = Date.now();
      this.#setAccounts(accounts);
      this.#setFailed(false);
    } catch {
      this.#setFailed(true);
    } finally {
      this.#busy = false;
      this.#setLoading(false);
    }
  }
}
