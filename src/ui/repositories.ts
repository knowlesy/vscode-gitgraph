// Finds repositories through VS Code's own Git extension, so both agree on which are open and which Git to run.

import { realpathSync } from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { Git } from '../git/run';
import { within } from '../graph/scope';
import { OutsideChanges } from './outsideChanges';

// The parts of the Git extension's interface that are used here.
interface ApiRepository { rootUri: vscode.Uri; state: { onDidChange: vscode.Event<void> } }
interface Api {
  git: { path: string };
  state: 'uninitialized' | 'initialized';
  onDidChangeState: vscode.Event<unknown>;
  repositories: ApiRepository[];
  onDidOpenRepository: vscode.Event<ApiRepository>;
  onDidCloseRepository: vscode.Event<ApiRepository>;
  getRepository(uri: vscode.Uri): ApiRepository | null;
}
interface GitExtension { enabled: boolean; onDidChangeEnablement: vscode.Event<boolean>; getAPI(version: 1): Api }

export interface FileInRepository { git: Git; /** Relative to the repository, with forward slashes. */ path: string }

export class Repositories {
  private api?: Api;
  private readonly known = new Map<string, Git>();
  private readonly watched = new Map<string, vscode.Disposable>();
  private readonly subscriptions: vscode.Disposable[] = [];
  private readonly changed = new vscode.EventEmitter<string>();
  /** Fires with a repository's folder after its branches, commits or files change. */
  readonly onDidChange = this.changed.event;
  private readonly filesChanged = new vscode.EventEmitter<string>();
  /** Fires with a repository's folder after only its files change while VS Code's window is in the background. */
  readonly onDidChangeFiles = this.filesChanged.event;

  async start(): Promise<void> {
    const extension = vscode.extensions.getExtension<GitExtension>('vscode.git');
    const git = await extension?.activate();
    if (!git) { return; }
    const connect = (): void => {
      if (this.api || !git.enabled) { return; }
      const api = this.api = git.getAPI(1);
      api.repositories.forEach(repository => this.watch(repository, api));
      this.subscriptions.push(
        api.onDidOpenRepository(repository => { this.watch(repository, api); this.changed.fire(repository.rootUri.fsPath); }),
        api.onDidCloseRepository(repository => {
          const root = repository.rootUri.fsPath;
          this.watched.get(root)?.dispose();
          this.watched.delete(root);
          this.known.delete(root);
          this.changed.fire(root);
        }),
        api.onDidChangeState(() => this.changed.fire('')),
      );
    };
    this.subscriptions.push(git.onDidChangeEnablement(connect));
    connect();
  }

  private watch(repository: ApiRepository, api: Api): void {
    const root = repository.rootUri.fsPath;
    this.watched.get(root)?.dispose();
    this.watched.set(root, vscode.Disposable.from(
      repository.state.onDidChange(() => this.changed.fire(root)),
      new OutsideChanges(new Git(api.git.path, root), history => (history ? this.changed : this.filesChanged).fire(root)),
    ));
  }

  get roots(): string[] { return this.api?.repositories.map(repository => repository.rootUri.fsPath) ?? []; }

  /** Tells everyone at once, instead of waiting for VS Code to notice. */
  touch(git: Git): void { this.changed.fire(git.root); }

  /** Only folders that VS Code has open as a repository. Anything else, such as a made-up link, gives undefined. */
  byRoot(root: unknown): Git | undefined {
    if (!this.api || typeof root !== 'string' || !this.roots.includes(root)) { return undefined; }
    let git = this.known.get(root);
    if (!git || git.program !== this.api.git.path) { this.known.set(root, git = new Git(this.api.git.path, root)); }
    return git;
  }

  forFile(uri: vscode.Uri): FileInRepository | undefined {
    const found = this.forFolder(uri);
    return found?.path ? found : undefined;
  }

  /** Like forFile, but the repository's own folder is found too, with an empty path. */
  forFolder(uri: vscode.Uri): FileInRepository | undefined {
    if (uri.scheme !== 'file') { return undefined; }
    const git = this.byRoot(this.api?.getRepository(uri)?.rootUri.fsPath);
    const relative = git && inside(git.root, uri.fsPath);
    return git && relative !== undefined ? { git, path: relative } : undefined;
  }

  /** The repository of the file being edited, the only one, or the one the user picks. */
  async choose(always = false): Promise<Git | undefined> {
    const { roots } = this, active = vscode.window.activeTextEditor && this.forFile(vscode.window.activeTextEditor.document.uri)?.git;
    if (!always && (active || roots.length === 1)) { return active ?? this.byRoot(roots[0]); }
    if (!roots.length) {
      void vscode.window.showInformationMessage(this.api ? 'Open a folder that is in a Git repository first.' : "VS Code's own Git support is switched off. Turn on the setting git.enabled.");
      return undefined;
    }
    const items = roots.map(root => ({ label: path.basename(root), description: root, root }));
    return this.byRoot((await vscode.window.showQuickPick(items, { title: 'Repository' }))?.root);
  }

  dispose(): void {
    [...this.subscriptions, ...this.watched.values(), this.changed, this.filesChanged].forEach(d => d.dispose());
  }
}

function inside(root: string, file: string): string | undefined {
  // A folder reached through a link has two addresses, and Git may know it by the other one.
  try { return within(root, file) ?? within(realpathSync(root), realpathSync(file)); } catch { return undefined; }
}
