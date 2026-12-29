import { UnicodeGraphemesAddon } from "@xterm/addon-unicode-graphemes";
import type { ITerminalAddon, IUnicodeVersionProvider, Terminal } from "@xterm/xterm";

/** Where xterm.js keeps the width in the properties of a character. */
const WIDTH_SHIFT = 1;
const WIDTH_MASK = 3 << WIDTH_SHIFT;

const isEmoji = (code: number): boolean =>
  code >= 0x1f000 && /^\p{Emoji_Presentation}$/u.test(String.fromCodePoint(code));

/**
 * Has the terminal count cells like the programs in it: what looks like one character, such as ⚠️ or a flag, takes two.
 * The tables of the addon end with Unicode 13, so newer emoji are taken from the browser.
 */
export class WidthAddon implements ITerminalAddon {
  activate(terminal: Terminal): void {
    // The addon does not export its provider.
    const register = (provider: IUnicodeVersionProvider & { charProperties(code: number, before: number): number }) => {
      if (provider.version !== "15-graphemes") return;
      terminal.unicode.register({
        version: "pastai",
        wcwidth: code => (isEmoji(code) ? 2 : provider.wcwidth(code)),
        charProperties: (code: number, before: number) => {
          const properties = provider.charProperties(code, before);
          return isEmoji(code) ? (properties & ~WIDTH_MASK) | (2 << WIDTH_SHIFT) : properties;
        },
      } as IUnicodeVersionProvider);
    };
    new UnicodeGraphemesAddon().activate({ unicode: { register, activeVersion: "" } } as unknown as Terminal);
    terminal.unicode.activeVersion = "pastai";
  }

  dispose(): void {}
}
