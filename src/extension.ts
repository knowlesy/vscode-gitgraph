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
import { onSettingsChange, setLineNote, settings } from './ui/settings';
import * as show from './ui/show';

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
      const { path, file, line, previous } = argument as LineTarget;
      const before = previous && isHash(previous.hash) && isRepoPath(previous.path) ? previous : undefined;
      return isRepoPath(path) && isRepoPath(file) && Number.isSafeInteger(line) ? { root, hash, path, file, line, previous: before } : undefined;
    }
    const editor = vscode.window.activeTextEditor;
    const blamed = editor && await cache.at(editor.document, editor.selection.active.line);
    const target = blamed && lineTarget(blamed);
    if (!target) { void show.info(blamed ? "This line isn't committed yet." : 'Open a file that is in a Git repository first.'); }
    return target;
  }
  const forLine = (run: (target: LineTarget) => unknown) => async (argument?: unknown): Promise<void> => {
    try {
      const target = await lineOf(argument);
      if (target) { await run(target); }
    } catch (error) {
      show.failed(error);
    }
  };
  // A command that fails must not leave VS Code to show the error itself, because Git's words may be in it.
  const command = (id: string, run: (argument?: unknown) => unknown): vscode.Disposable =>
    vscode.commands.registerCommand(`ggraph.${id}`, async (argument?: unknown) => { try { await run(argument); } catch (error) { show.failed(error); } });

  // Registered before anything is awaited, so that a reloaded window finds it.
  context.subscriptions.push(vscode.window.registerWebviewPanelSerializer('ggraph.history', { deserializeWebviewPanel: (panel, state) => history.restore(panel, state) }));
  context.subscriptions.push(
    repositories, history, graph, commit, new Revisions(repositories).register(), new BlameView(cache, repositories), { dispose: () => cache.clear() },
    ...registerActions(repositories, () => graph.current),
    command('showGraph', () => graph.open()),
    command('showFolderGraph', uri => graph.openFolder(uri instanceof vscode.Uri ? uri : undefined)),
    command('showParentFolderGraph', () => graph.openParentFolder()),
    command('showFileHistory', uri => showHistory(uri as vscode.Uri | undefined)),
    command('showFileGraph', uri => graph.openFile(uri instanceof vscode.Uri ? uri : undefined)),
    // The right-click menus have commands of their own, because a menu shows its command's title.
    command('menuFileGraph', uri => graph.openFile(uri instanceof vscode.Uri ? uri : undefined)),
    command('menuFolderGraph', uri => graph.openFolder(uri instanceof vscode.Uri ? uri : undefined)),
    command('menuFileCompare', uri => showHistory(uri as vscode.Uri | undefined)),
    command('toggleLineNote', () => setLineNote(!settings.lineNote())),
    command('openCommit', forLine(({ root, hash }) => { const git = repositories.byRoot(root); if (git) { commit.show(git, hash); } })),
    command('showInGraph', forLine(({ root, hash, file }) => graph.open(repositories.byRoot(root), { hash, file, details: false }))),
    command('openChange', forLine(({ root, hash, path, line, previous }) => {
      const at = new vscode.Position(Math.max(0, line - 1), 0);
      return openDiff(root, { version: previous?.hash, path: previous?.path ?? path }, { version: hash, path }, { preview: true, selection: new vscode.Range(at, at) });
    })),
    command('openPullRequest', async () => {
      const editor = vscode.window.activeTextEditor, blamed = editor && await cache.at(editor.document, editor.selection.active.line);
      const number = blamed?.line && pullRequestNumber(blamed.line.commit.summary), repo = blamed && await findGitHubRepo(blamed.git);
      if (number && repo) { await vscode.env.openExternal(vscode.Uri.parse(pullRequestUrl(repo, number))); }
      else { void show.info("This line's commit doesn't name a pull request on github.com."); }
    }),
    command('markForCompare', argument => { const { hash } = targetOf(argument); if (hash) { graph.mark(hash); } }),
    command('copyHash', argument => { const { hash } = targetOf(argument); return hash && vscode.env.clipboard.writeText(hash); }),
    command('copyName', argument => { const { name } = targetOf(argument); return name && vscode.env.clipboard.writeText(name); }),
  );
  const item = vscode.window.createStatusBarItem('ggraph.graph', vscode.StatusBarAlignment.Left, 0);
  Object.assign(item, { name: 'G Graph', text: '$(git-merge) Graph', tooltip: 'Show the graph of the whole repository', command: 'ggraph.showGraph' });
  const showItem = (): void => { if (settings.statusBar() && repositories.roots.length) { item.show(); } else { item.hide(); } };
  context.subscriptions.push(item, repositories.onDidChange(showItem), onSettingsChange(showItem));
  await repositories.start();
  showItem();
}
