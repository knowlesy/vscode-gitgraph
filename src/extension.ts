// Starts the extension: connects the commands, the editor note and the windows.

import * as vscode from 'vscode';
import { isHash, isRepoPath } from './git/names';
import { findGitHubRepo, pullRequestNumber, pullRequestUrl } from './github/pullRequest';
import { registerActions } from './ui/actionCommands';
import { BlameCache } from './ui/blameCache';
import { BlameView, LineTarget, lineTarget } from './ui/blameView';
import { CommitWindow } from './ui/commitWindow';
import { GraphWindow } from './ui/graphWindow';
import { HistoryWindow } from './ui/historyWindow';
import { targetOf } from './ui/pick';
import { Repositories } from './ui/repositories';
import { openDiff, Revisions } from './ui/revisions';
import { setLineNote, settings } from './ui/settings';

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  const repositories = new Repositories(), cache = new BlameCache(repositories);
  const history = new HistoryWindow(context.extensionUri, repositories);
  const showHistory = (uri?: vscode.Uri): void => history.show(uri instanceof vscode.Uri ? uri : undefined);
  const graph = new GraphWindow(context.extensionUri, repositories, context.workspaceState, showHistory);
  const commit = new CommitWindow(context.extensionUri, showHistory);

  /** The commit behind a hover link, or behind the current line when run from the Command Palette. */
  async function lineOf(argument: unknown): Promise<LineTarget | undefined> {
    const { root, hash } = targetOf(argument);
    if (root && hash) {
      const { path, line, previous } = argument as LineTarget;
      const before = previous && isHash(previous.hash) && isRepoPath(previous.path) ? previous : undefined;
      return isRepoPath(path) && Number.isSafeInteger(line) ? { root, hash, path, line, previous: before } : undefined;
    }
    const editor = vscode.window.activeTextEditor;
    const blamed = editor && await cache.at(editor.document, editor.selection.active.line);
    const target = blamed && lineTarget(blamed);
    if (!target) { void vscode.window.showInformationMessage(blamed ? "This line isn't committed yet." : 'Open a file that is in a Git repository first.'); }
    return target;
  }
  const forLine = (run: (target: LineTarget) => unknown) => async (argument?: unknown): Promise<void> => {
    try {
      const target = await lineOf(argument);
      if (target) { await run(target); }
    } catch (error) {
      void vscode.window.showErrorMessage(`Git couldn't do that: ${error instanceof Error ? error.message : String(error)}`);
    }
  };
  const command = (id: string, run: (argument?: unknown) => unknown): vscode.Disposable => vscode.commands.registerCommand(`simpleGitGraph.${id}`, run);

  context.subscriptions.push(
    repositories, history, graph, commit, new Revisions(repositories).register(), new BlameView(cache, repositories), { dispose: () => cache.clear() },
    ...registerActions(repositories, () => graph.current),
    command('showGraph', argument => graph.open(repositories.byRoot((argument as { rootUri?: vscode.Uri } | undefined)?.rootUri?.fsPath))),
    command('showFileHistory', uri => showHistory(uri as vscode.Uri | undefined)),
    command('toggleLineNote', () => setLineNote(!settings.lineNote())),
    command('openCommit', forLine(({ root, hash }) => { const git = repositories.byRoot(root); if (git) { commit.show(git, hash); } })),
    command('showInGraph', forLine(({ root, hash }) => graph.open(repositories.byRoot(root), hash, false))),
    command('openChange', forLine(({ root, hash, path, line, previous }) => {
      const at = new vscode.Position(Math.max(0, line - 1), 0);
      return openDiff(root, { version: previous?.hash, path: previous?.path ?? path }, { version: hash, path }, { preview: true, selection: new vscode.Range(at, at) });
    })),
    command('openPullRequest', async () => {
      const editor = vscode.window.activeTextEditor, blamed = editor && await cache.at(editor.document, editor.selection.active.line);
      const number = blamed?.line && pullRequestNumber(blamed.line.commit.summary), repo = blamed && await findGitHubRepo(blamed.git);
      if (number && repo) { await vscode.env.openExternal(vscode.Uri.parse(pullRequestUrl(repo, number))); }
      else { void vscode.window.showInformationMessage("This line's commit doesn't name a pull request on github.com."); }
    }),
    command('markForCompare', argument => { const { hash } = targetOf(argument); if (hash) { graph.mark(hash); } }),
    command('copyHash', argument => { const { hash } = targetOf(argument); return hash && vscode.env.clipboard.writeText(hash); }),
    command('copyName', argument => { const { name } = targetOf(argument); return name && vscode.env.clipboard.writeText(name); }),
  );
  await repositories.start();
}
