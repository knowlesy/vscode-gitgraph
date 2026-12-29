// The graph window: reads the repository, sends the page the rows it can see, and keeps it up to date.

import * as path from 'node:path';
import * as vscode from 'vscode';
import { isDefaultBranch } from '../actions/remotes';
import { WORKING_TREE } from '../git/details';
import { FileHistory, readFileHistory } from '../git/fileHistory';
import { Now } from '../git/fileNow';
import { lastChange } from '../git/log';
import { readRefs, readRemotes, readStashes, Ref, Refs, splitRemote } from '../git/refs';
import { Cancelled, Git } from '../git/run';
import { readOperation, readStatus, Status } from '../git/status';
import { anyFilter, Filters, NO_FILTERS, picksCommits } from '../graph/filters';
import { History, Row } from '../graph/history';
import { inFolder, parentFolder } from '../graph/scope';
import { plural, stamp } from '../text';
import { Details } from './details';
import { Filtering, Only } from './filtering';
import { lookupRepo } from './gitHub';
import { fileNow, NOW } from './historyWindow';
import { GraphMessage, parseGraphMessage } from './messages';
import { FileInRepository, Repositories } from './repositories';
import { revisionUri } from './revisions';
import { onSettingsChange, settings } from './settings';
import { openPage } from './webview';

const PAGE = 200;
const LIMIT = 100_000;
const REFRESH_MS = 400;

/** A branch or tag as the page needs it: enough to draw it and to decide what its menu offers. */
interface Label extends Pick<Ref, 'kind' | 'name'> { current: boolean; /** Force pushing or deleting it on the remote may be offered. */ replaceable: boolean }

export class GraphWindow {
  private panel?: vscode.WebviewPanel;
  private git?: Git;
  private history?: History;
  private labels = new Map<string, Label[]>();
  private head?: string;
  private signature = '';
  /** Counts checks of the repository, and the graphs read because of them. Older ones are dropped. */
  private checks = 0;
  private generation = 0;
  private timer?: NodeJS.Timeout;
  /** When the graph is of one file or folder: its path now, and for a file every name it has had once those are known. */
  private only?: Only;
  private readonly filtering: Filtering;
  /** The page's last change to the filters that has been taken in. */
  private turn = 0;
  /** The list a filter asked for last. An older one is dropped. */
  private asked = new AbortController();
  /** Shown once the page and the history are ready. `quiet` says nothing if the commit isn't there. */
  private wanted?: { hash: string; details: boolean; quiet?: boolean };
  private ready = false;
  private readonly details: Details;
  private readonly subscriptions: vscode.Disposable[];

  constructor(
    private readonly extension: vscode.Uri, private readonly repositories: Repositories, memory: vscode.Memento,
    showHistory: (uri: vscode.Uri) => void,
  ) {
    this.filtering = new Filtering(memory);
    this.details = new Details(message => this.post(message), showHistory);
    this.subscriptions = [
      repositories.onDidChange(root => { if (!root || root === this.git?.root) { this.refreshSoon(); } }),
      repositories.onDidChangeFiles(root => { if (root === this.git?.root) { this.refreshSoon(); } }),
      onSettingsChange(() => { this.signature = ''; if (!settings.gitHubLookup()) { this.filtering.forgetLabels(); } this.refreshSoon(); }),
      vscode.workspace.onDidChangeTextDocument(e => { if (e.document.uri.toString() === this.fileUri()?.toString()) { this.refreshSoon(); } }),
    ];
  }

  /** The repository on show, for commands started from the page. */
  get current(): Git | undefined { return this.panel?.active ? this.git : undefined; }

  private fileUri(): vscode.Uri | undefined { return this.git && this.only && !this.only.folder ? revisionUri(this.git.root, WORKING_TREE, this.only.path) : undefined; }

