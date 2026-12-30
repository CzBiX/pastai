import solid from "eslint-plugin-solid/configs/v2-strict";
import { defineConfig } from "oxlint";

export default defineConfig({
  plugins: ["typescript", "unicorn", "oxc", "promise", "vitest"],
  jsPlugins: ["eslint-plugin-solid"],
  categories: { correctness: "error" },
  options: { typeAware: true, denyWarnings: true },
  settings: solid.settings,
  ignorePatterns: ["dist", "dist-android", "android", "src/protocol.gen.ts"],
  rules: {
    // Also replaces no-unassigned-vars with a version that knows `ref={el}`.
    ...solid.rules,
    // Guards state shared between SSR requests; this app only runs in the browser.
    "solid/no-module-scope-reactive-primitive": "off",
    // Functions of ours whose callbacks run in event handlers or are tracked.
    "solid/reactivity": [
      "error",
      {
        customReactiveFunctions: [
          "/^on[A-Z]/",
          "change",
          "changeLayout",
          "closeOnBack",
          "run",
          "sideSwipe",
          "throttled",
        ],
      },
    ],
    // Vitest takes a failure message as the second argument.
    "vitest/valid-expect": ["error", { maxArgs: 2 }],
  },
});
