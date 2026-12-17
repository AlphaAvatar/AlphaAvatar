/**
 * What every page rendered by a test owes assistive technology and touch (Figma 06C Access
 * 4503:13288, Brand System 1625:87 "44 px minimum touch target"), checked on the page each test
 * leaves rendered, so that every screen test also checks the screens it draws:
 * - anything pressable says what kind of control it is (its role) and has a name;
 * - a control with a role that takes presses has a name;
 * - a pressed control is at least 44 points tall, by its own height or the area its hitSlop adds;
 * - a text field has a label.
 * Test data only, never part of the App. tests/unit/accessibility.test.ts checks the checks.
 */
import { StyleSheet, type ViewStyle } from "react-native";

/** A rendered host element as React's test renderer gives it. */
export interface HostNode {
  readonly type: string;
  readonly props: Record<string, unknown>;
  readonly children: readonly (HostNode | string)[];
}

const INTERACTIVE = new Set(["button", "link", "menuitem", "switch", "checkbox", "radio", "tab", "togglebutton", "combobox", "adjustable"]);
const TARGET = 44;

function textOf(node: HostNode | string): string {
  if (typeof node === "string") return node;
  return node.children.map(textOf).join("");
}

function roleOf(node: HostNode): string | undefined {
  return (node.props.accessibilityRole ?? node.props.role) as string | undefined;
}

function nameOf(node: HostNode): string {
  const label = (node.props.accessibilityLabel ?? node.props["aria-label"]) as string | undefined;
  return (label ?? textOf(node)).trim();
}

/** Whether pressing it does something: a Pressable's host view answers presses. */
function pressable(node: HostNode): boolean {
  return node.props.accessible !== false && (typeof node.props.onClick === "function" || typeof node.props.onResponderRelease === "function");
}

function heightOf(node: HostNode): number {
  const style = (StyleSheet.flatten(node.props.style as ViewStyle) ?? {}) as ViewStyle;
  // Stretched between its container's edges (a scrim): as tall as what it covers.
  if (style.position === "absolute" && style.top !== undefined && style.bottom !== undefined) return Infinity;
  const own = Math.max(Number(style.minHeight ?? 0) || 0, Number(style.height ?? 0) || 0);
  const slop = node.props.hitSlop;
  const added = typeof slop === "number" ? 2 * slop : slop !== null && typeof slop === "object" ? Number((slop as { top?: number }).top ?? 0) + Number((slop as { bottom?: number }).bottom ?? 0) : 0;
  return own + added;
}

function describe(node: HostNode): string {
  const name = nameOf(node);
  return `${node.type}${roleOf(node) === undefined ? "" : `[role=${roleOf(node)}]`}${name ? ` "${name.slice(0, 60)}"` : ""}${node.props.testID ? ` #${String(node.props.testID)}` : ""}`;
}

/** What the tree owes and does not give, one line each; none when it gives it all. */
export function accessibilityProblems(root: HostNode | readonly HostNode[] | null): string[] {
  const problems: string[] = [];
  const visit = (node: HostNode | string): void => {
    if (typeof node === "string") return;
    const role = roleOf(node);
    if (pressable(node)) {
      if (role === undefined) problems.push(`${describe(node)}: pressable without a role`);
      else if (!nameOf(node)) problems.push(`${describe(node)}: pressable without a name`);
      if (heightOf(node) < TARGET) problems.push(`${describe(node)}: under ${TARGET} points tall`);
    } else if (role !== undefined && INTERACTIVE.has(role) && node.props.accessible !== false && !nameOf(node)) {
      problems.push(`${describe(node)}: a control without a name`);
    }
    if (node.type === "TextInput" && !nameOf({ ...node, children: [] }) && !node.props["aria-labelledby"] && !node.props.accessibilityLabelledBy) {
      problems.push(`${describe(node)}: a text field without a label`);
    }
    node.children.forEach(visit);
  };
  if (root === null) return problems;
  (Array.isArray(root) ? root : [root]).forEach(visit);
  return problems;
}
