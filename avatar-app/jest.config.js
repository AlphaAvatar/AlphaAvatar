// `pnpm test`: no Host process. Unit, contract and screen tests run in React Native's test
// environment; tests/http (real local HTTP servers) and tests/storage (IndexedDB and WebCrypto
// as a browser has them) run in Node's.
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
      testMatch: ["<rootDir>/tests/{http,storage,lint}/**/*.test.ts"],
    },
  ],
};