  /** Shows the whole repository, or only the commits that changed `file` or `folder`. An empty `folder` is the whole repository. */
  async open(git?: Git, { hash, details = true, file, folder, quiet }: { hash?: string; details?: boolean; file?: string; folder?: string; quiet?: boolean } = {}): Promise<void> {
    const chosen = git ?? this.git ?? await this.repositories.choose();
    if (!chosen) { return; }
    const target = file ?? (folder || undefined), isFolder = file === undefined && target !== undefined;
    const moved = chosen !== this.git || target !== this.only?.path || isFolder !== Boolean(this.only?.folder);
    this.git = chosen;
    if (moved) {
      this.only = target === undefined ? undefined : { path: target, folder: isFolder, names: [target] };
      this.filtering.enter(this.only);
      this.generation++; // A graph that is still being read is no longer wanted, and must not look for the commit.
    }
    if (hash) { this.wanted = { hash, details, quiet }; }
    if (!this.panel) { this.create(); } else { this.panel.reveal(); }
    this.panel!.title = target === undefined ? 'G Graph' : `G Graph: ${path.posix.basename(target)}${isFolder ? '/' : ''}`;
    if (!this.ready) { return; }
    if (moved) { this.signature = ''; await this.refresh(); } else { await this.revealWanted(); }
  }

  private create(): void {
    const panel = this.panel = openPage(this.extension, 'ggraph.graph', {
      id: 'graph-app', title: 'G Graph', scripts: ['common.js', 'lanes.js', 'details.js', 'filters.js', 'graph.js'], styles: ['common.css', 'details.css', 'filters.css', 'graph.css'],
    }, vscode.ViewColumn.Active);
    panel.webview.onDidReceiveMessage((value: unknown) => {
      const message = parseGraphMessage(value);
      if (message) { this.receive(message).catch(error => this.fail(error)); }
    });
    panel.onDidChangeViewState(() => { if (!panel.visible) { this.ready = false; } });
    panel.onDidDispose(() => {
      clearTimeout(this.timer);
      this.history?.dispose();
      this.details.cancel();
      this.panel = this.history = undefined;
      this.ready = false;
      this.signature = '';
    });
  }

  private post(message: object): void { if (this.ready) { void this.panel?.webview.postMessage(message); } }

  private fail(error: unknown): void {
    if (!(error instanceof Cancelled)) {
      this.signature = ''; // Try again at the next change, even if nothing looks different.
      this.post({ type: 'failed', message: error instanceof Error ? error.message : String(error) });
    }
  }

  /** A graph of one file on its own: the one right-clicked, or else the one in front. */
  openFile(uri: vscode.Uri | undefined): Promise<void> | undefined {
    const file = this.find(uri);
    return file && this.open(file.git, { file: file.path });
  }

  /** A graph of one folder: the one right-clicked, or else the one that the file in front is in. */
  openFolder(uri: vscode.Uri | undefined): Promise<void> | undefined {
    if (uri) {
      const folder = this.repositories.forFolder(uri);
      if (!folder) { void vscode.window.showInformationMessage(`${path.basename(uri.fsPath)} isn't in a Git repository.`); return undefined; }
      return this.open(folder.git, { folder: folder.path });
    }
    const file = this.find();
    return file && this.open(file.git, { folder: parentFolder(file.path) });
  }

  /** A graph of the next folder up from the one that the file in front is in. */
  openParentFolder(): Promise<void> | undefined {
    const file = this.find();
    if (!file) { return undefined; }
    const folder = parentFolder(file.path);
    if (!folder) { void vscode.window.showInformationMessage(`There's no folder further up: ${path.posix.basename(file.path)} is at the top of the repository.`); return undefined; }
    return this.open(file.git, { folder: parentFolder(folder) });
  }

  /** The file, and says why if there isn't one to be had. */
  private find(uri?: vscode.Uri): FileInRepository | undefined {
    const target = uri ?? inFront();
    if (!target) { void vscode.window.showInformationMessage('No file is in front. Open a file first.'); return undefined; }
    const file = this.repositories.forFile(target);
    if (!file) { void vscode.window.showInformationMessage(`${path.basename(target.fsPath)} isn't in a Git repository.`); }
    return file;
  }

