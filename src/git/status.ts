// What is checked out, and what has changed since the last commit.

import { access } from 'node:fs/promises';
import * as path from 'node:path';
import { Git } from './run';

export interface FileState {
  path: string;
  oldPath?: string;
  /** Git's letter for the change that is staged, and for the one that isn't. Empty if there is none. */
  staged: string;
  unstaged: string;
  untracked?: boolean;
  conflict?: boolean;
  /** For a submodule, Git's letters: S, then C if it is at another commit, M if files in it changed, U if it has untracked files. */
  submodule?: string;
}

export interface Status {
  /** Undefined before the first commit. */
  head?: string;
  /** Undefined when a commit is checked out instead of a branch. */
  branch?: string;
  upstream?: string;
  ahead: number;
  behind: number;
  files: FileState[];
}

/** Parses `git status --porcelain=v2 -z --branch`. */
export function parseStatus(text: string): Status {
  const status: Status = { ahead: 0, behind: 0, files: [] };
  const records = text.split('\0');
  const after = (record: string, fields: number): string => record.split(' ').slice(fields).join(' ');
  const letters = (record: string): { staged: string; unstaged: string } =>
    ({ staged: record[2].replace('.', ''), unstaged: record[3].replace('.', '') });
  const module = (record: string): { submodule?: string } => { const field = record.split(' ')[2]; return field.startsWith('S') ? { submodule: field } : {}; };
  for (let i = 0; i < records.length; i++) {
    const record = records[i];
    if (record.startsWith('# branch.oid ')) { const oid = after(record, 2); if (oid !== '(initial)') { status.head = oid; } }
    else if (record.startsWith('# branch.head ')) { const head = after(record, 2); if (head !== '(detached)') { status.branch = head; } }
    else if (record.startsWith('# branch.upstream ')) { status.upstream = after(record, 2); }
    else if (record.startsWith('# branch.ab ')) {
      const [ahead, behind] = after(record, 2).split(' ').map(Number);
      status.ahead = ahead;
      status.behind = Math.abs(behind);
    }
    else if (record.startsWith('1 ')) { status.files.push({ path: after(record, 8), ...letters(record), ...module(record) }); }
    else if (record.startsWith('2 ')) { status.files.push({ path: after(record, 9), oldPath: records[++i], ...letters(record), ...module(record) }); }
    else if (record.startsWith('u ')) { status.files.push({ path: after(record, 10), staged: '', unstaged: 'U', conflict: true }); }
    else if (record.startsWith('? ')) { status.files.push({ path: record.slice(2), staged: '', unstaged: 'A', untracked: true }); }
  }
  return status;
}

export const readStatus = async (git: Git, signal?: AbortSignal): Promise<Status> =>
  parseStatus(await git.read(['status', '--porcelain=v2', '-z', '--branch', '--untracked-files=all'], { signal }));

export type Operation = 'rebase' | 'merge' | 'cherry-pick' | 'revert';

const MARKERS: [Operation, string][] = [
  ['rebase', 'rebase-merge'], ['rebase', 'rebase-apply'], ['merge', 'MERGE_HEAD'], ['cherry-pick', 'CHERRY_PICK_HEAD'], ['revert', 'REVERT_HEAD'],
];

/** An action that Git has started and not finished, usually because of a conflict. */
export async function readOperation(git: Git): Promise<Operation | undefined> {
  const places = (await git.read(['rev-parse', ...MARKERS.flatMap(([, file]) => ['--git-path', file])])).split('\n');
  for (const [i, [operation]] of MARKERS.entries()) {
    try { await access(path.resolve(git.root, places[i])); return operation; } catch { /* not this one */ }
  }
  return undefined;
}
