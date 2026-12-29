// Gathers what the details pane shows, and acts on clicks in it. Used by the graph and by the window beside the code.

import * as vscode from 'vscode';
import { changedFiles, CommitDetails, FileChange, readCommit, WORKING_TREE } from '../git/details';
import { readRefs, Ref } from '../git/refs';
import { Cancelled, Git } from '../git/run';
import { readStatus } from '../git/status';
import { commitUrl, findGitHubRepo, GitHubRepo, pullRequestNumber, pullRequestUrl } from '../github/pullRequest';
import { CHANGES } from '../graph/history';
import { inFolder } from '../graph/scope';
import { stamp } from '../text';
import { LookupResult, lookUp } from './gitHub';
import { DetailsMessage } from './messages';
import { openDiff, revisionUri, versionName } from './revisions';
import { settings } from './settings';

const MAX_FILES = 2000;

export interface DetailsView {
  kind: 'commit' | 'changes' | 'comparison';
  title: string;
  commit?: CommitDetails;
  /** When it was written and committed, in words. */
  written?: string;
  committed?: string;
  refs: Pick<Ref, 'kind' | 'name'>[];
  files: FileChange[];
  /** Files left out because there are too many. */
  moreFiles: number;
  /** What the files are compared with, in words. */
  against: string;
  pullRequest?: number;
  /** Links to github.com make sense. */
  gitHub: boolean;
  /** The graph is of one file or folder: the file's names, or the folder. Those files are marked in the list and come first. */
  names?: string[];
  folder?: string;
}

/** What the graph is of, when that isn't the whole repository. */
export type Only = { names: string[]; folder?: undefined } | { folder: string; names?: undefined };

const isOnly = (only: Only | undefined, file: string): boolean => (only?.folder !== undefined ? inFolder(only.folder, file) : Boolean(only?.names.includes(file)));

export type DetailsPost = { type: 'details'; view: DetailsView } | { type: 'pull'; result?: LookupResult | { state: 'loading' } } | { type: 'detailsFailed'; message: string };

export class Details {
  private stop = new AbortController();
  private shown?: { git: Git; view: DetailsView; from?: string; to: string; repo?: GitHubRepo };

  constructor(private readonly post: (message: DetailsPost) => void, private readonly showHistory: (uri: vscode.Uri) => void) {}

  /** Shows a commit, or what changed from `against` to `hash`. Either can be CHANGES. `only` is what the graph is of, if not everything. */
  async show(git: Git, hash: string, against?: string, only?: Only): Promise<void> {
    this.cancel();
    const { signal } = this.stop;
    try {
      const shown = await (against ? this.comparison(git, against, hash, signal, only) : hash === CHANGES ? this.changes(git, signal, only) : this.commit(git, hash, signal, only));
      if (signal.aborted) { return; }
      Object.assign(shown.view, only);
      this.shown = shown;
      this.post({ type: 'details', view: shown.view });
      if (shown.view.kind === 'commit') { await this.pull(false); }
    } catch (error) {
      if (!signal.aborted && !(error instanceof Cancelled)) { this.post({ type: 'detailsFailed', message: (error as Error).message }); }
    }
  }

  cancel(): void {
    this.stop.abort();
    this.stop = new AbortController();
    this.shown = undefined;
  }

  private async commit(git: Git, hash: string, signal: AbortSignal, only?: Only): Promise<NonNullable<Details['shown']>> {
    const [commit, { list }, repo] = await Promise.all([readCommit(git, hash, signal), readRefs(git, signal), findGitHubRepo(git)]);
    const [parent] = commit.parents, files = await changedFiles(git, parent, hash, signal);
    const [subject] = commit.message.split('\n');
    return {
      git, from: parent, to: hash, repo,
      view: {
        kind: 'commit', title: subject || '(no message)', commit, written: inWords(commit.date), committed: inWords(commit.committed), refs: list.filter(ref => ref.hash === hash).map(({ kind, name }) => ({ kind, name })),
        ...cap(files, only), against: commit.parents.length > 1 ? `its first parent, ${versionName(parent)}` : '',
        pullRequest: pullRequestNumber(subject), gitHub: Boolean(repo),
      },
    };
  }

