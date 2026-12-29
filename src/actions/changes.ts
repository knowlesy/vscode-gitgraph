// Actions on uncommitted changes and stashes.

import { lstat } from 'node:fs/promises';
import * as path from 'node:path';
import { short } from '../git/names';
import { readStashes, Stash } from '../git/refs';
import { Git, GitError } from '../git/run';
import { readStatus } from '../git/status';
import { inline, listed, plural } from '../text';
import { Done, Plan, ready, readyAndClean, Refused, tracked, unchanged } from './plan';

/** Keeps a copy of uncommitted changes that nothing else refers to, so they can be brought back for a while. */
export const saveChanges = async (git: Git): Promise<string> => (await git.change(['stash', 'create'])).trim();

/** The path and the folders it is in: `a/b/c`, `a/b` and `a`. */
const withFolders = (file: string): string[] => file.split('/').map((_, i, parts) => parts.slice(0, i + 1).join('/'));

const isFolder = (full: string): Promise<boolean> => lstat(full).then(found => found.isDirectory(), () => true);

/**
 * A hard reset deletes whatever is in the way of the files it writes, even if Git ignores it, and nothing can bring that back.
 * So this refuses if a path that the target has and the index doesn't is taken, or if one of its folders is a file.
 */
export async function overwritten(git: Git, hash: string): Promise<void> {
  const added = (await git.read(['diff', '--cached', '--name-only', '-z', '--no-renames', '--diff-filter=D', hash, '--'])).split('\0').filter(Boolean);
  const folders = [...new Set(added.flatMap(file => withFolders(file).slice(0, -1)))], places = [...added];
  for (const folder of folders) { if (!await isFolder(path.join(git.root, folder))) { places.push(folder); } }
  const found: string[] = [];
  for (let i = 0; i < places.length; i += 200) {
    found.push(...(await git.read(['ls-files', '--others', '-z', '--', ...places.slice(i, i + 200)])).split('\0').filter(Boolean));
  }
  const files = [...new Set(found)], them = files.length === 1 ? 'it' : 'them';
  // The names come first, because VS Code cuts a long message off.
  if (files.length) { throw new Refused(`This would overwrite ${inline(files)}. Git doesn't track ${them}, so move or commit ${them} first.`); }
}

export async function discardChanges(git: Git): Promise<Plan> {
  const status = await ready(git), files = tracked(status);
  if (!status.head) { throw new Refused('There are no commits yet, so there is nothing to go back to.'); }
  if (!files.length) { throw new Refused('There are no uncommitted changes to discard.'); }
  await overwritten(git, 'HEAD');
  return {
    confirm: {
      question: `Discard all uncommitted changes in ${plural(files.length, 'file')}?`,
      detail: `Staged and unstaged changes are both removed:\n${listed(files, 20)}\n\nNew files that Git doesn't track stay. Afterwards you get a command that can bring the changes back for a while.`,
      keep: 'Keep Changes', go: 'Discard Changes',
    },
    run: async () => {
      await unchanged(git, status);
      await overwritten(git, 'HEAD');
      const saved = await saveChanges(git);
      await git.change(['reset', '--hard', 'HEAD', '--']);
      return { message: `Discarded uncommitted changes in ${plural(files.length, 'file')}.`, undo: saved && `git stash apply ${saved}` };
    },
  };
}

/** New files that Git neither tracks nor ignores. Repositories inside this one are left out. */
export const untrackedFiles = async (git: Git): Promise<string[]> =>
  (await readStatus(git)).files.filter(f => f.untracked && !f.path.endsWith('/')).map(f => f.path);

/** Deletes exactly the files given, and only those that Git still doesn't track. */
export async function clean(git: Git, chosen: string[]): Promise<Plan> {
  await ready(git);
  const now = new Set(await untrackedFiles(git)), files = chosen.filter(file => now.has(file));
  if (!files.length) { throw new Refused("There are no untracked files to delete."); }
  return {
    confirm: {
      question: `Delete ${plural(files.length, 'untracked file')} for good?`,
      detail: `${listed(files, 20)}\n\nGit has no copy of ${files.length === 1 ? 'it' : 'them'}, so this can't be undone. Ignored files aren't touched.`,
      keep: 'Keep Files', go: `Delete ${plural(files.length, 'File')}`,
    },
    run: async () => {
      for (let i = 0; i < files.length; i += 200) {
        await git.change(['--literal-pathspecs', '-c', 'clean.requireForce=true', 'clean', '--force', '--quiet', '--', ...files.slice(i, i + 200)]);
      }
      return { message: `Deleted ${plural(files.length, 'untracked file')}.` };
    },
  };
}

export async function stash(git: Git, message: string, untracked: boolean): Promise<Plan> {
  const status = await ready(git), files = untracked ? status.files : tracked(status);
  if (!status.head) { throw new Refused('Make a first commit before you stash.'); }
  if (!files.length) { throw new Refused('There is nothing to stash.'); }
  return {
    run: async () => {
      await git.change(['stash', 'push', ...(untracked ? ['--include-untracked'] : []), ...(message ? [`--message=${message}`] : [])]);
      return { message: `Stashed changes in ${plural(files.length, 'file')}.`, undo: 'git stash pop' };
    },
  };
}

/** Stashes are numbered from the newest, so a number can come to mean another stash. The hash can't. */
async function find(git: Git, hash: string): Promise<Stash> {
  const found = (await readStashes(git)).find(s => s.hash === hash);
  if (!found) { throw new Refused('That stash no longer exists.'); }
  return found;
}

export async function applyStash(git: Git, hash: string, drop: boolean): Promise<Plan> {
  await readyAndClean(git, 'bring back a stash');
  const { message } = await find(git, hash);
  return {
    run: async (): Promise<Done> => {
      try {
        await git.change(['stash', drop ? 'pop' : 'apply', `stash@{${(await find(git, hash)).index}}`]);
      } catch (error) {
        const conflicts = (await readStatus(git)).files.filter(f => f.conflict).map(f => f.path);
        if (!(error instanceof GitError) || !conflicts.length) { throw error; }
        return {
          message: `"${message}" was applied, but ${plural(conflicts.length, 'file')} ${conflicts.length === 1 ? 'has' : 'have'} conflicts to fix by hand: ${inline(conflicts)}. The stash was kept.`,
          undo: 'git reset --hard HEAD',
        };
      }
      return { message: `Brought back "${message}"${drop ? ' and removed the stash' : '. The stash was kept'}.`, ...(drop && { undo: `git stash store ${hash}` }) };
    },
  };
}

export async function dropStash(git: Git, hash: string): Promise<Plan> {
  const { message } = await find(git, hash);
  return {
    confirm: {
      question: 'Drop this stash?',
      detail: `"${message}"\n\nIts changes are removed from the list of stashes. Afterwards you get a command that can bring it back for a while.`,
      keep: 'Keep Stash', go: 'Drop Stash',
    },
    run: async () => {
      await git.change(['stash', 'drop', `stash@{${(await find(git, hash)).index}}`]);
      return { message: `Dropped the stash "${message}" (${short(hash)}).`, undo: `git stash store ${hash}` };
    },
  };
}