  private async receive(message: GraphMessage): Promise<void> {
    const { git, history } = this;
    switch (message.type) {
      case 'ready': this.ready = true; this.signature = ''; this.turn = 0; return this.refresh();
      case 'refresh': this.signature = ''; return this.refresh();
      case 'pickRepository': { const chosen = await this.repositories.choose(true); if (chosen) { await this.open(chosen); } return; }
      case 'wholeRepository': return this.open(git, { hash: message.hash, details: false });
      // The page doesn't say which folder, so it can't name one.
      case 'up': return this.only && this.open(git, { folder: parentFolder(this.only.path), hash: message.hash, details: false, quiet: true });
      case 'filter':
        if (!git || message.turn < this.turn) { return; }
        this.turn = message.turn;
        await this.filtering.set(git, message.filters);
        // Always answered, because the graph isn't sent again when nothing in it differs.
        this.post({ type: 'filters', turn: message.turn, filters: this.filtering.get(git) });
        return this.refresh();
      case 'choices': {
        if (!git) { return; }
        this.asked.abort();
        const { signal } = this.asked = new AbortController(), { filter, text, ask } = message;
        const had = this.filtering.hasList(git);
        const { list } = await readRefs(git), choices = await this.filtering.choices(git, filter, text, list, settings.order(), ask);
        if (!signal.aborted && git === this.git) { this.post({ type: 'choices', filter, text, ...choices }); }
        // A ticked pull request can only be drawn in full once GitHub's list is here.
        if (!had && this.filtering.hasList(git) && this.filtering.get(git).pulls.length) { this.signature = ''; this.refreshSoon(); }
        return;
      }
      case 'rows': return this.sendRows(message.from);
      case 'search': {
        const generation = this.generation, found = await history?.search(message.text);
        if (generation === this.generation) { this.post({ type: 'found', text: message.text, rows: found ?? [] }); }
        return;
      }
      case 'show': {
        if (!git || !history) { return; }
        const only = this.only && (this.only.folder ? { folder: this.only.path } : { names: this.only.names });
        if (message.against === undefined) { return this.details.show(git, message.hash, undefined, only); }
        const [a, b] = [message.against, message.hash], [rowA, rowB] = [await history.indexOf(a), await history.indexOf(b)];
        // The marked commit was left behind by a filter or another graph. The page lets go of it and asks again.
        if (rowA < 0) { this.post({ type: 'mark', hash: null }); return; }
        // The newer row is higher up, and is what the older one became.
        const older = rowA >= rowB ? a : b;
        return this.details.show(git, older === a ? b : a, older, only);
      }
      case 'reveal': this.wanted = { hash: message.hash, details: true }; return this.revealWanted();
      case 'locate': this.post({ type: 'located', hash: message.hash, row: await history?.indexOf(message.hash) ?? -1 }); return;
      case 'closeDetails': this.details.cancel(); return;
      case 'command': await vscode.commands.executeCommand(`ggraph.${message.command}`, { root: git?.root }); return;
      default: return this.details.act(message);
    }
  }

