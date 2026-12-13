/**
 * Handing text on from the App on a device (review of 3acfe649, item 7): the clipboard saying it
 * did not take the text, a share sheet dismissed, and one that failed, each said as it is.
 */
import { describe, expect, it, jest } from "@jest/globals";
import { Share } from "react-native";

import { textOut } from "../../src/platform/share/share.native";

jest.mock("expo-clipboard", () => ({ setStringAsync: jest.fn(async (_text: string): Promise<boolean> => true) }));
const mockClipboard = jest.requireMock<{ setStringAsync: jest.Mock<(text: string) => Promise<boolean>> }>("expo-clipboard");

describe("the App's copying and sharing on a device", () => {
  it("copied once the clipboard says so; failed when it says not, or throws", async () => {
    expect(await textOut().copy!("link")).toBe("copied");
    mockClipboard.setStringAsync.mockImplementation(async () => false);
    expect(await textOut().copy!("link")).toBe("failed");
    mockClipboard.setStringAsync.mockImplementation(async () => Promise.reject(new Error("refused")));
    expect(await textOut().copy!("link")).toBe("failed");
  });

  it("shared; dismissed by the person; failed when the sheet could not be shown", async () => {
    const share = jest.spyOn(Share, "share");
    share.mockResolvedValueOnce({ action: Share.sharedAction, activityType: undefined });
    expect(await textOut().share!("link", "Title")).toBe("shared");
    share.mockResolvedValueOnce({ action: Share.dismissedAction, activityType: undefined });
    expect(await textOut().share!("link", "Title")).toBe("not_shared");
    share.mockRejectedValueOnce(new Error("no sheet"));
    expect(await textOut().share!("link", "Title")).toBe("failed");
  });
});
