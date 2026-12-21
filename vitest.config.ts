import { existsSync } from "node:fs";
import { loadEnvFile } from "node:process";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// Makes .env.local (the local Supabase address and keys) visible to tests.
// In the checks workflow the same names arrive as real environment values.
if (existsSync(".env.local")) {
  loadEnvFile(".env.local");
}

export default defineConfig({
  resolve: {
    alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
  },
  test: {
    include: ["tests/**/*.test.ts"],
    // Database tests share one local database, so files run one at a time.
    fileParallelism: false,
  },
});