  private async changes(git: Git, signal: AbortSignal, only?: Only): Promise<NonNullable<Details['shown']>> {
    const { head, files } = await readStatus(git, signal);
    const changed: FileChange[] = head ? await changedFiles(git, head, WORKING_TREE, signal) : files.map(f => ({ status: 'A', path: f.path, untracked: f.untracked }));
    const conflicts = new Set(files.filter(f => f.conflict).map(f => f.path));
    let marked = changed.map(f => (conflicts.has(f.path) ? { ...f, status: 'U' } : f));
    const names = only?.names;
    if (names) {
      marked = marked.filter(f => f.path === names[0]);
      if (!marked.length) { marked = [{ status: 'M', path: names[0] }]; } // Its only changes are unsaved, so Git can't see them.
    } else if (only) {
      marked = marked.filter(f => isOnly(only, f.path) || (f.oldPath !== undefined && isOnly(only, f.oldPath)));
    }
    const title = names ? 'Uncommitted changes to this file' : only ? 'Uncommitted changes in this folder' : 'Uncommitted changes';
    return { git, from: head, to: WORKING_TREE, view: { kind: 'changes', title, refs: [], ...cap(marked), against: 'the last commit', gitHub: false } };
  }

  private async comparison(git: Git, from: string, to: string, signal: AbortSignal, only?: Only): Promise<NonNullable<Details['shown']>> {
    const [left, right] = [from, to].map(version => (version === CHANGES ? WORKING_TREE : version));
    return {
      git, from: left, to: right,
      view: { kind: 'comparison', title: `${versionName(left)} → ${versionName(right)}`, refs: [], ...cap(await changedFiles(git, left, right, signal), only), against: versionName(left), gitHub: false },
    };
  }

  private async pull(ask: boolean): Promise<void> {
    const { shown } = this, { signal } = this.stop;
    if (!shown?.view.commit) { return; }
    if (ask) { this.post({ type: 'pull', result: { state: 'loading' } }); }
    const result = await lookUp(shown.git, shown.view.commit.hash, shown.view.pullRequest, ask, signal);
    if (!signal.aborted) { this.post({ type: 'pull', result }); }
  }

  async act(message: DetailsMessage): Promise<void> {
    if (!this.shown) { return; }
    const { git, view, from, to, repo } = this.shown, { commit } = view;
    if (message.type === 'link') {
      if (message.link === 'hash' && commit) { await copy(commit.hash); }
      if (message.link === 'message' && commit) { await copy(commit.message); }
      if (message.link === 'commit' && commit && repo) { await vscode.env.openExternal(vscode.Uri.parse(commitUrl(repo, commit.hash))); }
      if (message.link === 'pull' && view.pullRequest && repo) { await vscode.env.openExternal(vscode.Uri.parse(pullRequestUrl(repo, view.pullRequest))); }
      if (message.link === 'lookup') { await this.pull(true); }
      return;
    }
    const file = view.files.find(f => f.path === message.path);
    if (!file) { return; }
    const now = revisionUri(git.root, WORKING_TREE, file.path);
    if (message.action === 'copy') { await copy(file.path); }
    if (message.action === 'history') { this.showHistory(now); }
    if (message.action === 'open') {
      const exists = await vscode.workspace.fs.stat(now).then(() => true, () => false);
      if (!exists) { void vscode.window.showInformationMessage(`${file.path} no longer exists under that name.`); return; }
      await vscode.commands.executeCommand('vscode.open', now, { viewColumn: vscode.ViewColumn.Active });
    }
    if (message.action === 'diff') {
      await openDiff(git.root, { version: file.status === 'A' ? undefined : from, path: file.oldPath ?? file.path }, { version: file.status === 'D' ? undefined : to, path: file.path }, { preview: true });
    }
  }
}

const inWords = (date: number): string => (settings.relativeDates() ? `${settings.date(date)} (${stamp(date)})` : stamp(date));

function cap(files: FileChange[], only?: Only): Pick<DetailsView, 'files' | 'moreFiles'> {
  const first = files.filter(f => isOnly(only, f.path)), rest = files.filter(f => !isOnly(only, f.path));
  return { files: [...first, ...rest].slice(0, MAX_FILES), moreFiles: Math.max(0, files.length - MAX_FILES) };
}

async function copy(text: string): Promise<void> {
  await vscode.env.clipboard.writeText(text);
  vscode.window.setStatusBarMessage('Copied.', 2000);
}
