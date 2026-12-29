// The quiet note at the end of the current line, and the hover with the whole story.

import * as vscode from 'vscode';
import { short } from '../git/names';
import { GitHubRepo, findGitHubRepo, pullRequestNumber, pullRequestUrl } from '../github/pullRequest';
import { clip, stamp } from '../text';
import { Blamed, BlameCache } from './blameCache';
import { Repositories } from './repositories';
import { onSettingsChange, settings } from './settings';

const DELAY_MS = 200;
const MESSAGE_LENGTH = 72;

/** What the commands behind the hover's links are given. `path` is the file's name in that commit, and `file` its name now. */
export interface LineTarget { root: string; hash: string; path: string; file: string; line: number; previous?: { hash: string; path: string } }

export function lineTarget({ git, line, path: file }: Blamed): LineTarget | undefined {
  if (!line || line.commit.uncommitted) { return undefined; }
  const { hash, path, previous } = line.commit;
  return { root: git.root, hash, path, file, line: line.line, previous };
}

export class BlameView implements vscode.HoverProvider {
  private readonly note = vscode.window.createTextEditorDecorationType({
    after: { color: new vscode.ThemeColor('editorCodeLens.foreground'), margin: '0 0 0 3em', fontStyle: 'normal' },
    rangeBehavior: vscode.DecorationRangeBehavior.ClosedOpen,
  });
  private readonly subscriptions: vscode.Disposable[] = [this.note];
  private timer?: NodeJS.Timeout;
  private run = 0;

  constructor(private readonly cache: BlameCache, repositories: Repositories) {
    this.subscriptions.push(
      vscode.languages.registerHoverProvider({ scheme: 'file' }, this),
      vscode.window.onDidChangeTextEditorSelection(e => { if (e.textEditor === vscode.window.activeTextEditor) { this.soon(); } }),
      vscode.window.onDidChangeActiveTextEditor(() => this.soon()),
      vscode.workspace.onDidChangeTextDocument(e => { if (e.document === vscode.window.activeTextEditor?.document) { this.soon(true); } }),
      vscode.workspace.onDidSaveTextDocument(() => this.soon()),
      repositories.onDidChange(() => { cache.clear(); this.soon(); }),
      onSettingsChange(() => this.soon()),
    );
    this.soon();
  }

  private soon(clear = false): void {
    clearTimeout(this.timer);
    this.run++;
    if (clear) { vscode.window.activeTextEditor?.setDecorations(this.note, []); }
    this.timer = setTimeout(() => void this.draw(), DELAY_MS);
  }

  private async draw(): Promise<void> {
    const mine = ++this.run, editor = vscode.window.activeTextEditor;
    vscode.window.visibleTextEditors.filter(e => e !== editor).forEach(e => e.setDecorations(this.note, []));
    if (!editor) { return; }
    const line = editor.selection.active.line;
    let text: string | undefined;
    if (settings.lineNote()) {
      try {
        const blamed = await this.cache.at(editor.document, line);
        text = blamed && noteText(blamed, line === editor.document.lineCount - 1 && editor.document.lineAt(line).text === '');
      } catch { text = undefined; } // The hover and the commands say what went wrong. A note that nags on every line would not help.
    }
    if (mine !== this.run) { return; }
    const end = editor.document.lineAt(Math.min(line, editor.document.lineCount - 1)).range.end;
    editor.setDecorations(this.note, text ? [{ range: new vscode.Range(end, end), renderOptions: { after: { contentText: text } } }] : []);
  }

  async provideHover(document: vscode.TextDocument, position: vscode.Position, token: vscode.CancellationToken): Promise<vscode.Hover | undefined> {
    const where = settings.hover(), end = document.lineAt(position.line).range.end;
    if (where === 'off' || (where === 'note' && position.character < end.character)) { return undefined; }
    const blamed = await this.cache.at(document, position.line).catch(() => undefined);
    if (!blamed || token.isCancellationRequested) { return undefined; }
    const repo = settings.hoverShows().pullRequest && blamed.line ? await findGitHubRepo(blamed.git).catch(() => undefined) : undefined;
    const contents = hoverText(blamed, repo);
    return contents.length ? new vscode.Hover(contents) : undefined;
  }

  dispose(): void {
    clearTimeout(this.timer);
    this.subscriptions.forEach(d => d.dispose());
  }
}

function noteText({ line, tracked }: Blamed, lastEmpty: boolean): string | undefined {
  if (!tracked) { return 'This file is not in Git yet'; }
  if (!line) { return lastEmpty ? undefined : 'Not committed yet'; }
  const { commit } = line, shows = settings.lineNoteShows();
  if (commit.uncommitted) { return 'Not committed yet'; }
  const number = shows.pullRequest ? pullRequestNumber(commit.summary) : undefined;
  const who = [shows.author && commit.author, shows.date && settings.date(commit.date)].filter(Boolean).join(', ');
  return [who, number && `PR #${number}`, shows.message && clip(commit.summary, MESSAGE_LENGTH)].filter(Boolean).join(' · ') || undefined;
}

function hoverText(blamed: Blamed, repo: GitHubRepo | undefined): vscode.MarkdownString[] {
  const { line, tracked } = blamed, shows = settings.hoverShows();
  if (!line) { return tracked ? [] : [new vscode.MarkdownString('This file is not in Git yet.')]; }
  const { commit } = line;
  if (commit.uncommitted) { return [new vscode.MarkdownString('This line is **not committed yet**.')]; }

  // Names and messages come from the repository, so they are added as plain text and can't become links or commands.
  const story = new vscode.MarkdownString();
  if (shows.author) { story.appendMarkdown('**').appendText(commit.author || 'Unknown').appendMarkdown('**'); }
  if (shows.date) { story.appendText(`${shows.author ? ', ' : ''}${settings.date(commit.date)}${settings.relativeDates() ? ` (${stamp(commit.date)})` : ''}`); }
  if (shows.message) { story.appendMarkdown('\n\n').appendText(commit.summary); }
  const number = shows.pullRequest ? pullRequestNumber(commit.summary) : undefined;
  const facts = [
    shows.commit && `Commit \`${short(commit.hash)}\``,
    number && (repo ? `[Pull request #${number}](${pullRequestUrl(repo, number)})` : `Pull request #${number}`),
  ].filter(Boolean);
  if (facts.length) { story.appendMarkdown(`\n\n${facts.join(' · ')}`); }

  const contents = story.value ? [story] : [];
  const target = lineTarget(blamed);
  if (shows.links && target) {
    const link = (label: string, command: string): string => `[${label}](command:${command}?${encodeURIComponent(JSON.stringify([target]))})`;
    const commands = ['ggraph.openCommit', 'ggraph.openChange', 'ggraph.showInGraph'];
    const links = new vscode.MarkdownString([link('Details', commands[0]), link('Change', commands[1]), link('Graph', commands[2])].join(' · '));
    links.isTrusted = { enabledCommands: commands };
    contents.push(links);
  }
  return contents;
}
