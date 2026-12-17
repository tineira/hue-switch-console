import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// Unit tests for pure logic (`node`, the default) and component tests (`.test.tsx`, each with a
// `// @vitest-environment jsdom` docblock and `afterEach(cleanup)`). No database, no Next runtime.
export default defineConfig({
  resolve: {
    alias: { "@": fileURLToPath(new URL(".", import.meta.url)) },
  },
  test: {
    environment: "node",
    include: ["tests/**/*.test.{ts,tsx}"],
  },
});
