// VS Code's Git extension only looks for changes while its window is in front. This notices them the rest of the time.

import * as path from 'node:path';
import * as vscode from 'vscode';
import { Git } from '../git/run';

/** Changes often come in bursts, such as from a build. They are reported once per wait, however long the burst is. */
const WAIT_MS = 2000;

export class OutsideChanges implements vscode.Disposable {
  private readonly watchers: vscode.Disposable[] = [];
  private timer?: NodeJS.Timeout;
  private history = false;
  private disposed = false;

  /** `run` is told whether branches or commits may have changed too, or only files. */
  constructor(git: Git, private readonly run: (history: boolean) => void) {
    this.watch(git.root, '**', false, file => path.relative(git.root, file).split(path.sep)[0] !== '.git');
    this.watchGit(git).catch(() => undefined); // Changes then show when the window is in front, as they would without this.
  }

  /** A linked worktree has its own folder for what is checked out, and shares the one that holds the branches. */
  private async watchGit(git: Git): Promise<void> {
    const [own, shared] = (await git.read(['rev-parse', '--git-dir', '--git-common-dir'])).split('\n').map(folder => path.resolve(git.root, folder));
    if (this.disposed) { return; }
    for (const folder of new Set([own, shared])) { this.watch(folder, '*', true, file => !file.endsWith('.lock')); }
    this.watch(path.join(shared, 'refs'), '**', true, file => !file.endsWith('.lock'));
  }

  private watch(folder: string, pattern: string, history: boolean, counts: (file: string) => boolean): void {
    const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(vscode.Uri.file(folder), pattern));
    const note = (uri: vscode.Uri): void => { if (counts(uri.fsPath)) { this.note(history); } };
    this.watchers.push(watcher, watcher.onDidCreate(note), watcher.onDidChange(note), watcher.onDidDelete(note));
  }

  private note(history: boolean): void {
    this.history ||= history;
    this.timer ??= setTimeout(() => {
      const all = this.history;
      this.timer = undefined;
      this.history = false;
      if (!vscode.window.state.focused) { this.run(all); }
    }, WAIT_MS);
  }

  dispose(): void {
    this.disposed = true;
    clearTimeout(this.timer);
    this.watchers.forEach(d => d.dispose());
  }
}
