// Nothing the user could lose goes without being named first. These checks say what is in the way,
// and whether what a question described is still true when it is answered.

import { createHash } from 'node:crypto';
import { Stats } from 'node:fs';
import { lstat, readdir, readFile, readlink } from 'node:fs/promises';
import * as path from 'node:path';
import { Git } from '../git/run';
import { FileState, readStatus, Status } from '../git/status';
import { listed, plural } from '../text';
import { Refused } from './refused';

/** For commands that reset files. With `submodule.recurse` they would also throw away work inside submodules, which nothing keeps a copy of. */
export const NO_RECURSE = ['-c', 'submodule.recurse=false'];

/** A path that Git is about to write, and what it writes there. */
export interface Write { path: string; mode: string; oid: string }

const records = (text: string): string[] => text.split('\0').filter(Boolean);

/** Every file that a commit or tree holds. */
export async function treeWrites(git: Git, tree: string): Promise<Write[]> {
  return records(await git.read(['ls-tree', '-r', '-z', '--full-tree', tree])).map(line => {
    const [facts, file] = [line.slice(0, line.indexOf('\t')), line.slice(line.indexOf('\t') + 1)], [mode, , oid] = facts.split(' ');
    return { path: file, mode, oid };
  });
}

/** Reads `--raw -z` output: what is written, leaving out what is only deleted. */
function rawWrites(text: string): Write[] {
  const fields = text.split('\0'), writes: Write[] = [];
  for (let i = 0; i + 1 < fields.length; i++) {
    const found = /^\s*:\d+ (\d+) [0-9a-f]+ ([0-9a-f]+) ([A-Z])/.exec(fields[i]);
    if (found) { i++; if (found[3] !== 'D') { writes.push({ path: fields[i], mode: found[1], oid: found[2] }); } }
  }
  return writes;
}

/** What each of some commits writes, one after another. `range` is anything `git log` takes. */
export const rangeWrites = async (git: Git, ...range: string[]): Promise<Write[]> =>
  rawWrites(await git.read(['log', '--format=', '--raw', '-z', '--no-renames', '--no-abbrev', ...range, '--']));

export const diffWrites = async (git: Git, from: string, to: string): Promise<Write[]> =>
  rawWrites(await git.read(['diff', '--raw', '-z', '--no-renames', '--no-abbrev', from, to, '--']));

/** What joining `theirs` to `ours` would put in the files, worked out without touching them. `base` is for a cherry-pick or revert. */
export async function joinWrites(git: Git, ours: string, theirs: string, base?: string): Promise<Write[]> {
  let out: string;
  try {
    out = await git.read(['merge-tree', '--write-tree', '--no-messages', '-z', ...(base ? [`--merge-base=${base}`] : []), ours, theirs], { allow: [1] });
  } catch {
    return treeWrites(git, theirs); // An older Git, or two histories that share nothing: everything they have may be written.
  }
  const [tree, ...conflicts] = records(out);
  return [...await treeWrites(git, tree), ...conflicts.map(line => ({ path: line.slice(line.indexOf('\t') + 1), mode: '100644', oid: '' }))];
}

async function readIndex(git: Git): Promise<Map<string, { mode: string; oid: string }>> {
  const index = new Map<string, { mode: string; oid: string }>();
  for (const line of records(await git.read(['ls-files', '-s', '-z']))) {
    const tab = line.indexOf('\t'), [mode, oid] = line.slice(0, tab).split(' ');
    index.set(line.slice(tab + 1), { mode, oid });
  }
  return index;
}

const look = (full: string): Promise<Stats | undefined> => lstat(full).catch((error: NodeJS.ErrnoException) => {
  if (error.code === 'ENOENT' || error.code === 'ENOTDIR') { return undefined; }
  throw new Refused(`Nothing was changed, because a file couldn't be checked: ${error.message}`);
});

