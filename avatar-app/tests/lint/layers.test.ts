/**
 * The import rules between the App's layers, as ESLint applies eslint.config.js (the same
 * configuration `pnpm lint` loads) to a file in each directory: one complete rule per
 * directory, none replaced by a later entry.
 */
import { describe, expect, it } from "@jest/globals";
import { Linter } from "eslint";
import path from "node:path";

const ROOT = path.resolve(__dirname, "../..");
const RULE = "@typescript-eslint/no-restricted-imports";
// eslint-disable-next-line @typescript-eslint/no-require-imports
const config = require(path.join(ROOT, "eslint.config.js")) as Linter.Config[];
const linter = new Linter({ configType: "flat", cwd: ROOT });

/** Whether the layer rule refuses `line`, written in a file of `directory`. */
function refused(directory: string, line: string): boolean {
  const filename = path.join(ROOT, directory, "probe.ts");
  const messages = linter.verify(`${line}\nexport const used = probe;\n`, config, { filename });
  const failed = messages.filter((message) => message.fatal);
  if (failed.length > 0) throw new Error(failed.map((message) => message.message).join("; "));
  return messages.some((message) => message.ruleId === RULE);
}

const CASES: readonly (readonly [string, string, boolean])[] = [
  // Shared components: no platform, no service implementation, no screen.
  ["src/components", 'import { appVersion as probe } from "../platform/app-info";', true],
  ["src/components", 'import { HostRegistry as probe } from "../services/hosts/host-registry";', true],
  ["src/components", 'import type { HostEntry as probe } from "../services/hosts/host-registry";', false],
  ["src/components", 'import { useServices as probe } from "../services/react";', false],
  ["src/components", 'import { WelcomeScreen as probe } from "../screens/settings/hosts/add/welcome/WelcomeScreen";', true],
  ["src/components", 'import { colors as probe } from "../theme";', false],
  // Screens: the same, but other screens and shared components are theirs to use.
  ["src/screens/settings", 'import { appVersion as probe } from "../../platform/app-info";', true],
  ["src/screens/settings", 'import { PairingService as probe } from "../../services/hosts/add/pairing/pairing";', true],
  ["src/screens/settings", 'import type { PairingStep as probe } from "../../services/hosts/add/pairing/pairing";', false],
  ["src/screens/settings", 'import { usePairing as probe } from "../../services/react";', false],
  ["src/screens/settings", 'import { PairingScreen as probe } from "../pairing/PairingScreen";', false],
  ["src/screens/settings", 'import { Button as probe } from "../../components/controls/inputs";', false],
  // The same at any depth: a Host's page, a component of one function.
  ["src/screens/settings/host/overview", 'import { appVersion as probe } from "../../../../platform/app-info";', true],
  ["src/screens/settings/host/overview", 'import { useServices as probe } from "../../../../services/react";', false],
  ["src/components/host", 'import { HostRegistry as probe } from "../../services/hosts/host-registry";', true],
  ["src/components/host", 'import type { HostEntry as probe } from "../../services/hosts/host-registry";', false],
  ["src/screens/settings", 'import probe from "../../app/index";', true],
  // Below the screens: none reaches a screen, a component or the theme.
  ["src/services", 'import { PairingScreen as probe } from "../screens/pairing/PairingScreen";', true],
  ["src/services", 'import { Button as probe } from "../components/controls/inputs";', true],
  ["src/services", 'import { colors as probe } from "../theme";', true],
  ["src/services", 'import { systemClock as probe } from "../platform/clock";', false],
  ["src/platform", 'import { HostRegistry as probe } from "../services/hosts/host-registry";', true],
  ["src/protocol", 'import { fetchTransport as probe } from "../platform/http";', true],
  ["src/protocol", 'import { useServices as probe } from "../services/react";', true],
  ["src/theme", 'import { HostError as probe } from "../protocol";', true],
  // The interface text: the views use it; nothing below them does, and it uses nothing else.
  ["src/screens/settings", 'import { useText as probe } from "../../i18n";', false],
  ["src/components/shell", 'import { useText as probe } from "../../i18n";', false],
  ["src/services", 'import { languageOf as probe } from "../i18n";', true],
  ["src/platform", 'import { useText as probe } from "../i18n";', true],
  ["src/protocol", 'import { useText as probe } from "../i18n";', true],
  ["src/i18n", 'import { useServices as probe } from "../services/react";', true],
  ["src/i18n", 'import { appVersion as probe } from "../platform/app-info";', true],
  ["src/i18n", 'import { colors as probe } from "../theme";', true],
  // Routes compose: unrestricted.
  ["src/app", 'import { appVersion as probe } from "../platform/app-info";', false],
];

describe("the App's layers", () => {
  it.each(CASES)("in %s: %s is refused: %s", (directory, line, expected) => {
    expect(refused(directory, line)).toBe(expected);
  });
});
