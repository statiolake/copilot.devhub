// Bundles the ui part into dist/ui.js. It runs in a Worker of DevHub's UI
// part runner: one CommonJS file (a part's `main` is loaded with
// `require`), no Node, `@devhub/api` external (DevHub provides it).
import { build } from "esbuild";

await build({
  entryPoints: { ui: "src/ui/index.ts" },
  outdir: "dist",
  bundle: true,
  platform: "neutral",
  format: "cjs",
  target: "es2022",
  external: ["@devhub/api", "@devhub/api/*"],
  logLevel: "warning",
});
