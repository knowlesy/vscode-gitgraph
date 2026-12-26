// Who last changed each line of a file.

import { Git, GitError } from './run';

export interface BlameCommit {
  hash: string;
  author: string;
  email: string;
  /** Seconds since 1970. */
  date: number;
  summary: string;
  /** The file's path in this commit, and in the one before it if the file existed there. */
  path: string;
  previous?: { hash: string; path: string };
  uncommitted: boolean;
}

export interface BlameLine { commit: BlameCommit; /** Line number in the commit's version, from 1. */ line: number }

/** Parses `git blame --porcelain`. Keys are line numbers in the file as it is now, from 1. */
export function parseBlame(text: string): Map<number, BlameLine> {
  const lines = new Map<number, BlameLine>(), commits = new Map<string, BlameCommit>();
  let current: BlameCommit | undefined;
  for (const row of text.split('\n')) {
    const header = /^([0-9a-f]{40}|[0-9a-f]{64}) (\d+) (\d+)/.exec(row);
    if (header) {
      const [, hash, from, to] = header;
      current = commits.get(hash) ?? { hash, author: '', email: '', date: 0, summary: '', path: '', uncommitted: /^0+$/.test(hash) };
      commits.set(hash, current);
      lines.set(Number(to), { commit: current, line: Number(from) });
      continue;
    }
    if (!current || row.startsWith('\t')) { continue; }
    const space = row.indexOf(' '), key = row.slice(0, space), value = row.slice(space + 1);
    if (key === 'author') { current.author = value; }
    else if (key === 'author-mail') { current.email = value.replace(/^<|>$/g, ''); }
    else if (key === 'author-time') { current.date = Number(value); }
    else if (key === 'summary') { current.summary = value; }
    else if (key === 'filename') { current.path = value; }
    else if (key === 'previous') { current.previous = { hash: value.slice(0, value.indexOf(' ')), path: value.slice(value.indexOf(' ') + 1) }; }
  }
  return lines;
}

/**
 * Blames lines `from` to `to`, counted from 1. `contents` is the text to use when the editor has unsaved edits.
 * Returns undefined when Git has no history for the file, and an empty map when `from` is past its last line.
 */
export async function blame(
  git: Git, path: string, from: number, to: number, contents?: string, signal?: AbortSignal,
): Promise<Map<number, BlameLine> | undefined> {
  const args = ['blame', '--porcelain', '-L', `${from},${to}`, ...(contents === undefined ? [] : ['--contents', '-']), '--', path];
  try {
    return parseBlame(await git.read(args, { input: contents, signal }));
  } catch (error) {
    if (error instanceof GitError && /no such path|bad revision 'HEAD'|no such ref: HEAD|cannot stat/i.test(error.stderr)) { return undefined; }
    if (error instanceof GitError && /has only \d+ lines?/.test(error.stderr)) { return new Map(); }
    throw error;
  }
}
