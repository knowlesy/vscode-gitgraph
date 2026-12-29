// Actions on single commits, and on tags.

import { nameProblem, short } from '../git/names';
import { readCommit } from '../git/details';
import { Git } from '../git/run';
import { attempt, hashOf, isAncestor, leaving, Plan, ready, readyAndClean, Refused, word } from './plan';
import { joinWrites, overwrites, snapshot, treeWrites, unchanged } from './safety';

export async function checkoutCommit(git: Git, hash: string): Promise<Plan> {
  const status = await ready(git);
  await overwrites(git, await treeWrites(git, hash));
  const confirm = await leaving(git, status, hash), before = confirm && await snapshot(git);
  return {
    confirm,
    run: async () => {
      if (before) { await unchanged(git, before); }
      await overwrites(git, await treeWrites(git, hash));
      await git.change(['checkout', '--detach', hash, '--']);
      return {
        message: `Checked out ${short(hash)}. You are not on a branch now, so create one before you commit.`,
        undo: status.head && `git checkout ${word(status.branch ?? status.head)}`,
      };
    },
  };
}

/** For a merge, `parent` says which side counts as the starting point, from 1. */
function parentOption(parents: string[], parent: number | undefined): string[] {
  if (parents.length < 2) { return []; }
  if (!parent || parent > parents.length) { throw new Refused('This is a merge, so choose which parent to compare it with.'); }
  return ['--mainline', String(parent)];
}

export async function cherryPick(git: Git, hash: string, parent?: number): Promise<Plan> {
  const status = await readyAndClean(git, 'cherry-pick');
  const { parents, message } = await readCommit(git, hash), title = `${short(hash)} ${message.split('\n')[0]}`;
  if (await isAncestor(git, hash, status.head)) { throw new Refused(`${short(hash)} is already on ${status.branch ?? 'the commit you have checked out'}.`); }
  const option = parentOption(parents, parent);
  await overwrites(git, await joinWrites(git, status.head, hash, parents[(parent ?? 1) - 1]));
  return {
    run: () => attempt(git, ['cherry-pick', ...option, hash],
      { message: `Cherry-picked ${title} onto ${status.branch ?? short(status.head)}.`, undo: `git reset --keep ${status.head}` }, `Cherry-picking ${short(hash)}`),
  };
}

export async function revertCommit(git: Git, hash: string, parent?: number): Promise<Plan> {
  const status = await readyAndClean(git, 'revert');
  const { parents, message } = await readCommit(git, hash), title = `${short(hash)} ${message.split('\n')[0]}`;
  if (!await isAncestor(git, hash, status.head)) { throw new Refused(`${short(hash)} isn't on ${status.branch ?? 'the commit you have checked out'}, so there is nothing to revert.`); }
  const option = parentOption(parents, parent), undone = parents[(parent ?? 1) - 1];
  if (undone) { await overwrites(git, await joinWrites(git, status.head, undone, hash)); }
  return {
    run: () => attempt(git, ['revert', '--no-edit', ...option, hash],
      { message: `Added a commit that undoes ${title}.`, undo: `git reset --keep ${status.head}` }, `Reverting ${short(hash)}`),
  };
}

const tagRef = (name: string): string => `refs/tags/${name}`;

export async function addTag(git: Git, name: string, hash: string, message: string): Promise<Plan> {
  const problem = nameProblem(name);
  if (problem) { throw new Refused(problem); }
  if ((await git.read(['rev-parse', '--verify', '--quiet', tagRef(name)], { allow: [1] })).trim()) { throw new Refused(`There is already a tag called ${name}.`); }
  return {
    run: async () => {
      await git.change(message ? ['tag', '--annotate', `--message=${message}`, name, hash] : ['-c', 'tag.gpgSign=false', 'tag', name, hash]);
      return { message: `Added tag ${name} at ${short(hash)}. It is only on this computer until you push it.`, undo: `git tag -d ${word(name)}` };
    },
  };
}

export async function deleteTag(git: Git, name: string): Promise<Plan> {
  const object = (await git.read(['rev-parse', '--verify', '--quiet', tagRef(name)], { allow: [1] })).trim();
  if (!object) { throw new Refused(`There is no tag called ${name} any more.`); }
  const hash = await hashOf(git, tagRef(name));
  return {
    confirm: {
      question: `Delete the tag ${name}?`,
      detail: `It points to ${short(hash ?? object)}. The commit itself stays, and a copy of the tag on a remote stays there.`,
      keep: 'Keep Tag', go: 'Delete Tag',
    },
    run: async () => {
      await git.change(['update-ref', '-d', tagRef(name), object]);
      return { message: `Deleted tag ${name}.`, undo: `git update-ref ${word(tagRef(name))} ${object}` };
    },
  };
}
