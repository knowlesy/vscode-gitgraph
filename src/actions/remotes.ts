// Actions that talk to a remote.

import { short } from '../git/names';
import { readRefs, readRemotes, Refs, splitRemote } from '../git/refs';
import { Git, GitError } from '../git/run';
import { readStatus } from '../git/status';
import { listed, plural } from '../text';
import { mergeMessage } from './branches';
import { joinWrites, overwrites, treeWrites } from './safety';
import { attempt, commitLines, Done, hashOf, isAncestor, Plan, ready, readyAndClean, Refused, word } from './plan';

interface Options { signal?: AbortSignal }

/** Never rewritten or deleted from here, whatever the remote says its default is. */
const ALWAYS_DEFAULT = ['main', 'master'];

/** Whether a remote's branch is its default. Undefined when the clone doesn't record it. */
export function isDefaultBranch(refs: Refs, remote: string, branch: string): boolean | undefined {
  if (ALWAYS_DEFAULT.includes(branch)) { return true; }
  const known = refs.defaults.get(remote);
  return known === undefined ? undefined : known === branch;
}

async function refuseDefault(git: Git, remote: string, branch: string, purpose: string): Promise<void> {
  const answer = isDefaultBranch(await readRefs(git), remote, branch);
  if (answer) { throw new Refused(`${branch} is the default branch of ${remote}, so it can't be ${purpose} from here.`); }
  if (answer === undefined) {
    throw new Refused(`This clone doesn't record which branch of ${remote} is the default, so ${branch} can't safely be ${purpose}. Run "git remote set-head ${word(remote)} --auto" in a terminal, then try again.`);
  }
}

export async function fetchAll(git: Git, prune: boolean, { signal }: Options = {}): Promise<Plan> {
  const remotes = await readRemotes(git);
  if (!remotes.length) { throw new Refused('This repository has no remotes to fetch from.'); }
  return {
    run: async () => {
      await git.change(['fetch', '--all', ...(prune ? ['--prune'] : [])], { signal });
      return { message: `Fetched ${remotes.length === 1 ? remotes[0] : plural(remotes.length, 'remote')}.` };
    },
  };
}

/** The branch a local branch follows, split into its remote and name. */
export async function upstreamOf(git: Git, branch: string): Promise<{ remote: string; branch: string; name: string } | undefined> {
  const name = (await readRefs(git)).list.find(ref => ref.kind === 'branch' && ref.name === branch)?.upstream;
  const parts = name === undefined ? undefined : splitRemote(name, await readRemotes(git));
  return parts && name ? { ...parts, name } : undefined;
}

export interface Pulled extends Done {
  /** Both sides have new commits, so the user has to choose how to join them. */
  diverged?: { ahead: number; behind: number; upstream: string };
}

/** Fetches, then moves the branch forward if that is all it takes. */
export async function pull(git: Git, { signal }: Options = {}): Promise<Plan<Pulled>> {
  const { branch } = await ready(git);
  if (!branch) { throw new Refused('Check out a branch first. A commit is checked out, so there is nothing to pull into.'); }
  const upstream = await upstreamOf(git, branch);
  if (!upstream) { throw new Refused(`${branch} doesn't follow a remote branch yet. Push it first.`); }
  return {
    run: async () => {
      await git.change(['fetch', upstream.remote], { signal });
      const { ahead, behind, head } = await readStatus(git);
      if (!behind) { return { message: `${branch} already has everything on ${upstream.name}.` }; }
      if (ahead) { return { message: `${branch} and ${upstream.name} both have new commits.`, diverged: { ahead, behind, upstream: upstream.name } }; }
      await overwrites(git, await treeWrites(git, `refs/remotes/${upstream.name}`));
      await git.change(['merge', '--ff-only', `refs/remotes/${upstream.name}`]);
      return { message: `Pulled ${plural(behind, 'commit')} into ${branch}.`, undo: `git reset --keep ${head}` };
    },
  };
}

