// Actions on local branches.

import { nameProblem, short } from '../git/names';
import { readRemotes, splitRemote } from '../git/refs';
import { Git } from '../git/run';
import { listed, plural } from '../text';
import { attempt, commitLines, count, hashOf, isAncestor, keptSubmodules, leaving, noIntentToAdd, Plan, ready, readyAndClean, Refused, resettable, submoduleNote, word } from './plan';
import { saveChanges } from './changes';
import { joinWrites, NO_RECURSE, overwrites, rangeWrites, snapshot, treeWrites, unchanged, Write } from './safety';

export type ResetMode = 'soft' | 'mixed' | 'hard';

const local = (name: string): string => `refs/heads/${name}`;

async function mustBeFree(git: Git, name: string): Promise<void> {
  const problem = nameProblem(name);
  if (problem) { throw new Refused(problem); }
  if (await hashOf(git, local(name))) { throw new Refused(`There is already a branch called ${name}.`); }
}

async function mustExist(git: Git, name: string): Promise<string> {
  if (name.startsWith('-')) { throw new Refused(`${name} could be read as an option, so it can't be used from here.`); }
  const hash = await hashOf(git, local(name));
  if (!hash) { throw new Refused(`There is no branch called ${name} any more.`); }
  return hash;
}

/** `branch` is undefined when a commit is checked out. */
const where = (status: { branch?: string; head?: string }): string => status.branch ?? short(status.head ?? '');

export async function createBranch(git: Git, name: string, hash: string, checkout: boolean): Promise<Plan> {
  await mustBeFree(git, name);
  const status = checkout ? await ready(git) : undefined;
  if (status) { await overwrites(git, await treeWrites(git, hash)); }
  const confirm = status && await leaving(git, status, hash), before = confirm && await snapshot(git);
  return {
    confirm,
    run: async () => {
      if (before) { await unchanged(git, before); }
      if (status) { await overwrites(git, await treeWrites(git, hash)); }
      await git.change(checkout ? ['checkout', '--no-track', '-b', name, hash] : ['branch', '--no-track', name, hash]);
      return {
        message: `Created branch ${name} at ${short(hash)}${checkout ? ' and checked it out' : ''}.`,
        undo: `${status ? `git checkout ${word(where(status))} && ` : ''}git branch -D ${word(name)}`,
      };
    },
  };
}

export async function checkoutBranch(git: Git, name: string): Promise<Plan> {
  const status = await ready(git);
  if (status.branch === name) { throw new Refused(`${name} is already checked out.`); }
  const hash = await mustExist(git, name);
  await overwrites(git, await treeWrites(git, hash));
  const confirm = await leaving(git, status, hash), before = confirm && await snapshot(git);
  return {
    confirm,
    run: async () => {
      if (before) { await unchanged(git, before); }
      await overwrites(git, await treeWrites(git, hash));
      await git.change(['checkout', name, '--']);
      return { message: `Checked out ${name}.`, undo: status.head && `git checkout ${word(where(status))}` };
    },
  };
}

/** Checks out a remote branch through a local one of the same name, which is made if needed. */
export async function checkoutRemoteBranch(git: Git, name: string): Promise<Plan> {
  const branch = splitRemote(name, await readRemotes(git))?.branch;
  if (!branch) { throw new Refused(`${name} belongs to a remote that no longer exists.`); }
  if (await hashOf(git, local(branch))) {
    const plan = await checkoutBranch(git, branch);
    return { confirm: plan.confirm, run: async () => ({ ...await plan.run(), message: `Checked out your existing local branch ${branch}. Pull to get what is on ${name}.` }) };
  }
  const status = await ready(git), ref = `refs/remotes/${name}`;
  await overwrites(git, await treeWrites(git, ref));
  const confirm = await leaving(git, status, ref), before = confirm && await snapshot(git);
  return {
    confirm,
    run: async () => {
      if (before) { await unchanged(git, before); }
      await overwrites(git, await treeWrites(git, ref));
      await git.change(['checkout', '-b', branch, '--track', ref]);
      return { message: `Created ${branch} from ${name} and checked it out.`, undo: `git checkout ${word(where(status))} && git branch -D ${word(branch)}` };
    },
  };
}

export async function renameBranch(git: Git, from: string, to: string): Promise<Plan> {
  await mustExist(git, from);
  await mustBeFree(git, to);
  return {
    run: async () => {
      await git.change(['branch', '-m', from, to]);
      return { message: `Renamed ${from} to ${to}. A copy on a remote keeps its old name.`, undo: `git branch -m ${word(to)} ${word(from)}` };
    },
  };
}