  private refreshSoon(): void {
    if (!this.panel) { return; }
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.refresh().catch(error => this.fail(error)), REFRESH_MS);
  }

  private async refresh(): Promise<void> {
    const { git } = this;
    if (!git || !this.ready) { return; }
    const check = ++this.checks, shows = settings.graphShows();
    const [refs, stashes, status, operation, remotes] = await Promise.all([
      readRefs(git), shows.stashes ? readStashes(git) : [], readStatus(git), readOperation(git), readRemotes(git),
    ]);
    if (check !== this.checks) { return; }
    const { only } = this, file = only && !only.folder ? only : undefined, folder = only?.folder ? only.path : undefined;
    const now = file && await fileNow(git, file.path, this.fileUri()!);
    if (check !== this.checks) { return; }
    const stored = this.filtering.get(git), known = new Set(refs.list.map(ref => `${ref.kind === 'tag' ? 'tag' : 'branch'} ${ref.name}`));
    const filters: Filters = { ...stored, branches: stored.branches.filter(name => known.has(`branch ${name}`)), tags: stored.tags.filter(name => known.has(`tag ${name}`)) };
    const { branches, tags } = filters;
    if (branches.length + tags.length < stored.branches.length + stored.tags.length) { await this.filtering.set(git, filters); } // Some have been deleted.
    const shown = refs.list.filter(ref => (ref.kind === 'tag' ? shows.tags || tags.includes(ref.name) : ref.kind === 'remote' ? shows.remoteBranches || branches.includes(ref.name) : true));
    const tagged = shown.filter(ref => ref.kind === 'tag' && tags.includes(ref.name)).map(ref => ref.hash);
    const tips = branches.length ? shown.filter(ref => ref.kind !== 'tag' && branches.includes(ref.name)).map(ref => ref.hash) : tags.length ? tagged : shown.map(ref => ref.hash);
    if (status.head && (branches.length ? status.branch && branches.includes(status.branch) : !tags.length)) { tips.push(status.head); }
    // A file's graph goes back from what is checked out, unless branches or tags are chosen.
    if (file && !branches.length && !tags.length) { tips.length = 0; if (status.head) { tips.push(status.head); } }
    const collect = this.filtering.collector(git, filters, settings.order(), tips, branches.length && tags.length ? tagged : undefined);
    // Neither belongs to a commit's author, date, files or pull request, so a filter on those leaves both out.
    const changed = folder === undefined ? status.files : status.files.filter(f => inFolder(folder, f.path) || (f.oldPath !== undefined && inFolder(folder, f.oldPath)));
    // In a file's or folder's graph, a chosen branch or tag only keeps the row if it is the branch that is checked out.
    const here = branches.length ? Boolean(status.branch && branches.includes(status.branch)) : !tags.length;
    const changes = only ? (picksCommits(filters) || !here || (folder !== undefined && !shows.uncommittedChanges) ? 0 : file ? Number(now !== undefined) : changed.length)
      : shows.uncommittedChanges && !collect ? status.files.length : 0;

    // Git reports a change for every saved file. Nothing is redrawn unless what is on show would differ.
    const signature = JSON.stringify([git.root, status.head, status.branch, status.ahead, status.behind, changes, operation, stashes, shown, filters, only?.path, folder !== undefined, now, settings.order(), settings.relativeDates()]);
    if (signature === this.signature) { return; }
    this.signature = signature;
    const mine = ++this.generation;

    this.head = status.head;
    this.labels = label(shown, refs, status, remotes);
    const changesParent = only && collect && changes ? { hash: status.head && await lastChange(git, status.head, only.path) } : undefined;
    if (mine !== this.generation) { return; }
    this.history?.dispose();
    const history = this.history = new History(git, {
      order: settings.order(), tips, head: status.head, stashes, changes, limit: LIMIT,
      collect: collect ?? (file && (signal => this.fileCommits(git, file, signal))), changesParent, changesText: now && fileChanges(now),
    });
    const first = await history.slice(0, PAGE);
    if (mine !== this.generation) { return; }
    const gitHub = await lookupRepo(git) !== undefined;
    if (mine !== this.generation) { return; }
    this.post({
      type: 'reset', generation: mine, root: git.root, repository: path.basename(git.root), several: this.repositories.roots.length > 1,
      file: file?.path, folder, note: filters.pulls.length ? this.filtering.note : undefined, up: only && parentFolder(only.path), turn: this.turn, filters, gitHub, picked: picksCommits(filters), filtered: anyFilter(filters), status: this.summary(status), hasRemote: remotes.length > 0, operation, conflicts: status.files.filter(f => f.conflict).length,
      rows: first.map(row => this.dress(row)), total: history.rows.length, commits: history.commits, done: history.done,
    });
    await this.revealWanted();
    await history.slice(0, Infinity);
    if (mine === this.generation) { this.post({ type: 'total', generation: mine, total: history.rows.length, commits: history.commits, done: true, limit: history.capped ? LIMIT : 0 }); }
  }

  private async fileCommits(git: Git, file: Only, signal: AbortSignal): Promise<Pick<FileHistory, 'commits' | 'capped'>> {
    const { commits, names, capped } = await readFileHistory(git, file.path, LIMIT, signal);
    file.names = names;
    return { commits, capped };
  }

  private summary({ branch, head, upstream, ahead, behind }: Status): object {
    return { branch: branch ?? null, detached: !branch && Boolean(head), upstream: upstream ?? null, ahead, behind, text: upstream && (ahead || behind) ? `${plural(ahead, 'commit')} to push, ${plural(behind, 'commit')} to pull` : '' };
  }

  private dress(row: Row): object {
    return { ...row, when: row.date ? settings.date(row.date) : '', stamp: row.date ? stamp(row.date) : '', labels: this.labels.get(row.hash) ?? [], head: row.hash === this.head };
  }

  private async sendRows(from: number): Promise<void> {
    const { history, generation } = this, start = from - (from % PAGE);
    const rows = await history?.slice(start, start + PAGE);
    if (rows && generation === this.generation) { this.post({ type: 'rows', generation, from: start, rows: rows.map(row => this.dress(row)) }); }
  }

  private async revealWanted(): Promise<void> {
    const { wanted, history } = this;
    if (!wanted || !history || !this.ready) { return; }
    this.wanted = undefined;
    const row = await history.indexOf(wanted.hash);
    if (row >= 0) { this.post({ type: 'reveal', row, hash: wanted.hash, details: wanted.details }); return; }
    if (wanted.quiet) { return; }
    const { git, only } = this, filtered = git && anyFilter(this.filtering.get(git));
    const answer = await vscode.window.showInformationMessage(
      filtered ? 'The filters hide that commit.' : only ? `That commit isn't in the graph of ${only.path}${only.folder ? '/' : ''}.` : "That commit isn't in the graph. It may be older than the graph goes back, or on no branch.",
      ...(filtered ? ['Clear Filters'] : only ? ['Show Whole Repository'] : []));
    if (!answer || git !== this.git) { return; }
    if (answer === 'Show Whole Repository') { await this.open(git, wanted); return; }
    this.wanted = wanted;
    this.generation++;
    this.signature = '';
    await this.filtering.set(git!, NO_FILTERS);
    await this.refresh();
  }

  /** Marks a commit, so that the next one selected is compared with it. */
  mark(hash: string): void { this.post({ type: 'mark', hash }); }

  dispose(): void {
    this.panel?.dispose();
    this.subscriptions.forEach(d => d.dispose());
  }
}

