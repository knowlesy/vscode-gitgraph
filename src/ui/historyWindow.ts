// The history of one file: its versions as a graph, and up to four of them side by side.

import { createHash } from 'node:crypto';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { compare, Pairs, splitLines } from '../compare/align';
import { fileAt, WORKING_TREE } from '../git/details';
import { FileHistory, pathAt, readFileHistory } from '../git/fileHistory';
import { Now, readNow } from '../git/fileNow';
import { matchLines } from '../git/lineDiff';
import { Cancelled, Git } from '../git/run';
import { Lanes } from '../graph/lanes';
import { stamp } from '../text';
import { HistoryMessage, parseHistoryMessage } from './messages';
import { FileInRepository, Repositories } from './repositories';
import { openDiff, revisionUri, Side } from './revisions';
import { onSettingsChange, settings } from './settings';
import { openPage } from './webview';
import * as show from './show';

const MAX_COMMITS = 1000;
const MAX_LINES = 20_000;
const MAX_BYTES = 5 * 1024 * 1024;
const REFRESH_MS = 400;

/** A version that can't be shown side by side. The message completes "This version ...". */
class Unreadable extends Error {}

/** `raw` is of the bytes as they are, and `bytes` leaves line endings out, to tell the two kinds of difference apart. */
function digests(data: Uint8Array): { raw: string; bytes: string } {
  const sha = (value: Uint8Array | string): string => createHash('sha256').update(value).digest('hex');
  return { raw: sha(data), bytes: sha(Buffer.from(data).toString('latin1').replace(/\r\n/g, '\n').replace(/\n$/, '')) };
}

/** What the top row says. It is only there when the file differs from the last commit. */
export const NOW: Record<Now, string> = {
  new: 'New file, not committed yet', deleted: 'Deleted, not committed yet', unsaved: 'Now, with unsaved edits', changed: 'Now, with uncommitted changes',
};

interface Version { lines: string[]; /** Tells apart two versions that only end their lines differently. */ ends: string; /** Digests of the file. Unknown for unsaved text. */ raw?: string; bytes?: string; /** The file isn't in this version. */ absent: boolean }

const openDocument = (uri: vscode.Uri): vscode.TextDocument | undefined => vscode.workspace.textDocuments.find(document => document.uri.toString() === uri.toString());

/** How a file on disk or in the editor differs from the last commit. */
export async function fileNow(git: Git, file: string, uri: vscode.Uri): Promise<Now | undefined> {
  const onDisk = await vscode.workspace.fs.stat(uri).then(() => true, () => false), document = openDocument(uri);
  return readNow(git, file, { onDisk, unsaved: document?.isDirty ? document.getText() : undefined });
}

export class HistoryWindow {
  private readonly open = new Map<string, FileWindow>();

  constructor(private readonly extension: vscode.Uri, private readonly repositories: Repositories) {}

  show(uri: vscode.Uri | undefined): void {
    const target = uri ?? vscode.window.activeTextEditor?.document.uri, file = target && this.repositories.forFile(target);
    if (!target || !file) { void show.info('Open a file that is in a Git repository first.'); return; }
    const key = target.toString(), existing = this.open.get(key);
    if (existing) { existing.reveal(); return; }
    this.add(target, file);
  }

  /** Brings back a comparison after the window is reloaded. The page has kept the file's address and the chosen versions. */
  async restore(panel: vscode.WebviewPanel, state: unknown): Promise<void> {
    const address = (state as { file?: unknown } | undefined)?.file, target = typeof address === 'string' ? vscode.Uri.parse(address) : undefined;
    const file = target && await this.opened(target);
    if (!target || !file || this.open.has(target.toString())) { panel.dispose(); return; }
    this.add(target, file, panel);
  }

  /** The file in its repository, which VS Code may still be opening. */
  private async opened(uri: vscode.Uri): Promise<FileInRepository | undefined> {
    for (let tries = 0; tries < 50; tries++) {
      const file = this.repositories.forFile(uri);
      if (file) { return file; }
      await new Promise(resolve => setTimeout(resolve, 200));
    }
    return undefined;
  }

  private add(target: vscode.Uri, file: FileInRepository, panel?: vscode.WebviewPanel): void {
    const key = target.toString();
    this.open.set(key, new FileWindow(this.extension, this.repositories, target, file, () => this.open.delete(key), panel));
  }

  dispose(): void { [...this.open.values()].forEach(window => window.dispose()); }
}

