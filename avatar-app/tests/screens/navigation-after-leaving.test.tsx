/**
 * A page's moves after an action it began ends (review of ad7a96fc, P2): only while that page is
 * still the one shown. Left for another page, closed, or showing another Host's page in its place
 * meanwhile, what it began goes on, and it moves nothing.
 */
import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { act, render } from "@testing-library/react-native";
import { useEffect, useState } from "react";
import { Text } from "react-native";

import { useNavigate, type Navigate } from "../../src/components/shell/navigation";

const mockRouter = { push: jest.fn(), replace: jest.fn(), back: jest.fn(), canGoBack: jest.fn(() => false) };
const mockShown = { path: "/settings/host/host-a/setup/sign-in" };
jest.mock("expo-router", () => ({ useRouter: () => mockRouter, usePathname: () => mockShown.path, useGlobalSearchParams: () => ({}), useSegments: () => [], useRootNavigationState: () => undefined }));

beforeEach(() => {
  mockRouter.push.mockClear();
  mockRouter.replace.mockClear();
  mockShown.path = "/settings/host/host-a/setup/sign-in";
});

/** A page that hands on the moves it was given as it was first shown, as an action begun then
 * uses them once it ends. */
function Page({ kept }: { readonly kept: (navigate: Navigate) => void }) {
  const [first] = useState(useNavigate());
  useEffect(() => kept(first), [first, kept]);
  return <Text>page</Text>;
}

/** What a page was first given to move with, once shown. */
function moves(): { readonly kept: (navigate: Navigate) => void; readonly navigate: () => Navigate } {
  let given: Navigate | null = null;
  return { kept: (navigate) => void (given ??= navigate), navigate: () => given! };
}

describe("a page's moves once its action ends", () => {
  it("still the page shown: it moves", async () => {
    const kept = moves();
    await render(<Page kept={kept.kept} />);
    await act(async () => kept.navigate().replace("/settings/host/host-a/setup/new?bundle=studio"));
    expect(mockRouter.replace).toHaveBeenCalledWith("/settings/host/host-a/setup/new?bundle=studio");
  });

  it.each([
    ["left for another page", "/settings/host/host-a/setup"],
    ["showing another Host's page in its place", "/settings/host/host-b/setup/sign-in"],
  ])("%s meanwhile: it moves nothing", async (_, path) => {
    const kept = moves();
    const view = await render(<Page kept={kept.kept} />);
    mockShown.path = path;
    await view.rerender(<Page kept={kept.kept} />);
    await act(async () => {
      kept.navigate().replace("/settings/host/host-a/setup/new?bundle=studio");
      kept.navigate().go("/settings/host/host-a/setup/credentials");
    });
    expect(mockRouter.replace).not.toHaveBeenCalled();
    expect(mockRouter.push).not.toHaveBeenCalled();
  });

  it("closed meanwhile: it moves nothing", async () => {
    const kept = moves();
    const view = await render(<Page kept={kept.kept} />);
    await view.unmount();
    await act(async () => kept.navigate().replace("/settings/host/host-a/setup/new?bundle=studio"));
    expect(mockRouter.replace).not.toHaveBeenCalled();
  });
});
