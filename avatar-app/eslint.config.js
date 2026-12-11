// https://docs.expo.dev/guides/using-eslint/
const { defineConfig } = require("eslint/config");
const expoConfig = require("eslint-config-expo/flat");

// Who may import whom (src/), one complete rule per directory: a later rule's options replace
// an earlier one's for the same files, they are not merged, so no two entries below share
// files. Routes (app/) compose, unrestricted. Screens and shared components reach services
// only through services/react (other service modules for their types only) and never the
// platform; nothing below them reaches a screen or a route; the protocol, the theme and the
// interface text (i18n/) depend on nothing else of the App, and the text is the views' alone:
// services, the platform and the protocol stay language-neutral.
const layer = (...names) => names.flatMap((name) => [`**/${name}`, `**/${name}/**`]);
const views = { group: layer("app", "screens", "components"), message: "Only routes and screens use the screens." };
const platform = {
  group: layer("platform"),
  message: "Screens and components get the platform's facts from their route, and services through services/react.",
};
const services = {
  // Entries below services/, so that the exception can let services/react through.
  group: ["**/services/*", "**/services/*/**", "!**/services/react"],
  allowTypeImports: true,
  message: "Screens and components use services through services/react; other service modules for their types only.",
};
const drawing = { group: layer("theme"), message: "Only screens and components draw." };
const text = {
  group: layer("i18n"),
  message: "Interface text is the views': services, the platform and the protocol stay language-neutral.",
};
const LAYERS = {
  "src/screens/**": [{ group: layer("app"), message: "Screens do not depend on routes." }, platform, services],
  "src/components/**": [views, platform, services],
  "src/services/**": [views, drawing, text],
  "src/platform/**": [views, drawing, text, { group: layer("services"), message: "The platform serves the services, not the other way." }],
  "src/protocol/**": [views, drawing, text, { group: layer("services", "platform"), message: "The protocol depends on nothing else of the App." }],
  "src/theme/**": [views, text, { group: layer("services", "platform", "protocol"), message: "The theme depends on nothing else of the App." }],
  "src/i18n/**": [views, drawing, { group: layer("services", "platform", "protocol"), message: "The interface text depends on nothing else of the App." }],
};

module.exports = defineConfig([
  expoConfig,
  {
    ignores: ["dist/*", ".expo/*", "coverage/*"],
  },
  ...Object.entries(LAYERS).map(([files, patterns]) => ({
    files: [files],
    rules: { "@typescript-eslint/no-restricted-imports": ["error", { patterns }] },
  })),
]);