class FileWindow {
  private readonly panel: vscode.WebviewPanel;
  private readonly subscriptions: vscode.Disposable[];
  private readonly git: Git;
  private history?: FileHistory;
  private now?: Now;
  private texts = new Map<string, Promise<Version>>();
  private stop = new AbortController();
  private reads = 0;
  private timer?: NodeJS.Timeout;
  /** The next refresh reads the versions too, and not only the file as it is now. */
  private all = false;
  private shown?: Extract<HistoryMessage, { type: 'compare' }>;
  /** The last comparison sent, so that a refresh that changes nothing leaves the page and what is selected in it alone. */
  private sent = { id: 0, key: '' };

  constructor(extension: vscode.Uri, repositories: Repositories, private readonly uri: vscode.Uri, private readonly file: FileInRepository, onClose: () => void, panel?: vscode.WebviewPanel) {
    this.git = file.git;
    this.panel = openPage(extension, 'ggraph.history', {
      id: 'history-app', title: `G Graph Compare: ${path.posix.basename(file.path)}`, scripts: ['common.js', 'lanes.js', 'map.js', 'select.js', 'picks.js', 'history.js'], styles: ['common.css', 'history.css'],
    }, panel ?? vscode.ViewColumn.Active);
    this.panel.webview.onDidReceiveMessage((value: unknown) => {
      const message = parseHistoryMessage(value);
      if (message) { this.receive(message).catch(error => this.fail(error)); }
    });
    const edited = (document: vscode.TextDocument): void => { if (document.uri.toString() === uri.toString()) { this.soon(false); } };
    this.subscriptions = [
      repositories.onDidChange(root => { if (root === this.git.root) { this.soon(true); } }),
      repositories.onDidChangeFiles(root => { if (root === this.git.root) { this.soon(false); } }),
      vscode.workspace.onDidChangeTextDocument(e => edited(e.document)),
      vscode.workspace.onDidSaveTextDocument(edited),
      vscode.workspace.onDidCloseTextDocument(edited),
      onSettingsChange(() => this.soon(true)),
    ];
    this.panel.onDidDispose(() => {
      this.stop.abort();
      clearTimeout(this.timer);
      this.subscriptions.forEach(d => d.dispose());
      onClose();
    });
  }

  reveal(): void { this.panel.reveal(); }
  dispose(): void { this.panel.dispose(); }

