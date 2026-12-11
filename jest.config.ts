export default {
  testEnvironment: 'node',
  // yargs 18 and its dependency tree ship as ESM only. Jest can't
  // `require()` ESM on Node 22, so those packages are compiled to CommonJS
  // by `src/test/transforms/esmToCjs.cjs`. Every other `node_modules`
  // package is still left untransformed.
  //
  // TypeScript goes through ts-jest with `tsconfig.test.json`, which sets
  // `isolatedModules`, so ts-jest transpiles each file on its own instead of
  // type-checking the whole program per suite. That halves a cold run. Types
  // are still checked: `npm run typecheck` runs tsc over src and the tests,
  // and CI runs it.
  transform: {
    '^.+\\.tsx?$': ['ts-jest', { tsconfig: '<rootDir>/tsconfig.test.json' }],
    '^.+\\.m?js$': '<rootDir>/src/test/transforms/esmToCjs.cjs',
  },
  transformIgnorePatterns: [
    '/node_modules/(?!(yargs|yargs-parser|cliui|y18n|string-width|strip-ansi|ansi-regex|ansi-styles|wrap-ansi|emoji-regex|get-east-asian-width)/)',
    '/dist/',
  ],
  // `@langchain/mistralai` re-exports the official `@mistralai/mistralai`
  // SDK, which ships as pure ESM (no CommonJS build). ts-jest runs tests
  // through CommonJS `require`, which cannot load that ESM entry, so every
  // suite that pulls in the provider registry would fail to load the module
  // graph. Map the wrapper to a lightweight stub for tests; runtime/build
  // are unaffected (they consume the real package).
  moduleNameMapper: {
    '^@langchain/mistralai$': '<rootDir>/src/test/mocks/langchainMistral.ts',
    // `@langchain/aws` pulls in the AWS SDK v3 Bedrock client, whose CommonJS
    // bundles reach for Node internals ts-jest's sandbox doesn't provide,
    // breaking module load for every suite that imports the provider
    // registry. Map it to a lightweight stub for tests; runtime/build are
    // unaffected (they consume the real package).
    '^@langchain/aws$': '<rootDir>/src/test/mocks/langchainAws.ts',
  },
  // Constrain test discovery to the directories that actually contain
  // coco's tests. Without this, jest's default recursion from the
  // repo root descends into:
  //   - `.claude/worktrees/*` — Claude Code's per-agent worktrees,
  //     each containing 150+ duplicate test files
  //   - `.www/` — the marketing-site sub-project, which has its own
  //     test runner (and its own nested `node_modules` with hundreds
  //     of vendored test files)
  // `<rootDir>` resolves per-config-file location, so each worktree
  // independently scans its own `src/` + `bin/` and the main checkout
  // does the same. No cross-contamination.
  roots: ['<rootDir>/src', '<rootDir>/bin'],
  // Jest's 5s default is too tight for the suites that run real git (rebase,
  // worktree, upstream and signing integration tests) once the machine is busy:
  // `npm test` is also the release-it `before:init` hook, which runs the whole
  // suite on a developer's laptop; a busy one timed out at 5s and 20s in eight
  // of those tests while CI stayed green. A passing test costs nothing extra;
  // only a genuine hang waits longer.
  testTimeout: 30000,
  // Run every suite against a hermetic global git config (no signing, fixed
  // identity) instead of the developer's own; see the file for why. It is a
  // globalSetup so the environment reaches the workers and every git they spawn.
  globalSetup: '<rootDir>/src/test/setup/hermeticGitConfig.ts',
  globalTeardown: '<rootDir>/src/test/setup/hermeticGitConfigTeardown.ts',
  // Coverage configuration — opt-in via `--coverage` so the default
  // `npm run test:jest` stays fast. CI runs `--coverage` to upload
  // lcov output to Codecov.
  collectCoverageFrom: [
    'src/**/*.ts',
    '!src/**/*.test.ts',
    // Type-only modules and yargs glue files are scaffolding rather
    // than logic — excluded so they don't dilute the signal of
    // actually-tested code.
    '!src/**/types.ts',
    '!src/**/index.ts',
    // Generated files (build info, schema) re-emit on every build.
    '!src/lib/buildInfo.ts',
    '!src/lib/schema.ts',
  ],
  coverageReporters: ['text-summary', 'lcov', 'json-summary'],
  coverageDirectory: 'coverage',
  // Thresholds set just below current measured coverage so they
  // act as a guardrail against regressions while leaving headroom
  // for normal noise. Current floor (May 2026): statements 63.78%,
  // branches 58.18%, functions 64.69%, lines 64.39%. Ratchet up
  // when surface tests + inkRuntime boot tests land. CI fails if
  // coverage drops below these numbers, which is the bare minimum
  // protection against accidental regressions.
  coverageThreshold: {
    global: {
      statements: 60,
      branches: 55,
      functions: 60,
      lines: 60,
    },
  },
}
