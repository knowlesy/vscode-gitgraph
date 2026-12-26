// Reads commits as Git finds them, so the first ones can be shown before the last ones are known.

import { StringDecoder } from 'node:string_decoder';
import { Git } from './run';

export interface Commit { hash: string; parents: string[]; author: string; email: string; date: number; subject: string }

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
