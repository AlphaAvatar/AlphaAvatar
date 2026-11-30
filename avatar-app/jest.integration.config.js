// Integration tests against a real Host started from this repository's workspace
// (`alphaavatar host start` in a temporary application home). Run them with
// `pnpm test:integration`; they need the workspace's .venv, or ALPHAAVATAR_BIN.
module.exports = {
  preset: "jest-expo/node",
  testMatch: ["<rootDir>/tests/integration/**/*.test.ts"],
  testTimeout: 60000,
};
