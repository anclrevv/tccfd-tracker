import { readdir } from "node:fs/promises";
import { resolve } from "node:path";

const packages = resolve("node_modules/.pnpm");
const version = (await readdir(packages)).find((name) => name.startsWith("esbuild@"));
if (!version) throw new Error("esbuild is unavailable in the installed dependency graph");
const { build } = await import(resolve(packages, version, "node_modules/esbuild/lib/main.js"));
await build({ entryPoints: ["nwt-resource-collector/src/index.ts"],
  outfile: "nwt-resource-collector/pi-runner.bundle.mjs", bundle: true, platform: "node",
  target: "node20", format: "esm", sourcemap: false, legalComments: "none" });