/** Files marked with `git update-index --assume-unchanged` or `--skip-worktree` that have been edited all the same. Git doesn't list them. */
export async function flaggedEdits(git: Git, index?: Map<string, { oid: string }>): Promise<string[]> {
  const flagged = records(await git.read(['ls-files', '-v', '-z'])).filter(line => /^[a-zS]/.test(line)).map(line => line.slice(2));
  if (!flagged.length) { return []; }
  const known = index ?? await readIndex(git), edited: string[] = [];
  for (const file of flagged) {
    const found = await look(path.join(git.root, file));
    if (found?.isFile() && (await git.read(['hash-object', '--', file])).trim() !== known.get(file)?.oid) { edited.push(file); }
  }
  return edited;
}

const fold = (file: string): string => file.normalize('NFC').toLowerCase();

/** The path as the disk spells it, which on a Mac or Windows can differ from Git's in letter case. */
async function asOnDisk(root: string, file: string): Promise<string> {
  const parts: string[] = [];
  for (const part of file.split('/')) {
    const names = await readdir(path.join(root, ...parts)).catch(() => [] as string[]);
    parts.push(names.includes(part) ? part : names.find(name => fold(name) === fold(part)) ?? part);
  }
  return parts.join('/');
}

/**
 * Git overwrites whatever is in the way of the files it writes: ignored files, files whose names differ only in letter case
 * on a disk that doesn't tell them apart, and files in another repository inside this one. Nothing can bring those back.
 * So this asks the disk about every path, and refuses if something there isn't a file Git already tracks.
 * `everything` is for a reset, which also needs files marked as unchanged to really be unchanged.
 */
export async function overwrites(git: Git, writes: Write[], everything = false): Promise<void> {
  const [index, status] = await Promise.all([readIndex(git), readStatus(git)]);
  const edited = await flaggedEdits(git, index);
  const marked = edited.filter(file => everything || writes.some(write => write.path === file && write.oid !== index.get(file)?.oid));
  if (marked.length) {
    throw new Refused(`Git has been told to ignore changes to ${plural(marked.length, 'file')} that you have edited, so nothing was changed.`,
      `${listed(marked, 20)}\n\nThis was done with "git update-index --assume-unchanged" or "--skip-worktree". Copy your edits somewhere safe, then run "git update-index --no-assume-unchanged --no-skip-worktree" on each file and try again.`);
  }
  const dirty = new Set(status.files.filter(f => !f.untracked).flatMap(f => [f.path, ...(f.oldPath ? [f.oldPath] : [])]));
  const folded = new Map<string, string[]>();
  for (const file of index.keys()) { const key = fold(file); folded.set(key, [...(folded.get(key) ?? []), file]); }
  const stats = new Map<string, Promise<Stats | undefined>>();
  const stat = (rel: string): Promise<Stats | undefined> => stats.get(rel) ?? stats.set(rel, look(path.join(git.root, rel))).get(rel)!;
  /** Whether what is at a path is a file that Git tracks, perhaps under another spelling. */
  const isTracked = async (rel: string, at: Stats): Promise<boolean> => {
    if (index.has(rel)) { return true; }
    for (const other of folded.get(fold(rel)) ?? []) {
      const found = await stat(other);
      if (found && found.ino === at.ino && found.dev === at.dev) { return true; }
    }
    return false;
  };
  const found = new Set<string>(), repositories = new Set<string>();
  /** A folder where a file must go is removed with all that is in it. */
  const walk = async (folder: string): Promise<void> => {
    const entries = await readdir(path.join(git.root, folder), { withFileTypes: true }).catch((error: Error) => { throw new Refused(`Nothing was changed, because a folder couldn't be checked: ${error.message}`); });
    if (entries.some(entry => fold(entry.name) === '.git')) { repositories.add(`${folder}/`); return; }
    for (const entry of entries) {
      if (found.size >= 1000) { return; }
      const rel = `${folder}/${entry.name}`;
      if (entry.isDirectory()) { await walk(rel); } else if (!await isTracked(rel, (await stat(rel))!)) { found.add(rel); }
    }
  };
  for (const write of writes) {
    if (index.has(write.path) && !dirty.has(write.path)) { continue; }
    const parts = write.path.split('/');
    for (let i = 1; i <= parts.length; i++) {
      const rel = parts.slice(0, i).join('/'), at = await stat(rel);
      if (!at) { break; }
      if (i < parts.length && at.isDirectory()) { continue; }
      if (i === parts.length && at.isDirectory()) { if (write.mode !== '160000') { await walk(rel); } }
      else if (!await isTracked(rel, at)) { found.add(rel); }
      break;
    }
  }
  const files = [...new Set(await Promise.all([...found].map(file => asOnDisk(git.root, file))))];
  const all = [...files, ...[...repositories].map(folder => `${folder} (a Git repository of its own)`)], them = all.length === 1 ? 'it' : 'them';
  if (all.length) {
    throw new Refused(`This would overwrite ${plural(all.length, 'file')} that Git doesn't track.`, `${listed(all, 20)}\n\nMove or commit ${them} first. Nothing was changed.`);
  }
}

