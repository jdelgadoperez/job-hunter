import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    // Two suites over the same offline, fixture-fed setup (`npm run test:unit` /
    // `npm run test:integration`; plain `npm test` and the coverage gate run both):
    // - unit: one module in isolation, collaborators faked.
    // - integration (`*.integration.test.ts`): several real components wired together — a real
    //   SQLite database behind the Repository, the Hono app driven over HTTP, the CLI dispatch, or
    //   the full discover → score → store scan pipeline. Still no live network or browser; those
    //   are the opt-in `smoke:*` scripts.
    projects: [
      {
        extends: true,
        test: {
          name: "unit",
          include: ["src/**/*.test.ts"],
          exclude: ["src/**/*.integration.test.ts"],
        },
      },
      {
        extends: true,
        test: {
          name: "integration",
          include: ["src/**/*.integration.test.ts"],
        },
      },
    ],
    coverage: {
      provider: "v8",
      include: ["src/**/*.ts"],
      exclude: [
        "src/**/*.test.ts",
        // Type-only modules have no executable lines.
        "src/**/types.ts",
        // Integration-bound edges (real browser + live network), exercised by the opt-in
        // `npm run smoke:*` scripts. Instrumenting them would skew the gate, even where parts
        // that need no browser (the renderer's launch and request handling) are unit-tested.
        "src/net/playwright-renderer.ts",
        "src/discovery/sources/airtable-playwright.ts",
        // Live Postgres (service-role) store for the hosted worker — smoke-only via
        // `npm run smoke:postgres`. The pure row mappers it uses ARE unit-tested.
        "src/backend/postgres-scan-store.ts",
        // Worker entrypoint: real browser + live Postgres, run via `npm run scan:worker`.
        // The orchestration (`runScannerOnce`) IS unit-tested.
        "src/backend/scanner/main.ts",
        // `npm run migrate` entrypoint: live Postgres. The runner (`apply-migrations.ts`) IS unit-tested.
        "src/backend/migrate-main.ts",
        // Shells out to git + network for the update check; pure logic lives in version.ts.
        "src/runtime/update-check.ts",
        // Server listener + real scan pipeline: bind a port / launch a browser / hit the
        // network, so smoke-only. The unit-tested logic lives in `server/app.ts`.
        "src/server/serve.ts",
        "src/server/scan-runner.ts",
        // Real LLM deep-score pipeline (live provider calls), smoke-only like scan-runner. The
        // unit-tested logic lives in `server/score-job.ts` + the routes in `server/app.ts`.
        "src/server/score-runner.ts",
        // Shells out to the per-platform `service-*.{sh,ps1}` scripts (spawns a child process). The
        // pure invocation resolver (`resolveServiceInvocation`) IS unit-tested in service.test.ts.
        "src/cli/service.ts",
      ],
      reporter: ["text", "html"],
      // Floor for the gate, a few points below current coverage so honest churn
      // doesn't fail CI but a real regression does. Raise as coverage climbs.
      // Statements floor dropped 93→92 with the Vitest 4 / coverage-v8 4 upgrade:
      // v4's AST-aware statement remapping recounts statements (1486/1601 = 92.81%)
      // vs v3's metric, with no change to tests (all 406 still pass) or source.
      thresholds: {
        statements: 92,
        branches: 85,
        functions: 90,
        lines: 93,
      },
    },
  },
  resolve: {
    alias: {
      "@app": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
});
