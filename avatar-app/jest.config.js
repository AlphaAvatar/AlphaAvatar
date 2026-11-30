// `pnpm test`: no Host process. Unit, contract and UI tests run in React Native's test
// environment; tests/http uses real local HTTP servers, in Node's.
module.exports = {
  projects: [
    {
      displayName: "app",
      preset: "jest-expo",
      testMatch: ["<rootDir>/tests/{unit,contract,ui}/**/*.test.{ts,tsx}"],
    },
    {
      displayName: "http",
      preset: "jest-expo/node",
      testMatch: ["<rootDir>/tests/http/**/*.test.ts"],
    },
  ],
};
