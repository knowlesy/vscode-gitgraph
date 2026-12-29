// What every action has in common: check first, say what will happen, then do it.

import { short } from '../git/names';
import { Git, GitError } from '../git/run';
import { Operation, readOperation, readStatus, Status } from '../git/status';
import { inline, plural } from '../text';

/** The action wasn't started. The message says why, and what to do about it. With a `detail`, such as a list, it is shown as a dialog. */
export class Refused extends Error {
  constructor(message: string, readonly detail?: string) { super(message); }
}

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

/** Guards against anything that happened while a question was on screen. */
export async function unchanged(git: Git, before: { head?: string; branch?: string }): Promise<void> {
  const now = await readStatus(git);
  if (now.head !== before.head || now.branch !== before.branch) {
    throw new Refused('The repository changed while you were deciding, so nothing was done. Try again.');
  }
}

/** Runs a command that can stop halfway because of a conflict, and explains it if it does. */
export async function attempt(git: Git, args: string[], done: Done, what: string): Promise<Done> {
  try {
    await git.change(args);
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

export async function continueOperation(git: Git): Promise<Plan> {
  const operation = await current(git);
  const conflicts = (await readStatus(git)).files.filter(f => f.conflict).map(f => f.path);
  if (conflicts.length) { throw new Refused(`Fix these files and stage them first: ${inline(conflicts)}`); }
  return { run: () => attempt(git, [operation, '--continue'], { message: `The ${names[operation]} is finished.` }, `The ${names[operation]}`) };
}

export async function skipCommit(git: Git): Promise<Plan> {
  const operation = await current(git);
  if (operation === 'merge') { throw new Refused("A merge has no commits to skip. Continue or abort it."); }
  return {
    confirm: {
      question: `Skip this commit and carry on with the ${names[operation]}?`,
      detail: "The commit's changes are left out, along with any conflict fixes you have made for it.",
      keep: "Don't Skip", go: 'Skip Commit',
    },
    run: () => attempt(git, [operation, '--skip'], { message: `The commit was skipped and the ${names[operation]} is finished.` }, `The ${names[operation]}`),
  };
}

export async function abortOperation(git: Git): Promise<Plan> {
  const operation = await current(git);
  return {
    confirm: {
      question: `Abort the ${names[operation]}?`,
      detail: `Everything goes back to how it was before the ${names[operation]} started. Any conflict fixes you have made are lost.`,
      keep: 'Keep Going', go: `Abort ${names[operation][0].toUpperCase()}${names[operation].slice(1)}`,
    },
    run: async () => {
      if (await readOperation(git) !== operation) { throw new Refused(`The ${names[operation]} is no longer in progress.`); }
      await git.change([operation, '--abort']);
      return { message: `The ${names[operation]} was aborted. Everything is as it was before it.` };
    },
  };
}
