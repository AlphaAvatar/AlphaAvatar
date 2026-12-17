/**
 * After each app test, the page it leaves rendered is checked for what assistive technology and
 * touch need (tests/support/accessibility.ts), then unmounted. Testing Library's own unmounting
 * after each test is turned off for this (it would run first, and the check would see nothing),
 * so what it did is done here: React's act environment on for the file, pending work settled
 * before unmounting.
 */
import { afterAll, afterEach, beforeAll } from "@jest/globals";

import { accessibilityProblems, type HostNode } from "./accessibility";

// Read when Testing Library is first loaded, so set before it is (imports are hoisted: required).
process.env.RNTL_SKIP_AUTO_CLEANUP = "true";
// Its `screen` is rebound by each render: read from the module when checking, never kept.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const library = require("@testing-library/react-native") as typeof import("@testing-library/react-native");

// The real one, kept before a test's fake timers can replace it (as Testing Library does).
const settle = (): Promise<void> => new Promise((resolve) => realSetImmediate(() => resolve()));
const realSetImmediate = globalThis.setImmediate;

type ActGlobal = typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
let previousActEnvironment: boolean | undefined;
beforeAll(() => {
  previousActEnvironment = (globalThis as ActGlobal).IS_REACT_ACT_ENVIRONMENT;
  (globalThis as ActGlobal).IS_REACT_ACT_ENVIRONMENT = true;
});
afterAll(() => {
  (globalThis as ActGlobal).IS_REACT_ACT_ENVIRONMENT = previousActEnvironment;
});

function normalized(node: unknown): HostNode | string {
  if (typeof node === "string") return node;
  const { type, props, children } = node as { type: string; props: Record<string, unknown>; children: unknown[] | null };
  return { type, props, children: (children ?? []).map(normalized) };
}

afterEach(async () => {
  let tree: unknown = null;
  try {
    tree = library.screen.toJSON();
  } catch {
    tree = null; // Nothing rendered in this test.
  }
  await settle();
  await library.cleanup();
  if (tree === null) return;
  const roots = (Array.isArray(tree) ? tree : [tree]).map(normalized).filter((node): node is HostNode => typeof node !== "string");
  const problems = accessibilityProblems(roots);
  if (problems.length > 0) throw new Error(`The page this test left rendered owes assistive technology or touch:\n${problems.join("\n")}`);
});