  private soon(all: boolean): void {
    this.all ||= all;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => (this.all ? this.send() : this.edited()).catch(error => this.fail(error)), REFRESH_MS);
  }

  private fail(error: unknown): void {
    if (!(error instanceof Cancelled)) { void this.panel.webview.postMessage({ type: 'failed', message: error instanceof Error ? error.message : String(error) }); }
  }

  private async receive(message: HistoryMessage): Promise<void> {
    if (message.type === 'ready') { return this.send(); }
    if (message.type === 'compare') { this.shown = message; return this.compare(message.has); }
    if (message.type === 'diff') { return openDiff(this.git.root, await this.side(message.from), await this.side(message.to), { preview: true }); }
    const { version, path: file } = await this.side(message.version);
    await vscode.commands.executeCommand('vscode.open', revisionUri(this.git.root, version, file));
  }

  /** Sends the list of versions. The page then asks for a comparison. */
  private async send(): Promise<void> {
    const mine = ++this.reads, lanes = new Lanes();
    this.all = false;
    const [history, state] = await Promise.all([readFileHistory(this.git, this.file.path, MAX_COMMITS), fileNow(this.git, this.file.path, this.uri)]);
    if (mine !== this.reads) { return; }
    this.history = history;
    this.now = state;
    const now = state ? [{ hash: WORKING_TREE, parents: history.commits.slice(0, 1).map(c => c.hash), author: '', email: '', date: 0, subject: NOW[state] }] : [];
    const rows = [...now, ...history.commits].map(commit => ({
      ...commit, when: commit.date ? settings.date(commit.date) : '', stamp: commit.date ? stamp(commit.date) : '', kind: commit.hash === WORKING_TREE ? 'changes' : 'commit', ...lanes.place(commit.hash, commit.parents),
    }));
    void this.panel.webview.postMessage({
      type: 'versions', name: this.file.path, uri: this.uri.toString(), rows, limit: history.capped ? MAX_COMMITS : 0, commits: history.commits.length,
    });
  }

  /** The file changed, but not its commits. The top row can appear, go, or need other words. */
  private async edited(): Promise<void> {
    const mine = this.reads, now = await fileNow(this.git, this.file.path, this.uri);
    if (mine !== this.reads) { return; }
    if (now !== this.now) { return this.send(); }
    if (this.shown?.versions.includes(WORKING_TREE)) { await this.compare(this.sent.id); }
  }

  /** A version and the file's path in it. The version is undefined if the file isn't there. */
  private async side(version: string): Promise<Side> {
    if (version === WORKING_TREE) { return { version: this.now === 'deleted' ? undefined : version, path: this.file.path }; }
    const commit = this.history?.commits.find(c => c.hash === version);
    const file = commit && this.history && await pathAt(this.git, this.history, commit);
    return { version: file === undefined ? undefined : version, path: file ?? this.file.path };
  }

  private lines(version: string): Promise<Version> {
    let lines = this.texts.get(version);
    if (!lines) {
      lines = this.read(version);
      this.texts.set(version, lines);
      lines.catch(() => this.texts.delete(version));
      if (this.texts.size > 12) { this.texts.delete(this.texts.keys().next().value!); }
    }
    return lines;
  }

  private async read(version: string): Promise<Version> {
    const { version: found, path: file } = await this.side(version);
    let text: string, bytes: Uint8Array | undefined;
    if (found === WORKING_TREE) {
      const open = openDocument(this.uri);
      // Unsaved text is all there is to compare. Otherwise the file is read, so that its bytes are compared too.
      if (open?.isDirty) { text = open.getText(); } else { text = decode(bytes = await vscode.workspace.fs.readFile(this.uri)); }
    } else {
      text = found === undefined ? '' : decode(bytes = await fileAt(this.git, found, file));
    }
    const lines = splitLines(text);
    if (lines.length > MAX_LINES) { throw new Unreadable(`has more than ${MAX_LINES.toLocaleString('en')} lines`); }
    return { lines, ends: `${text.split('\r\n').length} ${text.endsWith('\n')}`, ...(bytes && digests(bytes)), absent: found === undefined };
  }

  /** `has` is the comparison that the page already shows. */
  private async compare(has?: number): Promise<void> {
    if (!this.shown) { return; }
    this.stop.abort();
    const { signal } = this.stop = new AbortController(), { versions, base } = this.shown;
    // Always read afresh, because the file may have changed on disk without a change event.
    this.texts.delete(WORKING_TREE);
    const files = await Promise.all(versions.map(version => this.lines(version).catch((error: Error) => error)));
    const problems = files.map(file => (file instanceof Error ? (file instanceof Unreadable ? file.message : `couldn't be read: ${file.message}`) : null));
    if (signal.aborted) { return; }
    if (problems.some(Boolean)) { this.sent.key = ''; void this.panel.webview.postMessage({ type: 'comparison', versions, base, problems }); return; }
    const read = files as Version[], texts = read.map(file => file.lines), at = versions.indexOf(base);
    const key = JSON.stringify([versions, base, versions.includes(WORKING_TREE) && read[versions.indexOf(WORKING_TREE)]]);
    if (has === this.sent.id && key === this.sent.key) { return; }
    const pairs = await Promise.all(texts.map((lines, i): Promise<Pairs> | Pairs => (i === at ? [] : matchLines(this.git, texts[at], lines, signal))));
    if (signal.aborted) { return; }
    this.sent = { id: this.sent.id + 1, key };
    void this.panel.webview.postMessage({
      type: 'comparison', id: this.sent.id, versions, base, comparison: compare(texts, at, pairs), absent: read.map(file => file.absent), otherEnds: read.map(file => !file.absent && (file.ends !== read[at].ends || (file.raw !== undefined && read[at].raw !== undefined && file.raw !== read[at].raw && file.bytes === read[at].bytes))),
      otherBytes: read.map(file => !file.absent && !read[at].absent && file.bytes !== undefined && read[at].bytes !== undefined && file.bytes !== read[at].bytes),
    });
  }
}

function decode(bytes: Uint8Array): string {
  if (bytes.byteLength > MAX_BYTES) { throw new Unreadable(`is larger than ${MAX_BYTES / 1024 / 1024} MB`); }
  if (bytes.subarray(0, 8000).includes(0)) { throw new Unreadable("isn't text"); }
  // Text that isn't UTF-8 is read as Western European, so that different bytes don't all turn into the same mark.
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { return new TextDecoder('windows-1252').decode(bytes); }
}
