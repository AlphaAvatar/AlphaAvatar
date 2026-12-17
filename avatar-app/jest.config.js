// `pnpm test`: no Host process. Unit, contract and screen tests run in React Native's test
// environment; tests/http (real local HTTP servers), tests/storage (IndexedDB and WebCrypto
// as a browser has them), tests/platform (the Web build's own platform modules), tests/lint,
// tests/protocol (the generator, run as a process) and tests/ci (the iOS smoke test's screen
// checks, run as the workflow runs them) run in Node's.
module.exports = {
  projects: [
    {
      displayName: "app",
      preset: "jest-expo",
      testMatch: ["<rootDir>/tests/{unit,contract,screens}/**/*.test.{ts,tsx}"],
      // Every page a test leaves rendered is checked for assistive technology and touch.
      setupFilesAfterEnv: ["<rootDir>/tests/support/accessibility-setup.ts"],
    },
    {
      displayName: "node",
      preset: "jest-expo/node",
      testMatch: ["<rootDir>/tests/{http,storage,platform,lint,protocol,ci}/**/*.test.ts"],
    },
  ],
};
