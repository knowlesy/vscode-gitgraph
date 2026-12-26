// Prompts for what an action needs when it wasn't started from something in the graph.

import * as vscode from 'vscode';
import { readCommit } from '../git/details';
import { Commit, readLog } from '../git/log';
import { isHash, isName, nameProblem, short } from '../git/names';
import { readRefs, readRemotes, readStashes, Ref } from '../git/refs';
import { Git } from '../git/run';
import { settings } from './settings';

const RECENT = 500;
const PREFIX = { branch: 'refs/heads/', remote: 'refs/remotes/', tag: 'refs/tags/' };

/** What a menu in the graph passes to a command. Checked, because any extension can run a command. */
export interface Target { root?: string; hash?: string; name?: string; kind?: Ref['kind']; /** A name was given, but it can't be used. */ badName?: boolean }

export function targetOf(value: unknown): Target {
  const v = (typeof value === 'object' && value !== null ? value : {}) as Record<string, unknown>;
  return {
    root: typeof v.root === 'string' ? v.root : undefined,
    hash: isHash(v.hash) ? v.hash : undefined,
    name: isName(v.name) ? v.name : undefined,
    badName: v.name !== undefined && !isName(v.name),
    kind: v.kind === 'branch' || v.kind === 'remote' || v.kind === 'tag' ? v.kind : undefined,
  };
}

/** Something to merge or rebase onto: a full ref name or hash, and what to call it. */
export interface Point { ref: string; label: string }

const none = (what: string): undefined => { void vscode.window.showInformationMessage(`There ${what}.`); return undefined; };

export async function pickRef(git: Git, title: string, kinds: Ref['kind'][], keep: (ref: Ref) => boolean = () => true): Promise<Ref | undefined> {
  const refs = (await readRefs(git)).list.filter(ref => kinds.includes(ref.kind) && keep(ref));
  if (!refs.length) { return none('is nothing to choose from here'); }
  const items = refs.map(ref => ({ label: ref.name, description: `${ref.kind === 'remote' ? 'remote · ' : ref.kind === 'tag' ? 'tag · ' : ''}${short(ref.hash)}`, ref }));
  return (await vscode.window.showQuickPick(items, { title, placeHolder: 'Type to search', matchOnDescription: true }))?.ref;
}

export async function pickPoint(git: Git, title: string, { hash, name, kind }: Target): Promise<Point | undefined> {
  if (name && kind) { return { ref: PREFIX[kind] + name, label: name }; }
  if (hash) { return { ref: hash, label: short(hash) }; }
  const ref = await pickRef(git, title, ['branch', 'remote', 'tag']);
  return ref && { ref: PREFIX[ref.kind] + ref.name, label: ref.name };
}

/** `from` lists where to start looking. HEAD means the checked-out branch only. */
export async function pickCommit(git: Git, title: string, from: 'HEAD' | 'everywhere'): Promise<string | undefined> {
  const commits: Commit[] = [];
  const head = (await git.read(['rev-parse', '--verify', '--quiet', 'HEAD'], { allow: [1] })).trim();
  const tips = from === 'HEAD' ? [head] : [head, ...(await readRefs(git)).list.map(ref => ref.hash)];
  await readLog(git, tips.filter(Boolean), { order: 'date', limit: RECENT }, commit => commits.push(commit));
  if (!commits.length) { return none('are no commits yet'); }
  const items = commits.map(c => ({ label: c.subject || '(no message)', description: `${short(c.hash)} · ${c.author}, ${settings.date(c.date)}`, hash: c.hash }));
  return (await vscode.window.showQuickPick(items, { title, placeHolder: `The ${RECENT} newest commits. Type a message, author or hash`, matchOnDescription: true }))?.hash;
}

export async function pickRemote(git: Git, title: string): Promise<string | undefined> {
  const remotes = await readRemotes(git);
  return remotes.length < 2 ? remotes[0] : vscode.window.showQuickPick(remotes, { title });
}

export async function pickStash(git: Git, title: string): Promise<string | undefined> {
  const stashes = await readStashes(git);
  if (!stashes.length) { return none('are no stashes'); }
  return (await vscode.window.showQuickPick(stashes.map(s => ({ label: s.message, description: settings.date(s.date), hash: s.hash })), { title }))?.hash;
}

/** For a merge commit, asks which parent it should be compared with. `cancelled` tells that apart from not being a merge. */
export async function pickParent(git: Git, hash: string, title: string): Promise<{ parent?: number; cancelled?: boolean }> {
  const { parents } = await readCommit(git, hash);
  if (parents.length < 2) { return {}; }
  const items = await Promise.all(parents.map(async (parent, i) => ({
    label: `Parent ${i + 1}`, description: `${short(parent)} ${(await readCommit(git, parent)).message.split('\n')[0]}`,
    detail: i ? 'A branch that was merged in' : 'The branch it was merged into. This is usually the one you want', parent: i + 1,
  })));
  const chosen = await vscode.window.showQuickPick(items, { title, placeHolder: 'This is a merge. Which side should its changes be measured from?' });
  return chosen ? { parent: chosen.parent } : { cancelled: true };
}

export const typeName = (title: string, value = ''): Thenable<string | undefined> =>
  vscode.window.showInputBox({ title, value, prompt: 'Name', validateInput: nameProblem });