const rejected = (error: unknown, branch: string, remote: string): unknown =>
  error instanceof GitError && /\[rejected\]|\[remote rejected\]|stale info|non-fast-forward/.test(error.stderr)
    ? new Refused(/remote rejected/.test(error.stderr)
      ? `${remote} refused ${branch}: ${error.message}`
      : `${remote} has commits on ${branch} that you don't have, so nothing was pushed. Pull first.`)
    : error;

async function otherName(git: Git, branch: string, target: { remote: string; branch: string; name: string }): Promise<Plan['confirm']> {
  const known = await hashOf(git, `refs/remotes/${target.name}`);
  const added = known ? await commitLines(git, `refs/heads/${branch}`, '--not', known) : [];
  const effect = !known ? `${target.branch} isn't known here, so it may be created.`
    : added.length ? `${plural(added.length, 'commit')} will be added to ${target.branch}:\n${listed(added)}` : 'Nothing new would be added.';
  return {
    question: `Push ${branch} to ${target.branch} on ${target.remote}?`,
    detail: `${branch} follows ${target.name}, which has another name. ${effect}`
      + `\n\nTo give it a remote branch of its own instead, run: git push -u ${word(target.remote)} ${word(branch)}`,
    keep: "Don't Push", go: `Push to ${target.branch}`,
  };
}

/** `remote` is only used when the branch doesn't follow a remote branch yet. */
export async function push(git: Git, branch: string, remote?: string, { signal }: Options = {}): Promise<Plan> {
  if (!await hashOf(git, `refs/heads/${branch}`)) { throw new Refused(`There is no branch called ${branch} any more.`); }
  const upstream = await upstreamOf(git, branch), target = upstream ?? (remote ? { remote, branch, name: `${remote}/${branch}` } : undefined);
  if (!target) { throw new Refused('This repository has no remotes to push to.'); }
  // `git checkout -b feature origin/main` makes origin/main the upstream, so a push would go straight to main.
  const confirm = target.branch !== branch ? await otherName(git, branch, target) : undefined;
  /** What the question was about: both ends, and where the push goes. */
  const asked = async (): Promise<string> => JSON.stringify([await hashOf(git, `refs/heads/${branch}`), await hashOf(git, `refs/remotes/${target.name}`), (await upstreamOf(git, branch))?.name]);
  const before = confirm && await asked();
  return {
    confirm,
    run: async () => {
      if (before && await asked() !== before) { throw new Refused(`${branch} or ${target.name} changed while you were deciding, so nothing was pushed. Try again.`); }
      try {
        await git.change(['push', ...(upstream ? [] : ['--set-upstream']), target.remote, `refs/heads/${branch}:refs/heads/${target.branch}`], { signal });
      } catch (error) { throw rejected(error, target.branch, target.remote); }
      return { message: `Pushed ${branch} to ${target.name}.` };
    },
  };
}

/** Replaces the remote branch, but only if it is still where this clone last saw it. */
export async function forcePush(git: Git, branch: string, { signal }: Options = {}): Promise<Plan> {
  const mine = await hashOf(git, `refs/heads/${branch}`), upstream = await upstreamOf(git, branch);
  if (!mine) { throw new Refused(`There is no branch called ${branch} any more.`); }
  if (!upstream) { throw new Refused(`${branch} doesn't follow a remote branch yet. An ordinary push is enough.`); }
  await refuseDefault(git, upstream.remote, upstream.branch, 'force pushed');
  const theirs = await hashOf(git, `refs/remotes/${upstream.name}`);
  if (!theirs || await isAncestor(git, theirs, mine)) { throw new Refused('Nothing would be replaced, so an ordinary push is enough.'); }
  const lost = await commitLines(git, theirs, '--not', mine);
  return {
    confirm: {
      question: `Replace ${upstream.name} with your ${branch}?`,
      detail: `${plural(lost.length, 'commit')} will be removed from ${upstream.name}:\n${listed(lost)}\n\nAnyone else using that branch is affected. If someone has pushed since you last fetched, nothing is changed.`,
      keep: "Don't Push", go: 'Force Push with Lease',
    },
    run: async () => {
      const ref = `refs/heads/${upstream.branch}`;
      try {
        await git.change(['push', `--force-with-lease=${ref}:${theirs}`, upstream.remote, `${mine}:${ref}`], { signal });
      } catch (error) {
        throw error instanceof GitError && /stale info/.test(error.stderr)
          ? new Refused(`Someone has pushed to ${upstream.name} since you last fetched, so nothing was changed. Fetch and look at what is new.`) : rejected(error, upstream.branch, upstream.remote);
      }
      return { message: `Replaced ${upstream.name} with your ${branch}.`, undo: `git push --force-with-lease=${word(`${upstream.branch}:${mine}`)} ${word(upstream.remote)} ${word(`${theirs}:${ref}`)}` };
    },
  };
}

