import { describe, expect, it, jest } from "@jest/globals";
import { render, screen } from "@testing-library/react-native";

import { StartScreen } from "../../src/features/onboarding/StartScreen";

jest.mock("expo-constants", () => ({
  __esModule: true,
  default: { expoConfig: { version: "1.2.3" } },
}));

describe("the entry screen", () => {
  it("shows the product and the App's version, and no Host, Avatar or capability state", async () => {
    await render(<StartScreen />);

    expect(screen.getByText("AlphaAvatar")).toBeTruthy();
    expect(screen.getByText("App 1.2.3")).toBeTruthy();
    expect(screen.queryByText(/host|running|ready|connected|paired|capabilit/i)).toBeNull();
  });
});
