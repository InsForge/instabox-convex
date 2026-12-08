import { configDefaults, defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "edge-runtime",
    // demo/ is its own app with its own dependencies and `npm test`.
    exclude: [...configDefaults.exclude, "demo/**"],
    typecheck: { tsconfig: "./tsconfig.test.json" },
  },
});