export interface Snapshot {
  status: Status;
  /** Which merge, rebase, cherry-pick or revert is in progress, and where it has stopped. */
  operation: string;
  /** Each changed file: how it has changed, what is staged, and what is in it. */
  files: Map<string, string>;
}

const STATE = ['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'sequencer/todo', 'rebase-merge/onto', 'rebase-merge/orig-head', 'rebase-merge/stopped-sha', 'rebase-merge/msgnum', 'rebase-apply/orig-head', 'rebase-apply/next'];

/** The text of files that Git keeps while it is partway through something. Empty for those that aren't there. */
export async function readState(git: Git, names: string[]): Promise<string[]> {
  const places = (await git.read(['rev-parse', ...names.flatMap(name => ['--git-path', name])])).split('\n');
  return Promise.all(names.map((_, i) => readFile(path.resolve(git.root, places[i]), 'utf8').then(text => text.trim(), () => '')));
}

async function content(full: string): Promise<string> {
  const at = await look(full);
  if (!at) { return 'none'; }
  if (at.isSymbolicLink()) { return `link ${await readlink(full)}`; }
  return at.isFile() ? createHash('sha256').update(await readFile(full)).digest('hex') : 'folder';
}

/** `untracked` are the untracked files to look into as well. */
export async function snapshot(git: Git, untracked: string[] = []): Promise<Snapshot> {
  const [status, state, index] = await Promise.all([readStatus(git), readState(git, STATE), readIndex(git)]);
  const wanted = new Set(untracked), files = new Map<string, string>();
  for (const file of status.files.filter((f: FileState) => !f.untracked || wanted.has(f.path))) {
    files.set(file.path, `${file.staged}|${file.unstaged}|${index.get(file.path)?.oid}|${await content(path.join(git.root, file.path))}`);
  }
  return { status, operation: state.join('\n'), files };
}

/** Guards against anything that happened while a question was on screen. `only` limits which files matter. */
export async function unchanged(git: Git, before: Snapshot, only?: string[]): Promise<void> {
  const now = await snapshot(git, only);
  const names = only ?? [...new Set([...before.files.keys(), ...now.files.keys()])];
  const files = names.filter(file => before.files.get(file) !== now.files.get(file));
  const what = [
    (now.status.head !== before.status.head || now.status.branch !== before.status.branch) && 'what is checked out',
    now.operation !== before.operation && 'the merge, rebase, cherry-pick or revert in progress',
    files.length && `${plural(files.length, 'file')}:\n${listed(files, 20)}`,
  ].filter(Boolean);
  if (what.length) { throw new Refused('The repository changed while you were deciding, so nothing was done.', `Changed: ${what.join(', ')}\n\nLook again, then try again.`); }
}
