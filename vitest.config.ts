import { configDefaults, defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";

const env = {
  SECRETS_KEY: Buffer.alloc(32, 7).toString("base64"),
  FILE_MASTER_KEY: Buffer.alloc(32, 9).toString("base64"),
  BETTER_AUTH_SECRET: "test-only-better-auth-secret-0123456789abcdef",
  BETTER_AUTH_URL: "http://localhost:3000",
  APP_ENV: "production",
};
/** tsconfig keeps JSX for Next; tests compile it with the automatic runtime. */
const oxc = { jsx: { runtime: "automatic" as const } };
const alias = { "@": fileURLToPath(new URL("./src", import.meta.url)) };
const setupFiles = [fileURLToPath(new URL("./tests/setup/pdf-workers.ts", import.meta.url))];
/** On Windows the shell script tests run in WSL instead (npm run test:scripts): they need Linux locks, modes and links. */
const unitExclude = process.platform === "win32" ? [...configDefaults.exclude, "tests/unit/scripts/**"] : configDefaults.exclude;

export default defineConfig({
  test: {
    projects: [
      {
        resolve: { alias },
        oxc,
        test: { name: "unit", env, setupFiles, include: ["tests/unit/**/*.test.ts", "tests/unit/**/*.test.tsx"], exclude: unitExclude },
      },
      {
        resolve: { alias },
        oxc,
        test: {
          name: "integration",
          env,
          setupFiles,
          include: ["tests/integration/**/*.test.ts"],
          testTimeout: 60_000,
          hookTimeout: 120_000,
          fileParallelism: false,
        },
      },
    ],
  },
});