export async function deleteRemoteBranch(git: Git, name: string, { signal }: Options = {}): Promise<Plan> {
  const parts = splitRemote(name, await readRemotes(git)), hash = await hashOf(git, `refs/remotes/${name}`);
  if (!parts || !hash) { throw new Refused(`${name} no longer exists.`); }
  const { remote, branch } = parts, ref = `refs/heads/${branch}`;
  await refuseDefault(git, remote, branch, 'deleted');
  const onlyThere = (): Promise<string[]> => commitLines(git, hash, '--not', '--branches', '--tags', `--exclude=${name}`, '--remotes');
  const only = await onlyThere();
  return {
    confirm: {
      question: `Delete ${branch} from ${remote}, for everyone?`,
      detail: (only.length ? `${plural(only.length, 'commit')} on it ${only.length === 1 ? 'is' : 'are'} on no other branch or tag here:\n${listed(only)}` : 'All its commits are also on another branch or tag here.')
        + `\n\nIt was last seen at ${short(hash)}. If someone has pushed to it since, it is kept.`,
      keep: 'Keep Branch', go: `Delete from ${remote}`,
    },
    run: async () => {
      if ((await onlyThere()).join() !== only.join()) { throw new Refused(`Other branches or tags changed while you were deciding, so ${name} was kept. Try again.`); }
      try {
        await git.change(['push', `--force-with-lease=${ref}:${hash}`, remote, `:${ref}`], { signal });
      } catch (error) {
        throw error instanceof GitError && /stale info/.test(error.stderr)
          ? new Refused(`Someone has pushed to ${name} since you last fetched, so it was kept. Fetch and look at what is new.`) : error;
      }
      return { message: `Deleted ${branch} from ${remote}.`, undo: `git push ${word(remote)} ${word(`${hash}:${ref}`)}` };
    },
  };
}

export async function pushTag(git: Git, name: string, remote: string, { signal }: Options = {}): Promise<Plan> {
  await git.read(['rev-parse', '--verify', '--quiet', `refs/tags/${name}`]).catch(() => { throw new Refused(`There is no tag called ${name} any more.`); });
  return {
    run: async () => {
      try {
        await git.change(['push', remote, `refs/tags/${name}:refs/tags/${name}`], { signal });
      } catch (error) {
        throw error instanceof GitError && /already exists/.test(error.stderr) ? new Refused(`${remote} already has a different tag called ${name}, so nothing was pushed.`) : error;
      }
      return { message: `Pushed tag ${name} to ${remote}.` };
    },
  };
}

/** Joins a branch with its upstream after a pull found new commits on both sides. */
export async function pullMerge(git: Git, upstream: string): Promise<Plan> {
  const { head, branch } = await readyAndClean(git, 'merge');
  await overwrites(git, await joinWrites(git, head, `refs/remotes/${upstream}`));
  return {
    run: () => attempt(git, ['merge', '--message', mergeMessage(`refs/remotes/${upstream}`, branch), `refs/remotes/${upstream}`],
      { message: `Merged ${upstream} into ${branch}.`, undo: `git reset --keep ${head}` }, `Merging ${upstream} into ${branch}`),
  };
}