export async function deleteBranch(git: Git, name: string): Promise<Plan> {
  const hash = await mustExist(git, name);
  const status = await ready(git);
  if (status.branch === name) { throw new Refused(`${name} is checked out. Check out another branch before you delete it.`); }
  // A checked-out commit isn't a branch or tag, so what only it holds still counts.
  const onlyHere = (): Promise<string[]> => commitLines(git, local(name), '--not', `--exclude=${name}`, '--branches', '--remotes', '--tags');
  const only = await onlyHere(), held = only.length && !status.branch && status.head && await isAncestor(git, hash, status.head);
  const undo = `git branch ${word(name)} ${hash}`;
  return {
    confirm: {
      question: `Delete the local branch ${name}?`,
      detail: (only.length
        ? `${plural(only.length, 'commit')} on it ${only.length === 1 ? 'is' : 'are'} on no other branch or tag, and would be hard to find again:\n${listed(only)}${held ? `\n\nThe commit you have checked out still holds ${only.length === 1 ? 'it' : 'them'}, but it isn't a branch: once you move away, nothing does.` : ''}`
        : 'All its commits are also on another branch or tag, so none are lost.')
        + `\n\nIt points to ${short(hash)}. A copy on a remote stays there.`,
      keep: 'Keep Branch', go: 'Delete Branch',
    },
    run: async () => {
      if (await mustExist(git, name) !== hash) { throw new Refused(`${name} moved while you were deciding, so it was kept.`); }
      if ((await onlyHere()).join() !== only.join()) { throw new Refused(`Other branches or tags changed while you were deciding, so ${name} was kept. Try again.`); }
      await git.change(['branch', '-D', name]);
      return { message: `Deleted branch ${name}, which was at ${short(hash)}.`, undo };
    },
  };
}

/** The message Git itself would write. A full ref name is unambiguous, but would otherwise end up in the message. */
export function mergeMessage(ref: string, into: string | undefined): string {
  const [kind, name] = ref.startsWith('refs/heads/') ? ['branch', ref.slice(11)] : ref.startsWith('refs/remotes/') ? ['remote-tracking branch', ref.slice(13)]
    : ref.startsWith('refs/tags/') ? ['tag', ref.slice(10)] : ['commit', ref];
  return `Merge ${kind} '${name}'${!into || into === 'main' || into === 'master' ? '' : ` into ${into}`}`;
}

/** Merges a branch, tag or commit. `ref` is a full ref name or a hash, and `label` is what people call it. */
export async function merge(git: Git, ref: string, label: string, alwaysCommit: boolean): Promise<Plan> {
  const status = await readyAndClean(git, 'merge');
  const hash = await hashOf(git, ref);
  if (!hash) { throw new Refused(`${label} no longer exists.`); }
  if (await isAncestor(git, hash, status.head)) { throw new Refused(`${where(status)} already has everything in ${label}.`); }
  await overwrites(git, await joinWrites(git, status.head, hash));
  return {
    run: () => attempt(git, ['merge', '--message', mergeMessage(ref, status.branch), alwaysCommit ? '--no-ff' : '--ff', ref],
      { message: `Merged ${label} into ${where(status)}.`, undo: `git reset --keep ${status.head}` }, `Merging ${label} into ${where(status)}`),
  };
}

/** Says how many commits in a range are already on the branch's upstream. */
async function published(git: Git, status: { upstream?: string }, base: string): Promise<string> {
  if (!status.upstream || !await hashOf(git, `refs/remotes/${status.upstream}`)) { return ''; }
  const shared = await count(git, `${base}..HEAD`) - await count(git, 'HEAD', '--not', base, `refs/remotes/${status.upstream}`);
  return shared > 0 ? `\n\n${plural(shared, 'commit')} ${shared === 1 ? 'is' : 'are'} already on ${status.upstream}. Your branch will no longer match it, and an ordinary push will be refused.` : '';
}

/** A rebase would flatten merges, which is rarely what anyone wants. */
async function noMerges(git: Git, base: string, purpose: string): Promise<void> {
  const merges = await count(git, '--merges', `${base}..HEAD`);
  if (merges) { throw new Refused(`${plural(merges, 'merge commit')} would be flattened, so this can't ${purpose}. Use Git in a terminal if you want that.`); }
}

const REBASE = ['-c', 'rebase.autoStash=false', '-c', 'rebase.updateRefs=false', '-c', 'rebase.autoSquash=false', 'rebase'];

