// Every commit that changed one file, under whatever name it had, and how those commits connect.

import { Commit } from './log';
import { FileChange, parseNameStatus, pathsIn } from './details';
import { Git } from './run';

/** A commit and the file's path in it. The path is undefined for a merge until it is looked up. */
export interface FileCommit extends Commit { path?: string; status?: string }

export interface FileHistory { commits: FileCommit[]; names: string[]; /** Older commits were left out. */ capped: boolean }

const FORMAT = ['%x01%H', '%P', '%aN', '%aE', '%at', '%s', ''].join('%x00');
const LIMIT = ['--name-status', '-z', '-M', '--no-ext-diff', '--no-textconv'];

/** Parses `git log --name-status -z` with FORMAT. */
export function parseFileLog(text: string): { commit: Commit; files: FileChange[] }[] {
  const fields = text.split('\0'), result: { commit: Commit; files: FileChange[] }[] = [];
  const starts = fields.flatMap((field, i) => (/^\x01[0-9a-f]{40,64}$/.test(field) ? [i] : []));
  starts.forEach((start, k) => {
    const [hash, parents, author, email, date, subject] = fields.slice(start, start + 6);
    const commit = { hash: hash.slice(1), parents: parents.split(' ').filter(Boolean), author, email, date: Number(date), subject };
    const names = fields.slice(start + 6, starts[k + 1] ?? fields.length).filter(field => field.trim());
    result.push({ commit, files: parseNameStatus(names.map(name => `${name}\0`).join('')) });
  });
  return result;
}

/**
 * Works out the file's path in each commit, newest first, and leaves out commits that only touched an
 * unrelated file which once used one of the names.
 */
export function followPaths(entries: { commit: Commit; files: FileChange[] }[], current: string): FileCommit[] {
  /** The path each commit should have, according to its children. Undefined once a merge makes that unclear. */
  const expected = new Map<string, string | undefined>();
  const skipped = new Map<string, string[]>();
  const kept: FileCommit[] = [];
  const known = new Set(entries.map(entry => entry.commit.hash));
  const expect = (hash: string, path: string | undefined): void => {
    if (!expected.has(hash)) { expected.set(hash, path); }
    else if (expected.get(hash) !== path) { expected.set(hash, undefined); }
  };
  for (const { commit, files } of entries) {
    const path = expected.has(commit.hash) ? expected.get(commit.hash) : current;
    const file = files.find(f => f.path === path) ?? (path === undefined ? files[0] : undefined);
    const merge = commit.parents.length > 1;
    if (!file && !merge) {
      skipped.set(commit.hash, commit.parents);
      commit.parents.forEach(parent => expect(parent, path));
      continue;
    }
    kept.push({ ...commit, path: file?.path, status: file?.status });
    commit.parents.forEach(parent => expect(parent, merge ? undefined : file?.oldPath ?? file?.path));
  }
  const reconnect = (hash: string): string[] => skipped.has(hash) ? skipped.get(hash)!.flatMap(reconnect) : known.has(hash) ? [hash] : [];
  return kept.map(commit => ({ ...commit, parents: [...new Set(commit.parents.flatMap(reconnect))] }));
}

/** `tips` are the hashes to go back from, if not what is checked out. */
export async function readFileHistory(git: Git, path: string, limit: number, signal?: AbortSignal, tips: string[] = []): Promise<FileHistory> {
  // Git calls it an error when there are no commits at all.
  if (!await git.read(['rev-parse', '--verify', '--quiet', 'HEAD'], { signal, allow: [1] })) { return { commits: [], names: [path], capped: false }; }
  // `--follow` finds the earlier names but loses merges, so a second look with all the names finds how commits connect.
  const followed = parseFileLog(await git.read(['log', '--follow', `--max-count=${limit}`, ...LIMIT, `--format=${FORMAT}`, ...tips, '--', path], { signal }));
  const names = [...new Set([path, ...followed.flatMap(({ files }) => files.flatMap(f => (f.oldPath ? [f.path, f.oldPath] : [f.path])))])];
  const entries = parseFileLog(await git.read(['log', '--parents', '--topo-order', `--max-count=${limit}`, ...LIMIT, `--format=${FORMAT}`, ...tips, '--', ...names], { signal }));
  return { commits: followPaths(entries, path), names, capped: entries.length >= limit };
}

/** The file's path in a commit, or undefined if it isn't there. */
export async function pathAt(git: Git, history: FileHistory, commit: FileCommit, signal?: AbortSignal): Promise<string | undefined> {
  if (commit.status === 'D') { return undefined; }
  return commit.path ?? (await pathsIn(git, commit.hash, history.names, signal))[0];
}
