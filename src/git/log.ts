// Reads commits as Git finds them, so the first ones can be shown before the last ones are known.

import { StringDecoder } from 'node:string_decoder';
import { Git } from './run';

export interface Commit { hash: string; parents: string[]; author: string; email: string; date: number; subject: string; /** Marks a commit of the one pull request that is being looked at. */ pull?: number }

export type Order = 'date' | 'topology';

const FIELDS = ['%H', '%P', '%aN', '%aE', '%at', '%s'];
const LIMIT_MS = 120_000;

/** Turns chunks of `git log -z` output into commits. Chunks can end anywhere, even inside a character. */
export function commitReader(onCommit: (commit: Commit) => void): (chunk: Buffer) => void {
  const decoder = new StringDecoder('utf8');
  let rest = '';
  return chunk => {
    const fields = (rest + decoder.write(chunk)).split('\0');
    const whole = Math.floor((fields.length - 1) / FIELDS.length) * FIELDS.length;
    for (let i = 0; i < whole; i += FIELDS.length) {
      const [hash, parents, author, email, date, subject] = fields.slice(i, i + FIELDS.length);
      onCommit({ hash, parents: parents.split(' ').filter(Boolean), author, email, date: Number(date), subject });
    }
    rest = fields.slice(whole).join('\0');
  };
}

/** The commits that changed any of these files or folders, as `git log -- path` lists them. */
export async function readChanged(git: Git, tips: string[], paths: string[], signal?: AbortSignal): Promise<Set<string>> {
  if (!tips.length) { return new Set(); }
  const text = await git.read(['log', '--stdin', '--format=%H', '--', ...paths], { input: `${[...new Set(tips)].join('\n')}\n`, signal, timeoutMs: LIMIT_MS });
  return new Set(text.split('\n').filter(Boolean));
}

/** Which of these commits have been fetched. */
export async function present(git: Git, hashes: string[]): Promise<Set<string>> {
  if (!hashes.length) { return new Set(); }
  const text = await git.read(['cat-file', '--batch-check'], { input: `${hashes.join('\n')}\n` });
  return new Set(text.split('\n').flatMap(line => { const [hash, type] = line.split(' '); return type === 'commit' ? [hash] : []; }));
}

/** Every path under `folder` that those commits changed, including ones that are gone. */
export async function readNames(git: Git, tips: string[], folder: string, signal?: AbortSignal): Promise<string[]> {
  if (!tips.length) { return []; }
  const text = await git.read(['log', '--stdin', '-z', '--format=', '--name-only', '--no-renames', '--', folder], { input: `${[...new Set(tips)].join('\n')}\n`, signal, timeoutMs: LIMIT_MS });
  return [...new Set(text.split('\0').map(name => name.replace(/^\n+/, '')).filter(Boolean))].sort();
}

/** The newest commit reachable from `tip` that changed this file or folder. */
export async function lastChange(git: Git, tip: string, path: string, signal?: AbortSignal): Promise<string | undefined> {
  return (await git.read(['log', '-1', '--format=%H', tip, '--', path], { signal, timeoutMs: LIMIT_MS })).trim() || undefined;
}

/** Walks history back from `tips`, which are hashes, so refs that move meanwhile don't matter. */
export async function readLog(
  git: Git, tips: string[], options: { order: Order; limit: number; signal?: AbortSignal }, onCommit: (commit: Commit) => void,
): Promise<void> {
  if (!tips.length) { return; }
  await git.read(
    ['log', '--stdin', '-z', `--${options.order === 'date' ? 'date' : 'topo'}-order`, `--max-count=${options.limit}`, `--format=${FIELDS.join('%x00')}`],
    { input: `${[...new Set(tips)].join('\n')}\n`, signal: options.signal, timeoutMs: LIMIT_MS, onData: commitReader(onCommit) },
  );
}
