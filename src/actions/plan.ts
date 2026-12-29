// What every action has in common: check first, say what will happen, then do it.

import { short } from '../git/names';
import { Git, GitError } from '../git/run';
import { FileState, Operation, readOperation, readStatus, Status } from '../git/status';
import { inline, listed, plural } from '../text';
import { Refused } from './refused';
import { NO_RECURSE, overwrites, rangeWrites, readState, snapshot, treeWrites, unchanged, Write } from './safety';

export { Refused };

export interface Done {
  message: string;
  /** A command that puts things back. */
  undo?: string;
  /** Git stopped partway. The user has to continue, skip or abort. */
  stopped?: Operation;
}

export interface Plan<Result extends Done = Done> {
  /** Present when the action can lose work. It must be agreed to first. */
  confirm?: { question: string; detail: string; /** The safe choice, shown first. */ keep: string; go: string };
  run(): Promise<Result>;
}

export const names: Record<Operation, string> = { rebase: 'rebase', merge: 'merge', 'cherry-pick': 'cherry-pick', revert: 'revert' };

/** Quotes a word for a command the user may paste into a shell. */
export const word = (text: string): string => (/^[\w./@:+-]+$/.test(text) ? text : `'${text.replace(/'/g, `'\\''`)}'`);

export const tracked = (status: Status): string[] => status.files.filter(f => !f.untracked).map(f => f.path);

export const count = async (git: Git, ...range: string[]): Promise<number> => Number(await git.read(['rev-list', '--count', ...range]));

export const isAncestor = async (git: Git, older: string, newer: string): Promise<boolean> => {
  try { await git.read(['merge-base', '--is-ancestor', older, newer]); return true; } catch (error) {
    if (error instanceof GitError && error.code === 1) { return false; }
    throw error;
  }
};

export const hashOf = async (git: Git, ref: string): Promise<string | undefined> =>
  (await git.read(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], { allow: [1] })).trim() || undefined;

/** Short lines such as "1a2b3c4d Fix search", newest first. */
export async function commitLines(git: Git, ...range: string[]): Promise<string[]> {
  const text = await git.read(['log', '-z', '--format=%H%x00%s', ...range, '--']);
  const fields = text.split('\0'), lines: string[] = [];
  for (let i = 0; i + 1 < fields.length; i += 2) { lines.push(`${short(fields[i])} ${fields[i + 1]}`); }
  return lines;
}

/** Status, once it is certain that no other action is half done. */
export async function ready(git: Git): Promise<Status> {
  const [status, operation] = await Promise.all([readStatus(git), readOperation(git)]);
  if (operation) { throw new Refused(`A ${names[operation]} is still in progress. Continue or abort it first.`); }
  if (status.files.some(f => f.conflict)) { throw new Refused('Some files still have conflicts. Fix and stage them first.'); }
  return status;
}

/** As `ready`, and with nothing uncommitted in files Git tracks. */
export async function readyAndClean(git: Git, purpose: string): Promise<Status & { head: string }> {
  const status = await ready(git), files = tracked(status);
  if (!status.head) { throw new Refused('There are no commits yet.'); }
  if (files.length) {
    throw new Refused(`You have uncommitted changes in ${plural(files.length, 'file')}. Commit or stash them before you ${purpose}.`);
  }
  return { ...status, head: status.head };
}

const submodules = (file: FileState): boolean => Boolean(file.submodule) && !file.staged;

/** Changed files that resetting can't touch: submodules with nothing staged. What is inside them stays. */
export const keptSubmodules = (status: Status): string[] => status.files.filter(submodules).map(f => f.path);

/** Changed files that resetting throws away. */
export const resettable = (status: Status): string[] => status.files.filter(f => !f.untracked && !submodules(f)).map(f => f.path);

export const submoduleNote = (kept: string[]): string =>
  `Work inside ${kept.length === 1 ? 'this submodule' : 'these submodules'} stays as it is, because Git keeps no copy of it: ${inline(kept)}.`;

/** `git add -N` leaves a file that Git can't put in the copy it keeps, or in a stash. */
export function noIntentToAdd(status: Status): void {
  const files = status.files.filter(f => !f.untracked && !f.staged && f.unstaged === 'A').map(f => f.path);
  if (!files.length) { return; }
  const them = files.length === 1 ? 'it' : 'them';
  throw new Refused(`${plural(files.length, 'file')} ${files.length === 1 ? 'was' : 'were'} added with "git add -N", so Git can't keep a copy of your changes. Nothing was changed.`,
    `${listed(files, 20)}\n\nAdd ${them} fully with "git add", or take that back with "git reset -- <file>", then try again.`);
}

/** Commits that only the checked-out commit holds would be on no branch after moving to `target`. */
export async function leaving(git: Git, status: Status, target: string): Promise<Plan['confirm']> {
  if (status.branch || !status.head) { return undefined; }
  const lines = await commitLines(git, status.head, '--not', '--branches', '--tags', '--remotes', target);
  if (!lines.length) { return undefined; }
  const one = lines.length === 1;
  return {
    question: `Leave ${plural(lines.length, 'commit')} that ${one ? 'is' : 'are'} on no branch or tag?`,
    detail: `${listed(lines)}\n\nOnly the checked-out commit holds ${one ? 'it' : 'them'}, so ${one ? 'it' : 'they'} would be hard to find again. To keep ${one ? 'it' : 'them'}, create a branch here first.\n\nYou are at ${short(status.head)}.`,
    keep: 'Stay Here', go: 'Leave Anyway',
  };
}

