import { App } from "@capacitor/app";
import { SystemBars, SystemBarsStyle } from "@capacitor/core";
import { createEffect, onSettled } from "solid-js";
import { isDark } from "../state/ui";
import { closeTopOverlay } from "../ui/close-on-back";

/** What a browser does for a page and Android's WebView does not. */
export function createAndroid(): void {
  onSettled(() => {
    const listener = App.addListener("backButton", ({ canGoBack }) => {
      if (closeTopOverlay()) return;
      if (canGoBack) history.back();
      // Like Home: the page stays as it is, and connected for as long as Android lets it.
      else void App.minimizeApp();
    });
    return () => void listener.then(({ remove }) => remove());
  });
  // Dark names the background, not the icons on it.
  createEffect(isDark, dark => {
    void SystemBars.setStyle({ style: dark ? SystemBarsStyle.Dark : SystemBarsStyle.Light });
  });
}
