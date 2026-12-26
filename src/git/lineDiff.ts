// Asks Git which lines two texts share.

import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { Git } from './run';

/** A changed stretch: `lengthA` lines from `a` became `lengthB` lines from `b`. Counted from 0. */
export interface Change { a: number; lengthA: number; b: number; lengthB: number }

/** Reads the `@@ -a,b +c,d @@` headers of a diff made with no context lines. */
export function parseChanges(diff: string): Change[] {
  return [...diff.matchAll(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/gm)].map(([, a, countA = '1', b, countB = '1']) => {
    const lengthA = Number(countA), lengthB = Number(countB);
    // An empty side names the line before it. Any other side names its first line, counted from 1.
    return { a: Number(a) - (lengthA ? 1 : 0), lengthA, b: Number(b) - (lengthB ? 1 : 0), lengthB };
  });
}

/** The lines two texts share, as pairs of positions counted from 0. */
export function sharedLines(changes: Change[], lengthA: number, lengthB: number): [number, number][] {
  const pairs: [number, number][] = [];
  let i = 0, j = 0;
  for (const change of [...changes, { a: lengthA, lengthA: 0, b: lengthB, lengthB: 0 }]) {
    while (i < change.a && j < change.b) { pairs.push([i++, j++]); }
    i = change.a + change.lengthA;
    j = change.b + change.lengthB;
  }
  return pairs;
}

/** The texts are written to a private temporary folder, because one of them can be an unsaved edit. */
export async function matchLines(git: Git, a: string[], b: string[], signal?: AbortSignal): Promise<[number, number][]> {
  const folder = await mkdtemp(path.join(tmpdir(), 'simple-git-graph-'));
  try {
    const files = [path.join(folder, 'a'), path.join(folder, 'b')];
    await Promise.all([a, b].map((lines, i) => writeFile(files[i], lines.map(line => `${line}\n`).join(''), { mode: 0o600 })));
    const diff = await git.read(
      ['diff', '--no-index', '--text', '-U0', '--inter-hunk-context=0', '--diff-algorithm=histogram', '--no-ext-diff', '--no-textconv', '--', ...files],
      { signal, allow: [1] },
    );
    return sharedLines(parseChanges(diff), a.length, b.length);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}
