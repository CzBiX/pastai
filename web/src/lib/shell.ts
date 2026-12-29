/** A draft that starts with `!` runs in the shell, as in omp; the rules are those of `shellCommand` in the daemon. */
export interface ShellDraft {
  /** Empty while there is only the mark; that is sent as a message. */
  command: string;
  /** `!!`: the model does not see it. */
  excluded: boolean;
}

export function shellDraft(draft: string): ShellDraft | undefined {
  const [, mark, command] = /^\s*(!!?)([^]*)$/.exec(draft) ?? [];
  return mark === undefined ? undefined : { command: command!.trim(), excluded: mark === "!!" };
}
