// Lines every other version up against the base and describes the result as one list of rows.

/** One version's text on a row, or null when it has no line there. */
export type Cell = string | null;

export interface Row {
  /** By column. Columns with no file are null throughout. */
  text: Cell[];
  /** Line number by column, 0 where there is no line. */
  line: number[];
  /** By column: how it differs from the base. Null where it matches. */
  diff: (Diff | null)[];
}

/** Characters `from` up to `to` of a line. */
export type Range = [from: number, to: number];

/** The characters that differ, when both versions have a line. Null when only one has. */
export interface Diff { range: Range | null }

/** A run of consecutive changed rows, and the columns that differ in it. */
export interface Hunk { row: number; length: number; columns: number[] }

/** A run of unchanged rows to collapse. */
export interface Fold { row: number; length: number }

export interface Comparison { rows: Row[]; hunks: Hunk[]; folds: Fold[]; /** Changed rows by column. */ changed: number[] }

/** Positions of lines that the base and another version share, both counted from 0 and rising. */
export type Pairs = [number, number][];

const FOLD_OVER_ROWS = 40;
const CONTEXT = 3;
const MIN_FOLD = 4;

/** Splits as Git does. Whether a line ends in CRLF or LF makes no difference. */
export const splitLines = (text: string): string[] => {
  const lines = text.split('\n');
  if (lines[lines.length - 1] === '') { lines.pop(); }
  return lines.map(line => (line.endsWith('\r') ? line.slice(0, -1) : line));
};

const tokens = (line: string): string[] => line.match(/\s+|[\p{L}\p{N}_$]+|[^]/gu) ?? [];
const size = (list: string[]): number => list.reduce((n, token) => n + token.length, 0);

/** The part of `mine` left after dropping the words it shares with `base` at the start and end. */
export function differingRange(mine: string, base: string): Range {
  const x = tokens(mine), y = tokens(base);
  let start = 0, end = 0;
  while (start < x.length && start < y.length && x[start] === y[start]) { start++; }
  while (end < x.length - start && end < y.length - start && x[x.length - 1 - end] === y[y.length - 1 - end]) { end++; }
  const from = size(x.slice(0, start)), after = size(x.slice(x.length - end));
  return [from, mine.length - after];
}

/** `files` holds each column's lines, or null for a missing file. `pairs` holds what each column shares with the base. */
export function compare(files: (string[] | null)[], base: number, pairs: Pairs[]): Comparison {
  const baseLines = files[base] ?? [];
  const others = files.flatMap((lines, column) => {
    if (!lines || column === base) { return []; }
    const paired = new Array<number>(baseLines.length).fill(-1), inserted = new Map<number, number[]>();
    let i = 0, j = 0;
    for (const [toI, toJ] of [...pairs[column], [baseLines.length, lines.length]]) {
      while (i < toI && j < toJ) { paired[i++] = j++; }
      if (j < toJ) { inserted.set(toI, Array.from({ length: toJ - j }, (_, k) => j + k)); }
      if (toI < baseLines.length) { paired[toI] = toJ; }
      i = toI + 1;
      j = toJ + 1;
    }
    return [{ column, lines, paired, inserted }];
  });

  const rows: Row[] = [];
  const add = (baseIndex: number, indexIn: (other: typeof others[number]) => number): void => {
    const row: Row = { text: files.map(() => null), line: files.map(() => 0), diff: files.map(() => null) };
    row.text[base] = baseLines[baseIndex] ?? null;
    row.line[base] = baseIndex + 1;
    for (const other of others) {
      const at = indexIn(other), { column } = other;
      row.text[column] = other.lines[at] ?? null;
      row.line[column] = at + 1;
      const mine = row.text[column], theirs = row.text[base];
      if (mine === theirs) { continue; }
      row.diff[column] = { range: mine === null || theirs === null ? null : differingRange(mine, theirs) };
    }
    rows.push(row);
  };
  for (let i = 0; i <= baseLines.length; i++) {
    const depth = Math.max(0, ...others.map(other => other.inserted.get(i)?.length ?? 0));
    for (let k = 0; k < depth; k++) { add(-1, other => other.inserted.get(i)?.[k] ?? -1); }
    if (i < baseLines.length) { add(i, other => other.paired[i]); }
  }

  const hunks: Hunk[] = [], changed = files.map(() => 0);
  rows.forEach((row, r) => {
    row.diff.forEach((diff, column) => { if (diff) { changed[column]++; } });
    const columns = row.diff.flatMap((diff, column) => (diff ? [column] : []));
    if (!columns.length) { return; }
    const last = hunks[hunks.length - 1];
    if (last && last.row + last.length === r) { last.length++; last.columns = [...new Set([...last.columns, ...columns])]; }
    else { hunks.push({ row: r, length: 1, columns }); }
  });
  return { rows, hunks, folds: foldsBetween(hunks, rows.length), changed };
}

function foldsBetween(hunks: Hunk[], total: number): Fold[] {
  if (total <= FOLD_OVER_ROWS) { return []; }
  return Array.from({ length: hunks.length + 1 }, (_, after) => {
    const above = hunks[after - 1], below = hunks[after];
    const row = above ? above.row + above.length + CONTEXT : 0;
    return { row, length: (below ? below.row - CONTEXT : total) - row };
  }).filter(fold => fold.length >= MIN_FOLD);
}
