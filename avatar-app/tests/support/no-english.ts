/**
 * Whether a page shown in Chinese still shows English: a text or an accessibility label that is
 * one of the English messages the Chinese catalog says otherwise, whole, or that holds a phrase
 * of more than one word an English message writes, a function's too (`written`: the text its
 * source writes around what it is given). What the Chinese says is the catalog's, which the
 * compiler keeps whole (`zhHans: Messages`); this checks that a page shows it. Names alike in
 * both (Host, AlphaAvatar) and what a test gives the page itself (its data) are not English left
 * behind. Test data only, never part of the App.
 */
import { screen } from "@testing-library/react-native";

import { en } from "../../src/i18n/messages/en";
import { zhHans } from "../../src/i18n/messages/zh-Hans";
import type { HostNode } from "./accessibility";

const WORDS = /[A-Za-z]{2,}(?:['’][A-Za-z]+)?/g;

/** The texts a message function's own source writes, every branch's alike: its strings, and its
 * templates' parts between their placeholders (what is given fills those). The catalogs make
 * their messages there, apart from joining a list (`listed`, its commas and "and"). */
function written(source: string): string[] {
  const found: string[] = [];
  let at = 0;
  const char = () => (source[at] === "\\" ? source[(at += 2) - 1] : source[at++]);

  function quoted(quote: string): void {
    let text = "";
    while (at < source.length && source[at] !== quote) text += char();
    at += 1;
    found.push(text);
  }

  function template(): void {
    let text = "";
    while (at < source.length && source[at] !== "`") {
      if (source.startsWith("${", at)) {
        found.push(text);
        text = "";
        at += 2;
        code(true);
      } else text += char();
    }
    at += 1;
    found.push(text);
  }

  // Code up to its placeholder's closing brace (`placeholder`) or its end.
  function code(placeholder: boolean): void {
    let depth = 0;
    while (at < source.length) {
      const next = source[at++];
      if (next === '"' || next === "'") quoted(next);
      else if (next === "`") template();
      else if (next === "{") depth += 1;
      else if (next === "}" && depth-- === 0 && placeholder) return;
    }
  }

  code(false);
  return found;
}

/** What a message writes, each text with a word in it: a string's own, a function's `written`. */
function texts(message: unknown): string[] {
  const found = typeof message === "string" ? [message] : typeof message === "function" ? written(String(message)) : [];
  return found.map((text) => text.replace(/\s+/g, " ").trim()).filter((text) => (text.match(WORDS) ?? []).length > 0);
}

/** English the Chinese says otherwise, a message at a time: each text it writes that the Chinese
 * message does not write the same (a name such as AlphaAvatar Host it does). A string's, whole;
 * and each of more than one word, a function's too, as a phrase. */
function english(source: unknown, translated: unknown, whole: Set<string>, phrases: Set<string>): void {
  if (typeof source === "string" || typeof source === "function") {
    const ours = texts(translated);
    for (const text of texts(source).filter((text) => !ours.includes(text))) {
      if (typeof source === "string") whole.add(text);
      if ((text.match(WORDS) ?? []).length > 1) phrases.add(text);
    }
  } else if (source !== null && typeof source === "object") {
    for (const [key, value] of Object.entries(source)) english(value, (translated as Record<string, unknown> | undefined)?.[key], whole, phrases);
  }
}

const WHOLE = new Set<string>();
const PHRASES = new Set<string>();
english(en, zhHans, WHOLE, PHRASES);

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
  const onPage = root === null ? [] : (Array.isArray(root) ? root : [root]).flatMap((node) => shown(node, []));
  const left = (text: string) => {
    const plain = text.replace(/\s+/g, " ").trim();
    return WHOLE.has(plain) || [...PHRASES].some((phrase) => plain.includes(phrase));
  };
  return onPage.filter((text) => !given.includes(text) && left(text));
}
