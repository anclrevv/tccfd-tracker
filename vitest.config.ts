import path from "node:path";
import { fileURLToPath } from "node:url";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { configDefaults, defineConfig } from "vitest/config";

const projectRoot = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  plugins: [
    cloudflareTest(async () => ({
      wrangler: { configPath: "./wrangler.jsonc" },
      miniflare: {
        bindings: {
          TEST_MIGRATIONS: await readD1Migrations(path.join(projectRoot, "migrations")),
        },
      },
    })),
  ],
  test: {
    exclude: [...configDefaults.exclude, "test/live-source.test.ts", "tpe-diagnostic/pi-observer.test.mjs",
      "pif-diagnostic/pi-observer.test.mjs"],
    setupFiles: ["./test/setup.ts"],
  },
});
