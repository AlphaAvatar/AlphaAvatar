// React Native's test environment (jest-expo's), keeping Node's own fetch as `nodeFetch`: the
// pages' integration tests reach real Hosts over real HTTP, which the global fetch Expo installs
// (over a native module, stubbed in tests) cannot. Taken before any setup file runs.
const ExpoEnvironment = require("jest-expo/src/preset/nativeEnvironment");

module.exports = class PagesEnvironment extends ExpoEnvironment {
  constructor(config, context) {
    super(config, context);
    this.global.nodeFetch = this.global.fetch;
  }
};
