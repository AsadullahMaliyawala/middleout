import { defineConfig } from "tsup";

const node = { format: "esm", target: "node20", platform: "node", clean: true } as const;

export default defineConfig([
  // The CLI: one file, published to npm.
  { ...node, entry: ["src/cli.ts"], banner: { js: "#!/usr/bin/env node" } },
  // The GitHub App server and its setup page: not part of the npm package.
  { ...node, entry: { server: "app/server.ts", setup: "app/setup.ts" }, outDir: "app/dist" },
]);
