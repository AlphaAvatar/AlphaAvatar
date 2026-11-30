// Unit, contract and UI tests: no network, no Host process.
module.exports = {
  preset: "jest-expo",
  testMatch: ["<rootDir>/tests/{unit,contract,ui}/**/*.test.{ts,tsx}"],
};
