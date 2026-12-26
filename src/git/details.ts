// What one commit holds, and which files differ between two points.

import { Git } from './run';
import { readStatus } from './status';

export interface CommitDetails {
  hash: string;
  parents: string[];
  author: string;
  email: string;
  date: number;
  committer: string;
  committerEmail: string;
  committed: number;
  message: string;
}

export interface FileChange {
  /** A added, M modified, D deleted, R renamed, C copied, T type changed, U in conflict. */
  status: string;
  path: string;
  oldPath?: string;
  /** Lines added and removed. Absent for a binary file, or when Git wasn't asked. */
  added?: number;
  removed?: number;
  untracked?: boolean;
}

/** Stands for the files on disk, where a hash could be used instead. */
export const WORKING_TREE = 'working-tree';

export async function readCommit(git: Git, hash: string, signal?: AbortSignal): Promise<CommitDetails> {
  const text = await git.read(['log', '-1', '--format=%H%x00%P%x00%aN%x00%aE%x00%at%x00%cN%x00%cE%x00%ct%x00%B', hash, '--'], { signal });
  const [full, parents, author, email, date, committer, committerEmail, committed, message] = text.split('\0');
  return {
    hash: full, parents: parents.split(' ').filter(Boolean), author, email, date: Number(date),
    committer, committerEmail, committed: Number(committed), message: message.trim(),
  };
}

export function parseNameStatus(text: string): FileChange[] {
  const fields = text.split('\0'), files: FileChange[] = [];
  for (let i = 0; i + 1 < fields.length;) {
    const status = fields[i].trim()[0];
    if (status === 'R' || status === 'C') {
      files.push({ status, oldPath: fields[i + 1], path: fields[i + 2] });
      i += 3;
    } else {
      files.push({ status, path: fields[i + 1] });
      i += 2;
    }
  }
  return files;
}

/** Adds line counts from `git diff --numstat -z`, where a binary file has dashes instead. */
export function addCounts(files: FileChange[], numstat: string): void {
  const byPath = new Map(files.map(file => [file.path, file]));
  const fields = numstat.split('\0');
  for (let i = 0; i < fields.length; i++) {
    const [added, removed, path] = fields[i].split('\t');
    if (path === undefined) { continue; }
    const file = byPath.get(path || fields[i += 2]);
    if (file && added !== '-') { file.added = Number(added); file.removed = Number(removed); }
  }
}

/** Files that differ. `from` is undefined for a first commit, and `to` can be WORKING_TREE. */
export async function changedFiles(git: Git, from: string | undefined, to: string, signal?: AbortSignal): Promise<FileChange[]> {
  const common = ['-z', '-M', '--no-ext-diff', '--no-textconv'];
  const command = from === undefined
    ? (kind: string) => ['diff-tree', '--root', '--no-commit-id', '-r', kind, ...common, to]
    : (kind: string) => ['diff', kind, ...common, from, ...(to === WORKING_TREE ? [] : [to]), '--'];
  const [names, counts, status] = await Promise.all([
    git.read(command('--name-status'), { signal }),
    git.read(command('--numstat'), { signal }),
    to === WORKING_TREE ? readStatus(git, signal) : undefined,
  ]);
  const files = parseNameStatus(names);
  addCounts(files, counts);
  for (const file of status?.files ?? []) {
    if (file.untracked && !files.some(f => f.path === file.path)) { files.push({ status: 'A', path: file.path, untracked: true }); }
  }
  return files;
}

/** Which paths a commit holds, out of those given. */
export async function pathsIn(git: Git, hash: string, paths: string[], signal?: AbortSignal): Promise<string[]> {
  const found = (await git.read(['ls-tree', '-z', '--full-tree', '--name-only', hash, '--', ...paths], { signal })).split('\0');
  return paths.filter(path => found.includes(path));
}

export const fileAt = (git: Git, hash: string, path: string, signal?: AbortSignal): Promise<Buffer> =>
  git.bytes(['cat-file', 'blob', `${hash}:${path}`], { signal });
