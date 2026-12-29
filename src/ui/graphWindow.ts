// The graph window: reads the repository, sends the page the rows it can see, and keeps it up to date.

import * as path from 'node:path';
import * as vscode from 'vscode';
import { isDefaultBranch } from '../actions/remotes';
import { readRefs, readRemotes, readStashes, Ref, Refs, splitRemote } from '../git/refs';
import { Cancelled, Git } from '../git/run';
import { readOperation, readStatus, Status } from '../git/status';
import { History, Row } from '../graph/history';
import { plural, stamp } from '../text';
import { Details } from './details';
import { GraphMessage, parseGraphMessage } from './messages';
import { Repositories } from './repositories';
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
  /** Shown once the page and the history are ready. */
  private wanted?: { hash: string; details: boolean };
  private ready = false;
  private readonly details: Details;
  private readonly subscriptions: vscode.Disposable[];

  constructor(
    private readonly extension: vscode.Uri, private readonly repositories: Repositories, private readonly memory: vscode.Memento,
    showHistory: (uri: vscode.Uri) => void,
  ) {
    this.details = new Details(message => this.post(message), showHistory);
    this.subscriptions = [
      repositories.onDidChange(root => { if (!root || root === this.git?.root) { this.refreshSoon(); } }),
      repositories.onDidChangeFiles(root => { if (root === this.git?.root) { this.refreshSoon(); } }),
      onSettingsChange(() => { this.signature = ''; this.refreshSoon(); }),
    ];
  }

  /** The repository on show, for commands started from the page. */
  get current(): Git | undefined { return this.panel?.active ? this.git : undefined; }

  async open(git?: Git, hash?: string, details = true): Promise<void> {
    const chosen = git ?? this.git ?? await this.repositories.choose();
    if (!chosen) { return; }
    const moved = chosen !== this.git;
    this.git = chosen;
    if (hash) { this.wanted = { hash, details }; }
    if (!this.panel) { this.create(); return; }
    this.panel.reveal();
    if (moved) { this.signature = ''; await this.refresh(); } else { await this.revealWanted(); }
  }

  private create(): void {
    const panel = this.panel = openPage(this.extension, 'ggraph.graph', {
      id: 'graph-app', title: 'G Graph', scripts: ['common.js', 'lanes.js', 'details.js', 'graph.js'], styles: ['common.css', 'details.css', 'graph.css'],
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

  private async receive(message: GraphMessage): Promise<void> {
    const { git, history } = this;
    switch (message.type) {
      case 'ready': this.ready = true; this.signature = ''; return this.refresh();
      case 'refresh': this.signature = ''; return this.refresh();
      case 'pickRepository': { const chosen = await this.repositories.choose(true); if (chosen) { await this.open(chosen); } return; }
      case 'pickBranches': return this.pickBranches();
      case 'rows': return this.sendRows(message.from);
      case 'search': {
        const generation = this.generation, found = await history?.search(message.text);
        if (generation === this.generation) { this.post({ type: 'found', text: message.text, rows: found ?? [] }); }
        return;
      }
      case 'show': {
        if (!git || !history) { return; }
        if (message.against === undefined) { return this.details.show(git, message.hash); }
        // The newer row is higher up, and is what the older one became.
        const [a, b] = [message.against, message.hash], older = await history.indexOf(a) >= await history.indexOf(b) ? a : b;
        return this.details.show(git, older === a ? b : a, older);
      }
      case 'reveal': this.wanted = { hash: message.hash, details: true }; return this.revealWanted();
      case 'locate': this.post({ type: 'located', hash: message.hash, row: await history?.indexOf(message.hash) ?? -1 }); return;
      case 'closeDetails': this.details.cancel(); return;
      case 'command': await vscode.commands.executeCommand(`ggraph.${message.command}`, { root: git?.root }); return;
      default: return this.details.act(message);
    }
  }

  private filterKey(): string { return `branches:${this.git?.root}`; }
  /** The branches to show. Empty means all. */
  private filter(): string[] { return this.memory.get<string[]>(this.filterKey(), []); }

  private async pickBranches(): Promise<void> {
    const { git } = this;
    if (!git) { return; }
    const { list } = await readRefs(git), picked = new Set(this.filter());
    const items = list.filter(ref => ref.kind !== 'tag').map(ref => ({ label: ref.name, description: ref.kind === 'remote' ? 'remote' : undefined, picked: picked.has(ref.name) }));
    const chosen = await vscode.window.showQuickPick(items, { canPickMany: true, title: 'Branches to Show', placeHolder: 'Tick one or more, or none to show them all' });
    if (!chosen) { return; }
    await this.memory.update(this.filterKey(), chosen.map(item => item.label));
    this.signature = '';
    await this.refresh();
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
    const known = new Set(refs.list.map(ref => ref.name)), filter = this.filter().filter(name => known.has(name));
    const shown = refs.list.filter(ref => (ref.kind === 'tag' ? shows.tags : ref.kind === 'remote' ? shows.remoteBranches || filter.includes(ref.name) : true));
    const included = (ref: Ref): boolean => (filter.length ? ref.kind !== 'tag' && filter.includes(ref.name) : true);
    const tips = shown.filter(included).map(ref => ref.hash);
    if (status.head && (!filter.length || (status.branch && filter.includes(status.branch)))) { tips.push(status.head); }
    const changes = shows.uncommittedChanges ? status.files.length : 0;

    // Git reports a change for every saved file. Nothing is redrawn unless what is on show would differ.
    const signature = JSON.stringify([git.root, status.head, status.branch, status.ahead, status.behind, changes, operation, stashes, shown, filter, settings.order(), settings.relativeDates()]);
    if (signature === this.signature) { return; }
    this.signature = signature;
    const mine = ++this.generation;

    this.head = status.head;
    this.labels = label(shown, refs, status, remotes);
    this.history?.dispose();
    const history = this.history = new History(git, { order: settings.order(), tips, head: status.head, stashes, changes, limit: LIMIT });
    const first = await history.slice(0, PAGE);
    if (mine !== this.generation) { return; }
    this.post({
      type: 'reset', generation: mine, root: git.root, repository: path.basename(git.root), several: this.repositories.roots.length > 1,
      filter, status: this.summary(status), hasRemote: remotes.length > 0, operation, conflicts: status.files.filter(f => f.conflict).length,
      rows: first.map(row => this.dress(row)), total: history.rows.length, commits: history.commits, done: history.done,
    });
    await this.revealWanted();
    await history.slice(0, Infinity);
    if (mine === this.generation) { this.post({ type: 'total', generation: mine, total: history.rows.length, commits: history.commits, done: true, limit: history.capped ? LIMIT : 0 }); }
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
    const filtered = this.filter().length > 0;
    const answer = await vscode.window.showInformationMessage(
      filtered ? "That commit isn't on the branches you are showing." : "That commit isn't in the graph. It may be older than the graph goes back, or on no branch.",
      ...(filtered ? ['Show All Branches'] : []));
    if (answer) {
      await this.memory.update(this.filterKey(), []);
      this.wanted = wanted;
      this.signature = '';
      await this.refresh();
    }
  }

  /** Marks a commit, so that the next one selected is compared with it. */
  mark(hash: string): void { this.post({ type: 'mark', hash }); }

  dispose(): void {
    this.panel?.dispose();
    this.subscriptions.forEach(d => d.dispose());
  }
}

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
