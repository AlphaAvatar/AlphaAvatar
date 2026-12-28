/**
 * A file's text edited here, merged with the text saved meanwhile (Setup · Original file): line
 * by line, over the text both began from. Each side's changes are found as stretches of that
 * text replaced (lines added between two lines replacing none; as many lines replacing as many,
 * each its own change). A change only one side made is taken, beside whatever the other changed
 * next to it; changes both made that overlap, alike, are taken once; otherwise those overlapping
 * lines alone are the person's to decide (`conflict`), never taken from either side by itself.
 * Lines added at the same place by both overlap, as do lines added inside a stretch the other
 * side replaced; lines added just before or after it do not.
 */

/** A stretch of the merged text: lines settled, or lines both sides changed otherwise. */
export type MergeChunk =
  | { readonly kind: "same"; readonly lines: readonly string[] }
  | { readonly kind: "conflict"; readonly base: readonly string[]; readonly mine: readonly string[]; readonly theirs: readonly string[] };

/** Past this many lines a side, the texts are not compared line by line: one overlap. */
const MAX_LINES = 4000;

/** For each line of `from`, the line of `to` it is kept as (-1: changed), by their longest
 * common subsequence: in order, so a later match never comes before an earlier one. */
function kept(from: readonly string[], to: readonly string[]): number[] {
  const width = to.length + 1;
  const lengths = new Uint32Array((from.length + 1) * width);
  for (let i = from.length - 1; i >= 0; i -= 1) {
    for (let j = to.length - 1; j >= 0; j -= 1) {
      lengths[i * width + j] = from[i] === to[j] ? lengths[(i + 1) * width + j + 1]! + 1 : Math.max(lengths[(i + 1) * width + j]!, lengths[i * width + j + 1]!);
    }
  }
  const found = new Array<number>(from.length).fill(-1);
  let i = 0;
  let j = 0;
  while (i < from.length && j < to.length) {
    if (from[i] === to[j]) {
      found[i] = j;
      i += 1;
      j += 1;
    } else if (lengths[(i + 1) * width + j]! >= lengths[i * width + j + 1]!) i += 1;
    else j += 1;
  }
  return found;
}

function alike(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((line, index) => line === b[index]);
}

/** A side's change: the base's lines `start` to `end` (not included) replaced by `lines`; where
 * they are the same, `lines` added before line `start`. */
interface Change {
  readonly side: "mine" | "theirs";
  readonly start: number;
  readonly end: number;
  readonly lines: readonly string[];
}

/** The changes of `side` (`text`, the base's lines kept in it at `found`), in order. */
function changesOf(side: Change["side"], base: readonly string[], text: readonly string[], found: readonly number[]): Change[] {
  const changes: Change[] = [];
  let i = 0;
  let j = 0;
  while (i < base.length || j < text.length) {
    if (i < base.length && found[i] === j) {
      i += 1;
      j += 1;
      continue;
    }
    const [start, from] = [i, j];
    while (i < base.length && found[i] === -1) i += 1;
    j = i < base.length ? found[i]! : text.length;
    const lines = text.slice(from, j);
    if (lines.length === i - start) lines.forEach((line, at) => changes.push({ side, start: start + at, end: start + at + 1, lines: [line] }));
    else changes.push({ side, start, end: i, lines });
  }
  return changes;
}

/** Whether two changes touch the same lines: stretches sharing a line, lines added at the same
 * place, or added inside a stretch replaced (not at its edges). */
function overlap(a: Change, b: Change): boolean {
  if (a.start === a.end && b.start === b.end) return a.start === b.start;
  if (a.start === a.end) return b.start < a.start && a.start < b.end;
  if (b.start === b.end) return a.start < b.start && b.start < a.end;
  return a.start < b.end && b.start < a.end;
}

/** The base's lines `start` to `end` as `changes` (of one side, in order, within them) leave them. */
function applied(base: readonly string[], changes: readonly Change[], start: number, end: number): string[] {
  const lines: string[] = [];
  let at = start;
  for (const change of changes) {
    lines.push(...base.slice(at, change.start), ...change.lines);
    at = change.end;
  }
  lines.push(...base.slice(at, end));
  return lines;
}

/** `mine` and `theirs`, each `base` as changed, merged line by line. */
export function merge3(base: string, mine: string, theirs: string): readonly MergeChunk[] {
  const [b, m, t] = [base.split("\n"), mine.split("\n"), theirs.split("\n")];
  if (Math.max(b.length, m.length, t.length) > MAX_LINES) return [{ kind: "conflict", base: b, mine: m, theirs: t }];

  // In order of where they begin (lines added before a line ahead of a change to it); a change
  // joins the group before it only where it overlaps a change of the other side's there.
  const changes = [...changesOf("mine", b, m, kept(b, m)), ...changesOf("theirs", b, t, kept(b, t))].sort((x, y) => x.start - y.start || x.end - y.end);
  const groups: Change[][] = [];
  for (const change of changes) {
    const last = groups[groups.length - 1];
    if (last?.some((other) => other.side !== change.side && overlap(other, change))) last.push(change);
    else groups.push([change]);
  }

  const chunks: MergeChunk[] = [];
  const settle = (lines: readonly string[]) => {
    if (lines.length === 0) return;
    const last = chunks[chunks.length - 1];
    if (last?.kind === "same") chunks[chunks.length - 1] = { kind: "same", lines: [...last.lines, ...lines] };
    else chunks.push({ kind: "same", lines });
  };
  let at = 0;
  for (const group of groups) {
    const start = group[0]!.start;
    const end = Math.max(...group.map((change) => change.end));
    settle(b.slice(at, start));
    const ours = applied(b, group.filter((change) => change.side === "mine"), start, end);
    const other = applied(b, group.filter((change) => change.side === "theirs"), start, end);
    const sides = new Set(group.map((change) => change.side));
    if (sides.size === 1) settle(sides.has("mine") ? ours : other);
    else if (alike(ours, other)) settle(ours);
    else chunks.push({ kind: "conflict", base: b.slice(start, end), mine: ours, theirs: other });
    at = end;
  }
  settle(b.slice(at));
  return chunks;
}

/** The overlaps of `chunks`, in order. */
export function conflictsOf(chunks: readonly MergeChunk[]): readonly Extract<MergeChunk, { kind: "conflict" }>[] {
  return chunks.filter((chunk): chunk is Extract<MergeChunk, { kind: "conflict" }> => chunk.kind === "conflict");
}

/** The text of `chunks`, each overlap as `choices` decide it, in order (null: not decided). */
export function mergedText(chunks: readonly MergeChunk[], choices: readonly ("mine" | "theirs" | null)[]): string | null {
  const lines: string[] = [];
  let index = 0;
  for (const chunk of chunks) {
    if (chunk.kind === "same") {
      lines.push(...chunk.lines);
      continue;
    }
    const choice = choices[index];
    index += 1;
    if (choice === undefined || choice === null) return null;
    lines.push(...(choice === "mine" ? chunk.mine : chunk.theirs));
  }
  return lines.join("\n");
}
