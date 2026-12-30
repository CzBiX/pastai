import { Clipboard } from "@capacitor/clipboard";
import { inApp } from "./android";

/** The text to paste. A WebView never lets a page read the clipboard, so the app does it. */
export async function readClipboard(): Promise<string> {
  if (inApp) {
    const { type, value } = await Clipboard.read();
    return type.startsWith("text/") ? value : "";
  }
  if (!navigator.clipboard) throw new Error("The browser only lets a page paste over HTTPS");
  return navigator.clipboard.readText();
}