/** The file in the editor group that was last used, whatever kind of editor shows it. */
function inFront(): vscode.Uri | undefined {
  const input = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
  const uri = input instanceof vscode.TabInputText || input instanceof vscode.TabInputCustom || input instanceof vscode.TabInputNotebook ? input.uri
    : input instanceof vscode.TabInputTextDiff || input instanceof vscode.TabInputNotebookDiff ? input.modified : undefined;
  return uri?.scheme === 'file' ? uri : undefined;
}

const fileChanges = (now: Now): string => (now === 'unsaved' ? 'Unsaved edits to this file' : now === 'changed' ? 'Uncommitted changes to this file' : NOW[now]);

function label(shown: Ref[], refs: Refs, status: Status, remotes: string[]): Map<string, Label[]> {
  const labels = new Map<string, Label[]>();
  const replaceable = (name: string | undefined): boolean => {
    const parts = name === undefined ? undefined : splitRemote(name, remotes);
    return parts !== undefined && isDefaultBranch(refs, parts.remote, parts.branch) === false;
  };
  for (const { kind, name, hash, upstream } of shown) {
    const entry = { kind, name, current: kind === 'branch' && name === status.branch, replaceable: kind === 'remote' ? replaceable(name) : kind === 'branch' && replaceable(upstream) };
    labels.set(hash, [...(labels.get(hash) ?? []), entry]);
  }
  for (const list of labels.values()) { list.sort((a, b) => Number(b.current) - Number(a.current)); }
  return labels;
}
