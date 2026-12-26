// One commit's details in a window beside the code, opened from blame.

import * as vscode from 'vscode';
import { short } from '../git/names';
import { Git } from '../git/run';
import { Details } from './details';
import { parseDetailsMessage } from './messages';
import { openPage } from './webview';

export class CommitWindow {
  private panel?: vscode.WebviewPanel;
  private target?: { git: Git; hash: string };
  private readonly details: Details;

  constructor(private readonly extension: vscode.Uri, showHistory: (uri: vscode.Uri) => void) {
    this.details = new Details(message => void this.panel?.webview.postMessage(message), showHistory);
  }

  show(git: Git, hash: string): void {
    this.target = { git, hash };
    if (!this.panel) {
      const panel = this.panel = openPage(this.extension, 'simpleGitGraph.commit',
        { id: 'commit-app', title: 'Commit', scripts: ['common.js', 'details.js', 'commit.js'], styles: ['common.css', 'details.css'] },
        { viewColumn: vscode.ViewColumn.Beside, preserveFocus: true });
      panel.webview.onDidReceiveMessage((message: unknown) => {
        if ((message as { type?: unknown } | null)?.type === 'ready') { this.draw(); return; }
        const parsed = parseDetailsMessage(message);
        if (parsed) { void this.details.act(parsed); }
      });
      panel.onDidDispose(() => { this.details.cancel(); this.panel = undefined; });
    } else {
      this.panel.reveal(undefined, true);
      this.draw();
    }
    this.panel.title = `Commit ${short(hash)}`;
  }

  /** Also runs when the page loads again after being hidden. */
  private draw(): void {
    if (!this.target) { return; }
    void this.details.show(this.target.git, this.target.hash);
  }

  dispose(): void { this.panel?.dispose(); }
}
