/**
 * Whether a page shown in Chinese still shows English: a text or an accessibility label that is
 * one of the English messages the Chinese catalog says otherwise, whole, or that holds one of
 * more than one word. What the Chinese says is the catalog's, which the compiler keeps whole
 * (`zhHans: Messages`); this checks that a page shows it. Test data only, never part of the App.
 */
import { screen } from "@testing-library/react-native";

import { en } from "../../src/i18n/messages/en";
import { zhHans } from "../../src/i18n/messages/zh-Hans";
import type { HostNode } from "./accessibility";

function english(source: unknown, translated: unknown, found: Set<string>): Set<string> {
  if (typeof source === "string") {
    if (source !== translated) found.add(source.trim());
  } else if (source !== null && typeof source === "object") {
    for (const [key, value] of Object.entries(source)) english(value, (translated as Record<string, unknown> | undefined)?.[key], found);
  }
  return found;
}

// The English messages the Chinese says otherwise (names alike in both, such as Host, left out).
const ENGLISH = english(en, zhHans, new Set());
const PHRASES = [...ENGLISH].filter((text) => /\s/.test(text));

function shown(node: HostNode | string, found: string[]): string[] {
  if (typeof node === "string") {
    found.push(node);
    return found;
  }
  const label = node.props.accessibilityLabel ?? node.props["aria-label"];
  if (typeof label === "string") found.push(label);
  node.children.forEach((child) => shown(child, found));
  return found;
}

/** Each text and label on the page rendered that is English the Chinese says otherwise, apart
 * from what the test itself gives the page (`given`: its data, such as a path's crumbs). */
export function englishShown(given: readonly string[] = []): string[] {
  const root = screen.toJSON() as HostNode | HostNode[] | null;
  const texts = root === null ? [] : (Array.isArray(root) ? root : [root]).flatMap((node) => shown(node, []));
  const english = (text: string) => ENGLISH.has(text.trim()) || PHRASES.some((phrase) => text.includes(phrase));
  return texts.filter((text) => !given.includes(text) && english(text));
}
