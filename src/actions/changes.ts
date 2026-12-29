// Actions on uncommitted changes and stashes.

import { short } from '../git/names';
import { readStashes, Stash } from '../git/refs';
import { Git, GitError } from '../git/run';
import { readStatus } from '../git/status';
import { inline, listed, plural } from '../text';
import { Done, keptSubmodules, noIntentToAdd, Plan, ready, readyAndClean, Refused, resettable, submoduleNote, tracked } from './plan';
import { diffWrites, NO_RECURSE, overwrites, snapshot, treeWrites, unchanged, Write } from './safety';

/** Keeps a copy of uncommitted changes that nothing else refers to, so they can be brought back for a while. */
export const saveChanges = async (git: Git): Promise<string> => (await git.change(['stash', 'create'])).trim();

export async function discardChanges(git: Git): Promise<Plan> {
  await ready(git);
  const before = await snapshot(git), { status } = before, files = resettable(status), kept = keptSubmodules(status);
  if (!status.head) { throw new Refused('There are no commits yet, so there is nothing to go back to.'); }
  noIntentToAdd(status);
  await overwrites(git, await treeWrites(git, 'HEAD'), true);
  if (!files.length) {
    throw new Refused(kept.length ? `The only changes are inside ${kept.length === 1 ? 'the submodule' : 'submodules'} ${inline(kept)}. Discard doesn't reach into submodules, so nothing was changed.` : 'There are no uncommitted changes to discard.');
  }
  return {
    confirm: {
      question: `Discard all uncommitted changes in ${plural(files.length, 'file')}?`,
      detail: `Staged and unstaged changes are both removed:\n${listed(files, 20)}\n\n${kept.length ? `${submoduleNote(kept)}\n\n` : ''}New files that Git doesn't track stay. Afterwards you get a command that can bring the changes back for a while.`,
      keep: 'Keep Changes', go: 'Discard Changes',
    },
    run: async () => {
      await unchanged(git, before);
      await overwrites(git, await treeWrites(git, 'HEAD'), true);
      const saved = await saveChanges(git);
      await git.change([...NO_RECURSE, 'reset', '--hard', 'HEAD', '--']);
      const left = kept.length ? ` Work inside ${inline(kept)} was left as it was.` : '';
      return { message: `Discarded uncommitted changes in ${plural(files.length, 'file')}.${left}`, undo: saved && `git stash apply --index ${saved}` };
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
  const before = await snapshot(git, files);
  return {
    confirm: {
      question: `Delete ${plural(files.length, 'untracked file')} for good?`,
      detail: `${listed(files, 20)}\n\nGit has no copy of ${files.length === 1 ? 'it' : 'them'}, so this can't be undone. Ignored files aren't touched.`,
      keep: 'Keep Files', go: `Delete ${plural(files.length, 'File')}`,
    },
    run: async () => {
      await unchanged(git, before, files);
      for (let i = 0; i < files.length; i += 200) {
        await git.change(['--literal-pathspecs', '-c', 'clean.requireForce=true', 'clean', '--force', '--quiet', '--', ...files.slice(i, i + 200)]);
      }
      return { message: `Deleted ${plural(files.length, 'untracked file')}.` };
    },
  };
}

export async function stash(git: Git, message: string, untracked: boolean): Promise<Plan> {
  const status = await ready(git);
  // A stash holds which commit a submodule is at, not what is in it.
  const inside = status.files.filter(f => f.submodule && !f.staged && f.submodule[1] !== 'C').map(f => f.path);
  const files = (untracked ? status.files.map(f => f.path) : tracked(status)).filter(file => !inside.includes(file));
  if (!status.head) { throw new Refused('Make a first commit before you stash.'); }
  noIntentToAdd(status);
  if (!files.length) { throw new Refused('There is nothing to stash.'); }
  return {
    run: async () => {
      await git.change([...NO_RECURSE, 'stash', 'push', ...(untracked ? ['--include-untracked'] : []), ...(message ? [`--message=${message}`] : [])]);
      return { message: `Stashed changes in ${plural(files.length, 'file')}.`, undo: 'git stash pop --index' };
    },
  };
}

/** Stashes are numbered from the newest, so a number can come to mean another stash. The hash can't. */
async function find(git: Git, hash: string): Promise<Stash> {
  const found = (await readStashes(git)).find(s => s.hash === hash);
  if (!found) { throw new Refused('That stash no longer exists.'); }
  return found;
}

/** What bringing back a stash writes: what it changed, what it had staged, and the untracked files it holds. */
async function stashWrites(git: Git, hash: string): Promise<Write[]> {
  const untracked = (await git.read(['rev-parse', '--verify', '--quiet', `${hash}^3`], { allow: [1] })).trim();
  return [...await diffWrites(git, `${hash}^1`, hash), ...await diffWrites(git, `${hash}^1`, `${hash}^2`), ...(untracked ? await treeWrites(git, untracked) : [])];
}

export async function applyStash(git: Git, hash: string, drop: boolean): Promise<Plan> {
  await readyAndClean(git, 'bring back a stash');
  const { message } = await find(git, hash);
  await overwrites(git, await stashWrites(git, hash));
  return {
    run: async (): Promise<Done> => {
      await overwrites(git, await stashWrites(git, hash));
      try {
        await git.change([...NO_RECURSE, 'stash', drop ? 'pop' : 'apply', `stash@{${(await find(git, hash)).index}}`]);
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