export async function rebase(git: Git, ref: string, label: string): Promise<Plan> {
  const status = await readyAndClean(git, 'rebase');
  const { branch, head } = status;
  if (!branch) { throw new Refused('Check out a branch first. A commit is checked out, so there is no branch to rebase.'); }
  const onto = await hashOf(git, ref);
  if (!onto) { throw new Refused(`${label} no longer exists.`); }
  if (await isAncestor(git, onto, head)) { throw new Refused(`${branch} is already on top of ${label}.`); }
  await noMerges(git, onto, 'be rebased');
  const moving = await commitLines(git, `${onto}..HEAD`);
  const writes = async (): Promise<Write[]> => [...await treeWrites(git, onto), ...await rangeWrites(git, `${onto}..${head}`)];
  await overwrites(git, await writes());
  const before = await snapshot(git);
  return {
    confirm: {
      question: `Rebase ${branch} onto ${label}?`,
      detail: (moving.length ? `${plural(moving.length, 'commit')} on ${branch} will be replaced by new ones on top of ${label}:\n${listed(moving)}` : `${branch} has no commits of its own, so it moves forward to ${label}.`)
        + await published(git, status, onto) + `\n\nTo go back afterwards: git reset --keep ${short(head)}`,
      keep: "Don't Rebase", go: `Rebase ${branch}`,
    },
    run: async () => {
      await unchanged(git, before);
      await overwrites(git, await writes());
      return attempt(git, [...REBASE, onto], { message: `Rebased ${branch} onto ${label}.`, undo: `git reset --keep ${head}` }, `Rebasing ${branch} onto ${label}`);
    },
  };
}

/** Takes one commit out of the checked-out branch. */
export async function dropCommit(git: Git, hash: string): Promise<Plan> {
  const status = await readyAndClean(git, 'drop a commit');
  const { branch, head } = status;
  if (!branch) { throw new Refused('Check out a branch first. A commit is checked out, so there is no branch to change.'); }
  if (!await isAncestor(git, hash, head)) { throw new Refused(`${short(hash)} isn't on ${branch}, so it can't be dropped from it.`); }
  const parent = await hashOf(git, `${hash}^`);
  if (!parent) { throw new Refused('The first commit of a repository can\'t be dropped.'); }
  await noMerges(git, parent, 'drop the commit');
  const [dropped] = await commitLines(git, '-1', hash);
  const later = await count(git, `${hash}..HEAD`);
  const writes = async (): Promise<Write[]> => [...await treeWrites(git, parent), ...await rangeWrites(git, `${hash}..${head}`)];
  await overwrites(git, await writes());
  const before = await snapshot(git);
  return {
    confirm: {
      question: `Drop this commit from ${branch}?`,
      detail: `${dropped}\n\nIts changes are removed from ${branch}.${later ? ` The ${plural(later, 'commit')} after it will be replaced by new ones.` : ''}`
        + await published(git, status, parent) + `\n\nTo go back afterwards: git reset --keep ${short(head)}`,
      keep: 'Keep Commit', go: 'Drop Commit',
    },
    run: async () => {
      await unchanged(git, before);
      await overwrites(git, await writes());
      return attempt(git, [...REBASE, '--onto', parent, hash], { message: `Dropped ${dropped} from ${branch}.`, undo: `git reset --keep ${head}` }, `Dropping ${short(hash)}`);
    },
  };
}

/** Moves the checked-out branch to a commit. */
export async function resetBranch(git: Git, hash: string, mode: ResetMode): Promise<Plan> {
  await ready(git);
  const before = await snapshot(git), { status } = before, { head } = status, name = where(status);
  if (!head) { throw new Refused('There are no commits yet.'); }
  const left = await leaving(git, status, hash);
  if (mode !== 'hard') {
    return {
      confirm: left,
      run: async () => {
        await unchanged(git, before);
        // A mixed reset forgets what was staged, so a copy of that is kept.
        const staged = mode === 'mixed' && status.files.some(f => f.staged) ? (await git.change(['write-tree'])).trim() : '';
        await git.change(['reset', `--${mode}`, hash, '--']);
        return { message: `Moved ${name} to ${short(hash)}. The changes are still in your files${mode === 'soft' ? ', and staged' : ''}.`, undo: staged ? `git reset --soft ${head} && git read-tree ${staged}` : `git reset --${mode} ${head}` };
      },
    };
  }
  const leaves = await commitLines(git, `${hash}..HEAD`), files = resettable(status), kept = keptSubmodules(status);
  noIntentToAdd(status);
  await overwrites(git, await treeWrites(git, hash), true);
  return {
    confirm: {
      question: `Move ${name} to ${short(hash)} and discard everything after it?`,
      detail: [
        left ? `${left.question.replace('?', '.')}\n${left.detail}` : leaves.length ? `${plural(leaves.length, 'commit')} will leave ${name}:\n${listed(leaves)}` : `No commits leave ${name}.`,
        files.length ? `Uncommitted changes in ${plural(files.length, 'file')} will be discarded:\n${listed(files)}` : 'There are no uncommitted changes to lose.',
        ...(kept.length ? [submoduleNote(kept)] : []),
        "Files Git doesn't track stay as they are.",
      ].join('\n\n'),
      keep: 'Keep Everything', go: 'Discard and Move',
    },
    run: async () => {
      await unchanged(git, before);
      await overwrites(git, await treeWrites(git, hash), true);
      const saved = await saveChanges(git);
      await git.change([...NO_RECURSE, 'reset', '--hard', hash, '--']);
      return { message: `Moved ${name} to ${short(hash)}.`, undo: `git reset --keep ${head}${saved ? ` && git stash apply --index ${saved}` : ''}` };
    },
  };
}
