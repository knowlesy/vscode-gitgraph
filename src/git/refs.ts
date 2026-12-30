// Branches, tags, remotes and stashes.

import { Git } from './run';

export interface Ref {
  kind: 'branch' | 'remote' | 'tag';
  /** Without the refs/... prefix, so `main`, `origin/main` or `v1.0`. */
  name: string;
  /** The commit it points to. */
  hash: string;
  /** What the ref itself holds. For an annotated tag this is the tag, not the commit. */
  object: string;
  /** A branch's upstream, such as `origin/main`. */
  upstream?: string;
}

export interface Refs {
  list: Ref[];
  /** Each remote's default branch, where the clone recorded it. */
  defaults: Map<string, string>;
}

export interface Stash { index: number; hash: string; base: string; date: number; message: string; author: string; email: string }

const FORMAT = ['refname', 'objectname', 'objecttype', '*objectname', '*objecttype', 'upstream', 'symref'].map(f => `%(${f})`).join('%00');
const KINDS = [['branch', 'refs/heads/'], ['remote', 'refs/remotes/'], ['tag', 'refs/tags/']] as const;

export function parseRefs(text: string): Refs {
  const list: Ref[] = [], defaults = new Map<string, string>();
  for (const line of text.split('\n')) {
    const [full, object, type, peeled, peeledType, upstream, target] = line.split('\0');
    const found = KINDS.find(([, prefix]) => full.startsWith(prefix));
    if (!found) { continue; }
    const [kind, prefix] = found, name = full.slice(prefix.length);
    if (target) {
      const remote = name.replace(/\/HEAD$/, '');
      if (kind === 'remote' && target.startsWith(`${prefix}${remote}/`)) { defaults.set(remote, target.slice(prefix.length + remote.length + 1)); }
      continue;
    }
    const hash = type === 'commit' ? object : peeledType === 'commit' ? peeled : undefined;
    if (!hash) { continue; } // A tag can name a file or folder, which isn't in the graph.
    list.push({ kind, name, hash, object, ...(upstream.startsWith('refs/remotes/') && { upstream: upstream.slice('refs/remotes/'.length) }) });
  }
  return { list, defaults };
}

export const readRefs = async (git: Git, signal?: AbortSignal): Promise<Refs> =>
  parseRefs(await git.read(['for-each-ref', `--format=${FORMAT}`, 'refs/heads', 'refs/remotes', 'refs/tags'], { signal }));

export async function readStashes(git: Git, signal?: AbortSignal): Promise<Stash[]> {
  const text = await git.read(['stash', 'list', '-z', '--format=%H%x00%P%x00%ct%x00%gs%x00%aN%x00%aE'], { signal });
  const fields = text.split('\0'), stashes: Stash[] = [];
  for (let i = 0; i + 5 < fields.length; i += 6) {
    const [hash, parents, date, message, author, email] = fields.slice(i, i + 6);
    stashes.push({ index: i / 6, hash, base: parents.split(' ')[0], date: Number(date), message, author, email });
  }
  return stashes;
}

export const readRemotes = async (git: Git): Promise<string[]> => (await git.read(['remote'])).split('\n').filter(Boolean);

/** Splits `origin/feature/x` into its remote and branch. Remote names may contain slashes too. */
export function splitRemote(name: string, remotes: string[]): { remote: string; branch: string } | undefined {
  const remote = remotes.filter(r => name.startsWith(`${r}/`)).sort((a, b) => b.length - a.length)[0];
  return remote === undefined ? undefined : { remote, branch: name.slice(remote.length + 1) };
}
