// https://docs.expo.dev/guides/using-eslint/
const { defineConfig } = require("eslint/config");
const expoConfig = require("eslint-config-expo/flat");

// Who may import whom (src/): routes compose; screens and shared components reach services only
// through services/react (types aside) and never the platform; services, protocol, platform and
// theme never reach the screens. Each group names layers by their directory.
const layer = (...names) => names.flatMap((name) => [`**/${name}`, `**/${name}/**`]);
const restrict = (files, patterns) => ({
  files,
  rules: { "@typescript-eslint/no-restricted-imports": ["error", { patterns }] },
});
const screensOnly = { group: [...layer("app", "screens", "components")], message: "Only routes and screens use the screens." };

module.exports = defineConfig([
  expoConfig,
  {
    ignores: ["dist/*", ".expo/*", "coverage/*"],
  },
  restrict(
    ["src/screens/**", "src/components/**"],
    [
      { group: layer("app", "platform"), message: "Screens get the platform's facts from their route, and services through services/react." },
      {
        // Entries below services/, so that the exception can let services/react through.
        group: ["**/services/*", "**/services/*/**", "!**/services/react"],
        allowTypeImports: true,
        message: "Screens use services through services/react; other service modules for their types only.",
      },
    ],
  ),
  restrict(["src/components/**"], [{ group: layer("screens", "app"), message: "Shared components do not depend on a screen." }]),
  restrict(["src/services/**", "src/platform/**", "src/theme/**"], [screensOnly, { group: layer("theme"), message: "Only screens and components draw." }]),
  restrict(["src/protocol/**"], [
    screensOnly,
    { group: layer("services", "platform", "theme"), message: "The protocol depends on nothing else of the App." },
  ]),
]);
