// Integration tests against a real Host started from this repository's workspace
// (`alphaavatar host start` in a temporary application home). Run them with
// `pnpm test:integration`; they need the workspace's .venv, or ALPHAAVATAR_BIN. The services' own
// run in Node's test environment; the pages' (.tsx), rendered over the App's real runtime, in
// React Native's.
module.exports = {
  projects: [
    {
      displayName: "services",
      preset: "jest-expo/node",
      testMatch: ["<rootDir>/tests/integration/**/*.test.ts"],
    },
    {
      displayName: "pages",
      preset: "jest-expo",
      testEnvironment: "<rootDir>/tests/integration/support/environment.js",
      testMatch: ["<rootDir>/tests/integration/**/*.test.tsx"],
    },
  ],
  testTimeout: 60000,
};
