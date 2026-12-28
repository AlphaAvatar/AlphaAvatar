/**
 * A file's text edited here, merged with the text saved meanwhile (Setup · Original file): line
 * by line, over the text both began from. Where only one side changed lines, its lines are
 * taken; where both changed the same lines alike, once; where they changed them otherwise, the
 * overlap is the person's to decide (`conflict`), never taken from either side by itself.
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

/** `mine` and `theirs`, each `base` as changed, merged line by line. */
export function merge3(base: string, mine: string, theirs: string): readonly MergeChunk[] {
  const [b, m, t] = [base.split("\n"), mine.split("\n"), theirs.split("\n")];
  if (Math.max(b.length, m.length, t.length) > MAX_LINES) return [{ kind: "conflict", base: b, mine: m, theirs: t }];

  const inMine = kept(b, m);
  const inTheirs = kept(b, t);
  const chunks: MergeChunk[] = [];
  const settle = (lines: readonly string[]) => {
    if (lines.length === 0) return;
    const last = chunks[chunks.length - 1];
    if (last?.kind === "same") chunks[chunks.length - 1] = { kind: "same", lines: [...last.lines, ...lines] };
    else chunks.push({ kind: "same", lines });
  };

  let i = 0;
  let a = 0;
  let c = 0;
  while (i < b.length || a < m.length || c < t.length) {
    if (i < b.length && inMine[i] === a && inTheirs[i] === c) {
      settle([b[i]!]);
      i += 1;
      a += 1;
      c += 1;
      continue;
    }
    // The next line both sides kept: everything before it, on each side, is one stretch.
    let next = i;
    while (next < b.length && (inMine[next] === -1 || inTheirs[next] === -1)) next += 1;
    const ends: readonly [number, number] = next < b.length ? [inMine[next]!, inTheirs[next]!] : [m.length, t.length];
    const was = b.slice(i, next);
    const ours = m.slice(a, ends[0]);
    const other = t.slice(c, ends[1]);
    if (alike(ours, was)) settle(other);
    else if (alike(other, was) || alike(ours, other)) settle(ours);
    else chunks.push({ kind: "conflict", base: was, mine: ours, theirs: other });
    [i, a, c] = [next, ends[0], ends[1]];
  }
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
