import solid from "@solidjs/vite-plugin";
import tailwindcss from "@tailwindcss/vite";
import { VitePWA } from "vite-plugin-pwa";
import { defineConfig } from "vitest/config";

declare const process: { env: Record<string, string | undefined> };

export default defineConfig({
  plugins: [
    solid(),
    tailwindcss(),
    VitePWA({
      registerType: "autoUpdate",
      includeAssets: ["icon.svg", "icon-192.png"],
      manifest: {
        id: "/",
        name: "pastai",
        short_name: "pastai",
        description: "Use omp in the browser",
        lang: "en",
        start_url: "/",
        display: "standalone",
        background_color: "#181B1A",
        theme_color: "#181B1A",
        icons: [
          { src: "/icon-192.png", sizes: "192x192", type: "image/png" },
          { src: "/icon-512.png", sizes: "512x512", type: "image/png" },
          { src: "/icon-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
        ],
      },
      workbox: {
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
  server: { proxy: { "/ws": { target: `http://${process.env.PASTAI_DAEMON ?? "127.0.0.1:7717"}`, ws: true } } },
  test: { environment: "happy-dom" },
});
