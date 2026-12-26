// Lets VS Code open a file as it was in a commit, read-only. Pictures and other binary files work too.

import * as path from 'node:path';
import * as vscode from 'vscode';
import { fileAt, WORKING_TREE } from '../git/details';
import { isHash, isRepoPath, short } from '../git/names';
import { Repositories } from './repositories';

const SCHEME = 'simple-git-graph';

interface Address { root: string; hash: string; path: string }

/** A file as it was in a commit. Without a hash it is empty, for the missing side of an added or deleted file. */
const addressOf = (root: string, hash: string, file: string): vscode.Uri =>
  vscode.Uri.from({ scheme: SCHEME, path: `/${file}`, query: JSON.stringify({ root, hash, path: file }) });

export const revisionUri = (root: string, version: string | undefined, file: string): vscode.Uri =>
  (version === WORKING_TREE ? vscode.Uri.file(path.join(root, file)) : addressOf(root, version ?? '', file));

export class Revisions implements vscode.FileSystemProvider {
  readonly onDidChangeFile = new vscode.EventEmitter<vscode.FileChangeEvent[]>().event;

  constructor(private readonly repositories: Repositories) {}

  register(): vscode.Disposable {
    return vscode.workspace.registerFileSystemProvider(SCHEME, this, { isReadonly: true, isCaseSensitive: true });
  }

  async readFile(uri: vscode.Uri): Promise<Uint8Array> {
    let address: Partial<Address> = {};
    try { address = JSON.parse(uri.query) as Partial<Address>; } catch { /* refused below */ }
    const { root, hash, path: file } = address, git = this.repositories.byRoot(root);
    if (hash === '') { return new Uint8Array(); }
    if (!git || !isHash(hash) || !isRepoPath(file)) { throw vscode.FileSystemError.FileNotFound(uri); }
    try { return await fileAt(git, hash, file); } catch { throw vscode.FileSystemError.FileNotFound(uri); }
  }

  async stat(uri: vscode.Uri): Promise<vscode.FileStat> {
    return { type: vscode.FileType.File, ctime: 0, mtime: 0, size: (await this.readFile(uri)).byteLength };
  }

  watch(): vscode.Disposable { return new vscode.Disposable(() => undefined); }
  readDirectory(): [string, vscode.FileType][] { return []; }
  createDirectory(): void { throw vscode.FileSystemError.NoPermissions(); }
  writeFile(): void { throw vscode.FileSystemError.NoPermissions(); }
  delete(): void { throw vscode.FileSystemError.NoPermissions(); }
  rename(): void { throw vscode.FileSystemError.NoPermissions(); }
}

export interface Side { version: string | undefined; path: string }

export const versionName = (version: string | undefined): string => (version === undefined ? 'nothing' : version === WORKING_TREE ? 'now' : short(version));

/** Opens VS Code's own diff editor. */
export async function openDiff(root: string, from: Side, to: Side, options: vscode.TextDocumentShowOptions = {}): Promise<void> {
  const title = `${path.posix.basename(to.path)} (${versionName(from.version)} ↔ ${versionName(to.version)})`;
  await vscode.commands.executeCommand('vscode.diff', revisionUri(root, from.version, from.path), revisionUri(root, to.version, to.path), title, options);
}