/** Runs a command that can stop halfway because of a conflict, and explains it if it does. */
export async function attempt(git: Git, args: string[], done: Done, what: string): Promise<Done> {
  try {
    await git.change([...NO_RECURSE, ...args]);
    return done;
  } catch (error) {
    const operation = await readOperation(git);
    if (!operation || !(error instanceof GitError)) { throw error; }
    const status = await readStatus(git), conflicts = status.files.filter(f => f.conflict).map(f => f.path);
    if (conflicts.length) {
      return {
        message: `${what} stopped: ${plural(conflicts.length, 'file')} ${conflicts.length === 1 ? 'has' : 'have'} conflicts: ${inline(conflicts)}. `
          + 'Fix and stage them, then continue. Or abort to go back to how things were.',
        stopped: operation,
      };
    }
    if (!tracked(status).length && operation !== 'merge') {
      return { message: `${what} stopped: this commit has nothing to add here, because its changes are already present. Skip it, or abort.`, stopped: operation };
    }
    return { message: `${what} stopped: ${error.message}`, stopped: operation };
  }
}

async function current(git: Git): Promise<Operation> {
  const operation = await readOperation(git);
  if (!operation) { throw new Refused('Nothing is in progress.'); }
  return operation;
}

/** What Git may write when it goes on with something it stopped partway through: the commits still to come. */
async function toCome(git: Git, operation: Operation): Promise<Write[]> {
  if (operation === 'merge') { return []; }
  if (operation === 'rebase') {
    const [onto, orig, otherOnto, otherOrig] = await readState(git, ['rebase-merge/onto', 'rebase-merge/orig-head', 'rebase-apply/onto', 'rebase-apply/orig-head']);
    const from = onto || otherOnto, to = orig || otherOrig;
    return from && to ? rangeWrites(git, `${from}..${to}`) : [];
  }
  const [todo] = await readState(git, ['sequencer/todo']);
  const hashes = todo.split('\n').flatMap(line => /^(?:pick|revert) ([0-9a-f]+)/.exec(line)?.[1] ?? []);
  // A revert writes what was there before each commit.
  return hashes.length ? rangeWrites(git, '--no-walk', ...(operation === 'revert' ? ['-R'] : []), ...hashes) : [];
}

/** The commit that a stopped merge, rebase, cherry-pick or revert is working on. */
async function stoppedAt(git: Git, operation: Operation): Promise<string> {
  const ref = { merge: 'MERGE_HEAD', rebase: 'REBASE_HEAD', 'cherry-pick': 'CHERRY_PICK_HEAD', revert: 'REVERT_HEAD' }[operation];
  const hash = await hashOf(git, ref);
  return hash ? (await commitLines(git, '-1', hash))[0] : '';
}

const atStake = (status: Status): string => {
  const files = resettable(status), kept = keptSubmodules(status);
  return (files.length ? `\n\nUncommitted changes in ${plural(files.length, 'file')} are at stake:\n${listed(files, 20)}` : '') + (kept.length ? `\n\n${submoduleNote(kept)}` : '');
};

export async function continueOperation(git: Git): Promise<Plan> {
  const operation = await current(git);
  const conflicts = (await readStatus(git)).files.filter(f => f.conflict).map(f => f.path);
  if (conflicts.length) { throw new Refused(`Fix these files and stage them first: ${inline(conflicts)}`); }
  return {
    run: async () => {
      await overwrites(git, await toCome(git, operation));
      return attempt(git, [operation, '--continue'], { message: `The ${names[operation]} is finished.` }, `The ${names[operation]}`);
    },
  };
}

export async function skipCommit(git: Git): Promise<Plan> {
  const operation = await current(git);
  if (operation === 'merge') { throw new Refused("A merge has no commits to skip. Continue or abort it."); }
  const before = await snapshot(git), commit = await stoppedAt(git, operation);
  const writes = async (): Promise<Write[]> => [...await treeWrites(git, 'HEAD'), ...await toCome(git, operation)];
  await overwrites(git, await writes(), true);
  return {
    confirm: {
      question: `Skip this commit and carry on with the ${names[operation]}?`,
      detail: `${commit ? `${commit}\n\n` : ''}The commit's changes are left out, along with any conflict fixes you have made for it.${atStake(before.status)}`,
      keep: "Don't Skip", go: 'Skip Commit',
    },
    run: async () => {
      await unchanged(git, before);
      await overwrites(git, await writes(), true);
      return attempt(git, [operation, '--skip'], { message: `The commit was skipped and the ${names[operation]} is finished.` }, `The ${names[operation]}`);
    },
  };
}

export async function abortOperation(git: Git): Promise<Plan> {
  const operation = await current(git);
  const before = await snapshot(git), commit = await stoppedAt(git, operation);
  const writes = async (): Promise<Write[]> => {
    const [orig, otherOrig, sequence] = await readState(git, ['rebase-merge/orig-head', 'rebase-apply/orig-head', 'sequencer/head']);
    return treeWrites(git, operation === 'rebase' ? orig || otherOrig || 'HEAD' : operation === 'merge' ? 'HEAD' : sequence || 'HEAD');
  };
  await overwrites(git, await writes());
  const what = operation === 'merge' ? 'Merging' : 'Stopped at';
  return {
    confirm: {
      question: `Abort the ${names[operation]}?`,
      detail: `${commit ? `${what}: ${commit}\n\n` : ''}Everything goes back to how it was before the ${names[operation]} started. Any conflict fixes you have made are lost.${atStake(before.status)}`,
      keep: 'Keep Going', go: `Abort ${names[operation][0].toUpperCase()}${names[operation].slice(1)}`,
    },
    run: async () => {
      if (await readOperation(git) !== operation) { throw new Refused(`The ${names[operation]} is no longer in progress.`); }
      await unchanged(git, before);
      await overwrites(git, await writes());
      await git.change([...NO_RECURSE, operation, '--abort']);
      return { message: `The ${names[operation]} was aborted. Everything is as it was before it.` };
    },
  };
}
