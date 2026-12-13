import fs from "node:fs";
import path from "node:path";
import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";

// Vitest writes transformed modules to os.tmpdir(). Point that at the
// workspace so the sandbox does not deny writes to the system temp folder.
const localTmp = path.resolve(process.cwd(), "node_modules/.vitest-tmp");
fs.mkdirSync(localTmp, { recursive: true });
process.env.TMPDIR = localTmp;
process.env.TEMP = localTmp;

export default defineConfig({
  plugins: [react()],
  // Keep Vite/Vitest caches inside the workspace; the sandbox denies writes
  // to the system temp directory used by the default optimizer cache.
  cacheDir: "./node_modules/.vite-vitest",
  test: {
    environment: "jsdom",
    setupFiles: ["./src/test/setup.ts"],
    restoreMocks: true,
    // One worker avoids concurrent writes to the same transformed-module cache
    // file on Windows, which otherwise surfaces as a spurious EPERM.
    fileParallelism: false,
    // Backend tests use node:test and must not be collected by Vitest.
    include: ["src/**/*.test.ts", "src/**/*.test.tsx"],
  },
});
