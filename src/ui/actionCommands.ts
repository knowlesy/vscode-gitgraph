// Every action, from a menu in the graph or from the Command Palette.

import * as vscode from 'vscode';
import * as branches from '../actions/branches';
import * as changes from '../actions/changes';
import * as commits from '../actions/commits';
import { abortOperation, continueOperation, Done, Plan, skipCommit } from '../actions/plan';
import * as remotes from '../actions/remotes';
import { short } from '../git/names';
import { readRefs, readRemotes, splitRemote } from '../git/refs';
import { Git } from '../git/run';
import { readStatus } from '../git/status';
import { plural } from '../text';
import { perform } from './perform';
import { pickCommit, pickParent, pickPoint, pickRef, pickRemote, pickStash, Target, targetOf, typeName } from './pick';
import { Repositories } from './repositories';
import { settings } from './settings';

type Action = (git: Git, target: Target) => Promise<unknown>;

export function registerActions(repositories: Repositories, current: () => Git | undefined): vscode.Disposable[] {
  const act = async <D extends Done>(git: Git, prepare: (signal: AbortSignal) => Promise<Plan<D>>, remote?: string): Promise<D | undefined> => {
    try { return await perform(git, prepare, remote); } finally { repositories.touch(git); }
  };
  const checkedOut = async (git: Git): Promise<string | undefined> => {
    const { branch } = await readStatus(git);
    if (!branch) { void vscode.window.showWarningMessage('Check out a branch first. A commit is checked out now.'); }
    return branch;
  };
  const localBranch = async (git: Git, title: string, { name }: Target, keep?: (name: string) => boolean): Promise<string | undefined> =>
    name ?? (await pickRef(git, title, ['branch'], ref => keep?.(ref.name) ?? true))?.name;

  const actions: Record<string, Action> = {
    createBranch: async (git, { hash }) => {
      const at = hash ?? await pickCommit(git, 'Create Branch: Starting Point', 'everywhere');
      const name = at && await typeName(`Create Branch at ${short(at)}`);
      const how = name && await vscode.window.showQuickPick([{ label: 'Create and check out', checkout: true }, { label: 'Create only', checkout: false }], { title: `Create ${name}` });
      if (at && name && how) { await act(git, () => branches.createBranch(git, name, at, how.checkout)); }
    },
    checkoutBranch: async (git, { name, kind }) => {
      const ref = name ? { name, kind } : await pickRef(git, 'Check Out Branch', ['branch', 'remote']);
      if (ref) { await act(git, () => (ref.kind === 'remote' ? branches.checkoutRemoteBranch(git, ref.name) : branches.checkoutBranch(git, ref.name))); }
    },
    renameBranch: async (git, target) => {
      const from = await localBranch(git, 'Rename Branch', target), to = from && await typeName(`Rename ${from}`, from);
      if (from && to && to !== from) { await act(git, () => branches.renameBranch(git, from, to)); }
    },
    deleteBranch: async (git, target) => {
      const { branch } = await readStatus(git), name = await localBranch(git, 'Delete Branch', target, n => n !== branch);
      if (name) { await act(git, () => branches.deleteBranch(git, name)); }
    },
    deleteRemoteBranch: async (git, target) => {
      const [refs, list] = await Promise.all([readRefs(git), readRemotes(git)]);
      const allowed = (name: string): boolean => { const parts = splitRemote(name, list); return !!parts && remotes.isDefaultBranch(refs, parts.remote, parts.branch) === false; };
      const name = target.name ?? (await pickRef(git, 'Delete Remote Branch', ['remote'], ref => allowed(ref.name)))?.name;
      if (name) { await act(git, signal => remotes.deleteRemoteBranch(git, name, { signal }), `Deleting ${name}`); }
    },
    merge: async (git, target) => {
      const point = await pickPoint(git, 'Merge into Current Branch', target);
      const how = point && await vscode.window.showQuickPick([
        { label: 'Merge', description: 'Moves the branch forward if no merge commit is needed', always: false },
        { label: 'Merge with a merge commit', description: 'Always records that a merge happened', always: true },
      ], { title: `Merge ${point.label}` });
      if (point && how) { await act(git, () => branches.merge(git, point.ref, point.label, how.always)); }
    },
    rebase: async (git, target) => {
      const point = await pickPoint(git, 'Rebase Current Branch onto', target);
      if (point) { await act(git, () => branches.rebase(git, point.ref, point.label)); }
    },
    reset: async (git, target) => {
      const hash = target.hash ?? await pickCommit(git, 'Move Current Branch to', 'everywhere');
      const how = hash && await vscode.window.showQuickPick([
        { label: 'Keep changes', description: 'mixed: the changes stay in your files', mode: 'mixed' as const },
        { label: 'Keep changes, staged', description: 'soft: the changes stay, ready to commit', mode: 'soft' as const },
        { label: 'Discard changes', description: 'hard: asks first', mode: 'hard' as const },
      ], { title: `Move Current Branch to ${short(hash)}` });
      if (hash && how) { await act(git, () => branches.resetBranch(git, hash, how.mode)); }
    },
    fetch: git => act(git, signal => remotes.fetchAll(git, settings.prune(), { signal }), 'Fetching'),
    pull: async git => {
      const done = await act(git, signal => remotes.pull(git, { signal }), 'Pulling');
      if (!done?.diverged) { return; }
      const { ahead, behind, upstream } = done.diverged;
      const how = await vscode.window.showQuickPick([
        { label: `Merge ${upstream}`, description: 'Joins both with a merge commit', merge: true },
        { label: `Rebase onto ${upstream}`, description: `Puts your ${plural(ahead, 'commit')} on top. Asks first`, merge: false },
      ], { title: `You have ${plural(ahead, 'new commit')} and ${upstream} has ${behind.toLocaleString('en')}. How should they be joined?` });
      if (how) { await act(git, () => (how.merge ? remotes.pullMerge(git, upstream) : branches.rebase(git, `refs/remotes/${upstream}`, upstream))); }
    },
    push: async (git, target) => {
      const name = target.name ?? await checkedOut(git);
      if (!name) { return; }
      const remote = await remotes.upstreamOf(git, name) ? undefined : await pickRemote(git, `Push ${name} to`);
      if (!remote && (await readRemotes(git)).length > 1 && !await remotes.upstreamOf(git, name)) { return; }
      await act(git, signal => remotes.push(git, name, remote, { signal }), `Pushing ${name}`);
    },
    forcePush: async (git, target) => {
      const [refs, list] = await Promise.all([readRefs(git), readRemotes(git)]);
      const allowed = new Set(refs.list.filter(ref => {
        const parts = ref.upstream === undefined ? undefined : splitRemote(ref.upstream, list);
        return ref.kind === 'branch' && parts && remotes.isDefaultBranch(refs, parts.remote, parts.branch) === false;
      }).map(ref => ref.name));
      const name = await localBranch(git, 'Force Push with Lease', target, n => allowed.has(n));
      if (name) { await act(git, signal => remotes.forcePush(git, name, { signal }), `Force pushing ${name}`); }
    },

    addTag: async (git, target) => {
      const hash = target.hash ?? await pickCommit(git, 'Add Tag to', 'everywhere'), name = hash && await typeName(`Add Tag to ${short(hash)}`);
      const message = name && await vscode.window.showInputBox({ title: `Tag ${name}`, prompt: 'Message. Leave it empty for a simple tag' });
      if (hash && name && message !== undefined) { await act(git, () => commits.addTag(git, name, hash, message.trim())); }
    },
    deleteTag: async (git, target) => {
      const name = target.name ?? (await pickRef(git, 'Delete Tag', ['tag']))?.name;
      if (name) { await act(git, () => commits.deleteTag(git, name)); }
    },
    pushTag: async (git, target) => {
      const name = target.name ?? (await pickRef(git, 'Push Tag', ['tag']))?.name;
      if (!name) { return; }
      const remote = await pickRemote(git, `Push ${name} to`);
      if (remote) { await act(git, signal => remotes.pushTag(git, name, remote, { signal }), `Pushing ${name}`); }
      else if (!(await readRemotes(git)).length) { void vscode.window.showWarningMessage('This repository has no remotes to push to.'); }
    },

    checkoutCommit: async (git, target) => {
      const hash = target.hash ?? await pickCommit(git, 'Check Out Commit', 'everywhere');
      if (hash) { await act(git, () => commits.checkoutCommit(git, hash)); }
    },
    cherryPick: async (git, target) => {
      const hash = target.hash ?? await pickCommit(git, 'Cherry-Pick', 'everywhere');
      if (!hash) { return; }
      const { parent, cancelled } = await pickParent(git, hash, 'Cherry-Pick');
      if (!cancelled) { await act(git, () => commits.cherryPick(git, hash, parent)); }
    },
    revert: async (git, target) => {
      const hash = target.hash ?? await pickCommit(git, 'Revert', 'HEAD');
      if (!hash) { return; }
      const { parent, cancelled } = await pickParent(git, hash, 'Revert');
      if (!cancelled) { await act(git, () => commits.revertCommit(git, hash, parent)); }
    },
    dropCommit: async (git, target) => {
      const hash = target.hash ?? await pickCommit(git, 'Drop Commit', 'HEAD');
      if (hash) { await act(git, () => branches.dropCommit(git, hash)); }
    },

    discardChanges: git => act(git, () => changes.discardChanges(git)),
    cleanFiles: async git => {
      const files = await changes.untrackedFiles(git);
      if (!files.length) { void vscode.window.showInformationMessage('There are no untracked files to delete.'); return; }
      const chosen = await vscode.window.showQuickPick(files.map(label => ({ label, picked: true })), {
        canPickMany: true, title: 'Delete Untracked Files', placeHolder: 'Untick the files you want to keep',
      });
      if (chosen?.length) { await act(git, () => changes.clean(git, chosen.map(item => item.label))); }
    },
    stash: async git => {
      const { files } = await readStatus(git), untracked = files.filter(f => f.untracked).length;
      const how = untracked ? await vscode.window.showQuickPick([
        { label: 'Stash everything', description: `Including ${plural(untracked, 'untracked file')}`, all: true },
        { label: 'Stash tracked files only', all: false },
      ], { title: 'Stash Changes' }) : { all: false };
      const message = how && await vscode.window.showInputBox({ title: 'Stash Changes', prompt: 'Message. You can leave it empty' });
      if (how && message !== undefined) { await act(git, () => changes.stash(git, message.trim(), how.all)); }
    },
    applyStash: async (git, target) => {
      const hash = target.hash ?? await pickStash(git, 'Apply Stash');
      if (hash) { await act(git, () => changes.applyStash(git, hash, false)); }
    },
    popStash: async (git, target) => {
      const hash = target.hash ?? await pickStash(git, 'Pop Stash');
      if (hash) { await act(git, () => changes.applyStash(git, hash, true)); }
    },
    dropStash: async (git, target) => {
      const hash = target.hash ?? await pickStash(git, 'Drop Stash');
      if (hash) { await act(git, () => changes.dropStash(git, hash)); }
    },

    continueOperation: git => act(git, () => continueOperation(git)),
    skipCommit: git => act(git, () => skipCommit(git)),
    abortOperation: git => act(git, () => abortOperation(git)),
  };

  return Object.entries(actions).map(([id, run]) => vscode.commands.registerCommand(`simpleGitGraph.${id}`, async (argument?: unknown) => {
    const target = targetOf(argument), named = repositories.byRoot(target.root);
    // Never fall through to another repository when one was named.
    if (target.root !== undefined && !named) { void vscode.window.showWarningMessage('That repository is no longer open, so nothing was done.'); return; }
    if (target.badName) { void vscode.window.showWarningMessage("That name can't be used from here, so nothing was done. Use Git in a terminal."); return; }
    const git = named ?? current() ?? await repositories.choose();
    if (!git) { return; }
    try { await run(git, target); } catch (error) {
      void vscode.window.showErrorMessage(`Git couldn't do that: ${error instanceof Error ? error.message : String(error)}`);
    }
  }));
}
