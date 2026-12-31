import solid from "@solidjs/vite-plugin";
import tailwindcss from "@tailwindcss/vite";
import { VitePWA } from "vite-plugin-pwa";
import type { Plugin } from "vite";
import { defineConfig } from "vitest/config";

declare const process: { env: Record<string, string | undefined> };

/**
 * Opens every page of `just dev` as a pair link. Only for its throwaway daemon:
 * whoever can load the page gets the token.
 */
function pairLink(token: string | undefined): Plugin {
  return {
    name: "pastai-pair-link",
    apply: "serve",
    transformIndexHtml: () =>
      token
        ? [
            {
              tag: "script",
              children: `if (!location.hash) history.replaceState(history.state, "", ${JSON.stringify(`#pair=${token}`)});`,
              injectTo: "head-prepend",
            },
          ]
        : [],
  };
}

/** The Content-Security-Policy of the daemon (internal/server/server.go), for the page that no daemon serves. */
function contentPolicy(): Plugin {
  return {
    name: "pastai-content-policy",
    apply: (_, { mode }) => mode === "android",
    transformIndexHtml: () => [
      {
        tag: "meta",
        attrs: {
          "http-equiv": "Content-Security-Policy",
          content:
            "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src * data: blob:; " +
            "connect-src *; object-src 'none'; base-uri 'none'; form-action 'none'",
        },
        injectTo: "head-prepend",
      },
    ],
  };
}

/** `--mode android` builds the page inside the Android app, see capacitor.config.ts. */
export default defineConfig(({ mode }) => ({
  plugins: [
    solid(),
    tailwindcss(),
    pairLink(process.env.PASTAI_PAIR_TOKEN),
    contentPolicy(),
    VitePWA({
      // The app has its files with it: a cache would keep those of the version before.
      disable: mode === "android",
      registerType: "autoUpdate",
      includeAssets: ["icon.svg", "icon-192.png"],
      manifest: {
        id: "/",
        name: "Pastai",
        short_name: "Pastai",
        description: "Use omp in the browser",
        lang: "en",
        start_url: "/",
        display: "standalone",
        background_color: "#181B1A",
        theme_color: "#181B1A",
        icons: [
          { src: "/icon-192.png", sizes: "192x192", type: "image/png" },
          { src: "/icon-512.png", sizes: "512x512", type: "image/png" },
          // Chrome on macOS cuts a maskable icon to about its middle 80%, hence a smaller drawing.
          { src: "/icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
        ],
      },
      workbox: {
        // Loaded when needed: there is one for each language of the editor.
        globIgnores: ["assets/lazy/**"],
        runtimeCaching: [
          {
            urlPattern: ({ sameOrigin, url }) => sameOrigin && url.pathname.startsWith("/assets/lazy/"),
            handler: "CacheFirst",
            options: { cacheName: "lazy", expiration: { maxEntries: 100 } },
          },
        ],
        navigateFallback: "/index.html",
        globPatterns: ["**/*.{js,css,html,svg,png,woff2}"],
        importScripts: ["/notifications.js"],
      },
    }),
  ],
  // The daemon of `just dev` and `just run` logs to the same terminal, including the pairing link.
  clearScreen: false,
  // Vite locks this directory, so `just dev` and `just run` need one each to run side by side.
  cacheDir: process.env.VITE_CACHE_DIR,
  build: {
    outDir: mode === "android" ? "dist-android" : "dist",
    rolldownOptions: {
      input: mode === "android" ? ["index.html", "old-webview.html"] : "index.html",
      // Keeps Capacitor out of the page for browsers, which imports it without using it.
      treeshake: { moduleSideEffects: [{ test: /\/node_modules\/@capacitor\//, sideEffects: false }] },
      output: {
        chunkFileNames: ({ moduleIds }) =>
          moduleIds.some(id => /\/node_modules\/@(?:codemirror|lezer|xterm)\//.test(id))
            ? "assets/lazy/[name]-[hash].js"
            : "assets/[name]-[hash].js",
      },
    },
  },
  server: {
    proxy: { "/ws": { target: `http://${process.env.PASTAI_DAEMON ?? "127.0.0.1:7717"}`, ws: true } },
    // Vite reloads the page for any changed HTML file below its root, also for the copies in the Android build.
    watch: { ignored: ["**/web/android/**", "**/web/dist-android/**"] },
  },
  test: { environment: "happy-dom", setupFiles: ["src/test-setup.ts"] },
}));
