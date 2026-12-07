// `pnpm test`: no Host process. Unit, contract and screen tests run in React Native's test
// environment; tests/http (real local HTTP servers), tests/storage (IndexedDB and WebCrypto
// as a browser has them), tests/platform (the Web build's own platform modules), tests/lint and
// tests/protocol (the generator, run as a process) run in Node's.
module.exports = {
  projects: [
    {
      displayName: "app",
      preset: "jest-expo",
      testMatch: ["<rootDir>/tests/{unit,contract,screens}/**/*.test.{ts,tsx}"],
    },
    {
      displayName: "node",
      preset: "jest-expo/node",
      testMatch: ["<rootDir>/tests/{http,storage,platform,lint,protocol}/**/*.test.ts"],
    },
  ],
};
