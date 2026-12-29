// The filters of the graph window: remembers them, lists what there is to choose from, and finds the commits they keep.
// The graph of a file or folder has filters of its own, which start empty and are never remembered.

import * as vscode from 'vscode';
import { readFileHistory } from '../git/fileHistory';
import { Commit, Order, present, readChanged, readLog, readNames } from '../git/log';
import { readRefs, Ref, Refs } from '../git/refs';
import { isRepoPath } from '../git/names';
import { Git } from '../git/run';
import { Labels, Listed } from '../github/lookup';
import { anyFilter, applyFilters, Filters, NO_FILTERS, parseFilters, picksCommits, pullCommits, pullOwn, pullsTouching, reachable, reaching, summarise, withFolders } from '../graph/filters';
import { inFolder } from '../graph/scope';
import { plural } from '../text';
import { lookUpLabels, LabelsResult } from './gitHub';
import { settings } from './settings';

export type FilterName = Exclude<keyof Filters, 'dates'>;

/** Something to tick in a filter's list. */
export interface Choice { value: string | number; label: string; detail?: string; /** The heading it goes under. */ group?: string }
export interface Choices { list: Choice[]; /** How many more there are. */ more: number; note?: string; /** The page offers a button for this. */ offer?: 'signIn' | 'again' }

interface Log { commits: Commit[]; capped: boolean }

/** The file or folder that a graph is of. `names` are all the names that a file has had. */
export interface Only { path: string; folder: boolean; names: string[] }

const MOST = 200;
const GROUPS = [['open', 'Open pull requests'], ['draft', 'Pull requests in draft'], ['merged', 'Merged pull requests'], ['closed', 'Closed pull requests']] as const;

/** Where a pull request was aimed, here and on the remote. Without a name, the remote's default branch, or main or master. */
function baseTips({ list, defaults }: Refs, name: string | undefined): string[] {
  // A branch that has since been deleted falls back to the default, so that "not on the base" never means everything.
  const wanted = [...(name ? [name] : []), ...defaults.values(), 'main', 'master'];
  for (const branch of wanted) {
    const found = list.filter(ref => (ref.kind === 'branch' && ref.name === branch) || (ref.kind === 'remote' && ref.name.endsWith(`/${branch}`) && defaults.has(ref.name.slice(0, -branch.length - 1))));
    const any = found.length ? found : list.filter(ref => ref.kind === 'remote' && ref.name.endsWith(`/${branch}`));
    if (any.length) { return any.map(ref => ref.hash); }
  }
  return [];
}
/** What the repository's main branch is called. */
const mainBranch = ({ list, defaults }: Refs): string => [...defaults.values()][0] ?? (list.some(ref => ref.kind !== 'tag' && /(^|\/)master$/.test(ref.name)) && !list.some(ref => ref.kind !== 'tag' && /(^|\/)main$/.test(ref.name)) ? 'master' : 'main');

function ownCommits(commits: Commit[], pulls: { listed: Listed; base: string[] }[]): string[] {
  const places = new Map(commits.map((commit, i) => [commit.hash, i]));
  return pulls.flatMap(({ listed, base }) => pullOwn(commits, places, listed, reachable(commits, base)));
}
const LIMIT = 100_000;

export class Filtering {
  /** The two newest readings, because a filter on branches starts from other commits than the lists do. */
  private readonly logs = new Map<string, Promise<Log>>();
  private changed?: { key: string; commits: Promise<Set<string>> };
  private files?: { head: string; list: Promise<string[]> };
  /** Labels are not remembered, because they are only known after asking GitHub. */
  private labels?: { root: string; labels: Labels; picked: string[] };
  /** GitHub is asked once, however much is typed meanwhile, and not again after a failure until the user says so. */
  private asking?: { root: string; answer: Promise<LabelsResult | undefined> };
  private failure?: { root: string; message: string };

  /** Set while the graph is of one file or folder. */
  private scope?: { only: Only; filters: Filters };
  private holding?: { key: string; commits: Promise<Set<string>> };

  /** What the graph says about the pull requests that are ticked. */
  note?: string;

  constructor(private readonly memory: vscode.Memento) {}

  /** Says what the graph is now of. Nothing that was ticked for another file or folder comes along. */
  enter(only: Only | undefined): void { this.scope = only && { only, filters: NO_FILTERS }; }

  private key(git: Git): string { return `filters:${git.root}`; }

  get(git: Git): Filters {
    if (this.scope) { return this.scope.filters; }
    return { ...parseFilters(this.memory.get(this.key(git))), labels: this.labels?.root === git.root ? this.labels.picked : [] };
  }

  async set(git: Git, filters: Filters): Promise<void> {
    if (this.scope) {
      const known = this.labels?.root === git.root ? this.labels.labels.byName : undefined;
      this.scope.filters = { ...filters, labels: filters.labels.filter(name => known?.has(name)), ...(this.scope.only.folder ? {} : { paths: [] }) };
      return;
    }
    if (this.labels?.root === git.root) { this.labels.picked = filters.labels.filter(name => this.labels!.labels.byName.has(name)); }
    await this.memory.update(this.key(git), { ...filters, labels: [] });
  }

  forgetLabels(): void {
    this.labels = this.asking = this.failure = undefined;
    if (this.scope) { this.scope.filters = { ...this.scope.filters, labels: [] }; }
  }

  /** The commits of the file or folder, going back from `tips`. */
  private held(git: Git, only: Only, tips: string[]): Promise<Set<string>> {
    const key = JSON.stringify([git.root, only.folder, only.path, [...new Set(tips)].sort()]);
    if (this.holding?.key !== key) {
      const commits = only.folder ? readChanged(git, tips, [only.path])
        : tips.length ? readFileHistory(git, only.path, LIMIT, undefined, tips).then(history => new Set(history.commits.map(commit => commit.hash))) : Promise.resolve(new Set<string>());
      const mine = this.holding = { key, commits };
      commits.catch(() => { if (this.holding === mine) { this.holding = undefined; } });
    }
    return this.holding.commits;
  }

  private log(git: Git, order: Order, tips: string[]): Promise<Log> {
    const key = JSON.stringify([git.root, order, [...new Set(tips)].sort()]);
    let log = this.logs.get(key);
    this.logs.delete(key);
    if (!log) {
      const commits: Commit[] = [];
      log = readLog(git, tips, { order, limit: LIMIT }, commit => commits.push(commit)).then(() => ({ commits, capped: commits.length >= LIMIT }));
      log.catch(() => this.logs.delete(key));
    }
    this.logs.set(key, log);
    if (this.logs.size > 2) { this.logs.delete(this.logs.keys().next().value!); }
    return log;
  }

  /** How to find the commits, or undefined when Git can walk back from `tips` and none is left out. */
  collector(git: Git, filters: Filters, order: Order, tips: string[], tagged: string[] | undefined): ((signal: AbortSignal) => Promise<Log>) | undefined {
    const only = this.scope?.only;
    this.note = undefined;
    // A file's graph without filters is read by following the file, which is left to the caller.
    if (only ? !only.folder && !anyFilter(filters) : !picksCommits(filters) && !tagged) { return undefined; }
    const { labels } = this;
    return async signal => {
      const picked = filters.pulls.length ? await this.picked(git, filters.pulls) : undefined, from = picked ? [...tips, ...picked.tips] : [...tips];
      const with_ = filters.labels.flatMap(name => labels?.labels.byName.get(name) ?? []);
      const open = await this.unmerged(git, with_.flatMap(label => [...label.pulls]));
      from.push(...open.tips);
      const [{ commits, capped }, paths, held] = await Promise.all([this.log(git, order, from), filters.paths.length ? this.changes(git, from, filters.paths) : undefined, only && this.held(git, only, from)]);
      if (signal.aborted) { return { commits: [], capped }; }
      const changed = held && paths ? new Set([...paths].filter(hash => held.has(hash))) : held ?? paths;
      // Labels read further than the chosen branches and tags, which must still narrow the answer.
      const reach = filters.labels.length && filters.pulls.length !== 1 && (filters.branches.length || filters.tags.length) ? reachable(commits, tips) : undefined;
      const inReach = reach ? commits.filter(commit => reach.has(commit.hash)) : commits;
      const labelled = filters.labels.length ? { pulls: new Set(with_.flatMap(l => [...l.pulls])), commits: new Set(with_.flatMap(l => [...l.commits])), own: new Set(ownCommits(inReach, open.pulls)) } : undefined;
      if (!picked) { return { commits: applyFilters(inReach, filters, { changed, tagged, labelled }), capped }; }
      const places = new Map(commits.map((commit, i) => [commit.hash, i])), theirs = new Set<string>(), context = new Set<string>(), missing: number[] = [], unknown: number[] = [];
      for (const { number, listed, base, main } of picked.pulls) {
        const before = reachable(commits, base), own = [...pullCommits(commits, new Set([number])), ...(listed ? pullOwn(commits, places, listed, before) : [])];
        own.forEach(hash => theirs.add(hash));
        // A branch with nothing of its own, because it is already in the base, is not the same as one not fetched.
        const last = listed?.state === 'merged' ? listed.merge : listed?.head;
        // Without GitHub's list, such as just after a reload, nothing says whether it has been fetched.
        if (!own.length && !listed) { unknown.push(number); }
        else if (!own.length && !(last !== undefined && places.has(last))) { missing.push(number); }
        // One on its own is shown with main or master, and with the branch it was aimed at if that is another one.
        if (filters.pulls.length === 1) { [...before, ...reachable(commits, main)].forEach(hash => context.add(hash)); }
      }
      // With two or more, a chosen branch or tag still narrows them. One on its own is always shown with its base.
      const chosen = filters.pulls.length > 1 && (filters.branches.length || filters.tags.length) ? reachable(commits, tips) : undefined;
      const kept = applyFilters(inReach, filters,{ changed, tagged, labelled, pulls: new Set(chosen ? [...theirs].filter(hash => chosen.has(hash)) : [...theirs, ...context]) });
      const one = filters.pulls.length === 1 ? filters.pulls[0] : undefined;
      this.note = unknown.length ? `No commit message names pull request ${unknown.map(n => `#${n}`).join(', ')}, and GitHub's list hasn't been read.${settings.gitHubLookup() ? ' Open Pull requests to read it.' : ''}`
        : missing.length ? `The commits of pull request ${missing.map(n => `#${n}`).join(', ')} haven't been fetched.`
        : one !== undefined ? `The commits of pull request #${one} are marked. The rest are on ${picked.pulls[0].aimed}.` : undefined;
      return { commits: one === undefined ? kept : kept.map(commit => (theirs.has(commit.hash) ? { ...commit, pull: one } : commit)), capped };
    };
  }

  /** What is known of the ticked pull requests, and what else to go back from to show them. */
  private async picked(git: Git, numbers: number[]): Promise<{ tips: string[]; pulls: { number: number; listed?: Listed; base: string[]; main: string[]; aimed: string }[] }> {
    const refs = await readRefs(git), known = this.labels?.root === git.root ? this.labels.labels.pulls : undefined;
    const main = baseTips(refs, undefined), mainName = mainBranch(refs);
    const pulls = numbers.map(number => {
      const listed = known?.get(number), base = baseTips(refs, listed?.base);
      const other = listed?.base && listed.base !== mainName && base.join() !== main.join();
      return { number, listed, base, main, aimed: other ? `${mainName} and on ${listed.base}, the branch it was aimed at` : listed ? 'the branch it was aimed at' : mainName };
    });
    const here = await present(git, pulls.flatMap(({ listed }) => [listed?.head, listed?.merge].filter((hash): hash is string => hash !== undefined)));
    const wanted = pulls.flatMap(({ listed }) => { const hash = listed?.state === 'merged' ? listed.merge : listed?.head; return hash && here.has(hash) ? [hash] : []; });
    return { tips: [...wanted, ...(numbers.length === 1 ? main : []), ...(numbers.length === 1 || wanted.length ? pulls.flatMap(pull => pull.base) : [])], pulls };
  }

  /** Of some pull requests, those not merged whose last commit is here. Their commits are found from it, as for the Pull requests filter. */
  private async unmerged(git: Git, numbers: number[]): Promise<{ tips: string[]; pulls: { listed: Listed; base: string[] }[] }> {
    const known = this.labels?.root === git.root ? this.labels.labels.pulls : undefined;
    const open = [...new Set(numbers)].flatMap(number => { const listed = known?.get(number); return listed && listed.state !== 'merged' && listed.head ? [listed] : []; });
    if (!open.length) { return { tips: [], pulls: [] }; }
    const refs = await readRefs(git), here = await present(git, open.map(listed => listed.head!));
    const pulls = open.filter(listed => here.has(listed.head!)).map(listed => ({ listed, base: baseTips(refs, listed.base) }));
    return { tips: pulls.flatMap(({ listed, base }) => [listed.head!, ...base]), pulls };
  }

  private changes(git: Git, tips: string[], paths: string[]): Promise<Set<string>> {
    const key = JSON.stringify([git.root, tips, paths]);
    if (this.changed?.key !== key) {
      const mine = this.changed = { key, commits: readChanged(git, tips, paths) };
      mine.commits.catch(() => { if (this.changed === mine) { this.changed = undefined; } });
    }
    return this.changed.commits;
  }

  /** What can be ticked in one filter, of what contains `text`. What is ticked already comes first. */
  /** Whether GitHub's list of pull requests has been read for this repository. */
  hasList(git: Git): boolean { return this.labels?.root === git.root; }

  async choices(git: Git, name: FilterName, text: string, refs: Ref[], order: Order, ask: boolean): Promise<Choices> {
    const only = this.scope?.only, all: Omit<Choices, 'more'> = only ? await this.within(git, only, name, refs, order, ask) : await this.all(git, name, refs, order, ask), { list, offer } = all, picked = new Set<string | number>(this.get(git)[name]);
    const typed = name === 'paths' ? withoutRoot(git.root, text.trim()) : '', wanted = (typed || text.trim()).toLowerCase(), exact = name === 'pulls' && wanted.startsWith('#');
    const known = new Set(list.map(choice => choice.value));
    const lost = [...picked].filter(value => !known.has(value)).map((value): Choice => ({ value, label: name === 'pulls' ? `#${value}` : String(value) }));
    const found = [...lost, ...list].filter(({ label, detail }) => (exact ? label.startsWith(wanted) : label.toLowerCase().includes(wanted) || (name === 'pulls' && detail?.toLowerCase().includes(wanted))));
    // Pull requests stay under their headings, and all of them can be scrolled to.
    const sorted = name === 'pulls' ? found : [...found.filter(choice => picked.has(choice.value)), ...found.filter(choice => !picked.has(choice.value))];
    const shown = sorted.slice(0, name === 'pulls' ? undefined : MOST), more = sorted.length - shown.length;
    // A file that is gone can still have a history, so any path inside the repository will do.
    if (typed && !isRepoPath(typed)) { return { list: shown, more, note: 'A path has to be inside the repository.' }; }
    if (typed && only?.folder && !inFolder(only.path, typed)) { return { list: shown, more, note: 'A path has to be inside this folder.' }; }
    if (typed && !known.has(typed) && !known.has(`${typed}/`) && !picked.has(typed)) { shown.push({ value: typed, label: typed, detail: 'use this path' }); }
    return { list: shown, more, note: all.note, offer };
  }

  /** The pull requests under their states, from the list that labels are read from. Without that list, from commit messages. */
  private async pullChoices(git: Git, order: Order, ask: boolean, tips: string[], only: Only | undefined): Promise<Omit<Choices, 'more'>> {
    const on = settings.gitHubLookup();
    const found = on ? await this.labelChoices(git, ask) : undefined, known = on && this.labels?.root === git.root ? this.labels.labels : undefined;
    const base = baseTips(await readRefs(git), undefined), here = known ? await present(git, [...known.pulls.values()].flatMap(pull => (pull.head && pull.state !== 'merged' ? [pull.head] : []))) : new Set<string>();
    const from = [...tips, ...here];
    // The base is read too, so that a pull request's own commits end where it begins.
    const [{ commits, capped }, held] = await Promise.all([this.log(git, order, [...from, ...base]), only && this.held(git, only, from)]);
    const touching = held && pullsTouching(commits, held), named = summarise(commits).pulls;
    if (!known) {
      const note = !on ? 'Turn on the setting ggraph.github.lookup to separate open, draft and merged pull requests.' : found?.offer === 'signIn' ? 'Sign in to GitHub to separate open, draft and merged pull requests.' : found?.note;
      return {
        list: named.filter(pull => !touching || touching.has(pull.number)).map(pull => ({ value: pull.number, label: `#${pull.number}`, detail: pull.subject })),
        note: [capped ? `From the newest ${plural(LIMIT, 'commit')}.` : 'Pull requests that a commit message names.', note].filter(Boolean).join(' '), offer: found?.offer,
      };
    }
    const places = new Map(commits.map((commit, i) => [commit.hash, i])), before = reachable(commits, base);
    const wanted = [...known.pulls].filter(([number, pull]) => !held || touching!.has(number) || pullOwn(commits, places, pull, before).some(hash => held.has(hash))).sort((a, b) => b[0] - a[0]);
    return {
      list: GROUPS.flatMap(([state, group]) => wanted.filter(([, pull]) => pull.state === state).map(([number, pull]) => ({ value: number, label: `#${number}`, detail: pull.title, group }))),
      note: known.problem ? `${known.problem.message} Only the newest ${known.read.toLocaleString('en')} pull requests were read.` : known.more ? `Only the newest ${known.read.toLocaleString('en')} pull requests were read.` : undefined,
      offer: known.problem ? 'again' : undefined,
    };
  }

  private async all(git: Git, name: FilterName, refs: Ref[], order: Order, ask: boolean): Promise<Omit<Choices, 'more'>> {
    if (name === 'pulls') { return this.pullChoices(git, order, ask, refs.map(ref => ref.hash), undefined); }
    if (name === 'branches') { return { list: refs.filter(ref => ref.kind !== 'tag').map(ref => ({ value: ref.name, label: ref.name, detail: ref.kind === 'remote' ? 'remote' : undefined })) }; }
    if (name === 'tags') { return { list: refs.filter(ref => ref.kind === 'tag').map(ref => ({ value: ref.name, label: ref.name })).sort((a, b) => b.label.localeCompare(a.label, 'en', { numeric: true })) }; }
    if (name === 'paths') { return { list: withFolders(await this.fileNames(git)).map(path => ({ value: path, label: path, detail: path.endsWith('/') ? 'folder' : undefined })) }; }
    if (name === 'labels') { return this.labelChoices(git, ask); }
    const { commits, capped } = await this.log(git, order, refs.map(ref => ref.hash)), { users } = summarise(commits);
    const note = capped ? `From the newest ${plural(LIMIT, 'commit')}.` : undefined;
    return { list: users.map(user => ({ value: user.name, label: user.name, detail: plural(user.commits, 'commit') })), note };
  }

  /** Like `all`, but only with what occurs in the commits of the file or folder. */
  private async within(git: Git, only: Only, name: FilterName, refs: Ref[], order: Order, ask: boolean): Promise<Omit<Choices, 'more'>> {
    const head = (await git.read(['rev-parse', '--verify', '--quiet', 'HEAD'], { allow: [1] })).trim();
    const every = [...refs.map(ref => ref.hash), ...(head ? [head] : [])];
    if (name === 'branches' || name === 'tags') {
      // Those whose history has a change to it, on any branch.
      const [{ commits }, changed] = await Promise.all([this.log(git, order, every), readChanged(git, every, only.folder ? [only.path] : only.names)]);
      const reach = reaching(commits, changed);
      return this.all(git, name, refs.filter(ref => reach.has(ref.hash)), order, ask);
    }
    const { branches, tags } = this.get(git);
    const chosen = refs.filter(ref => (ref.kind === 'tag' ? tags : branches).includes(ref.name)).map(ref => ref.hash);
    // What the graph goes back from when no branch or tag narrows it: a file's from what is checked out, a folder's from everywhere.
    const tips = chosen.length ? chosen : only.folder ? every : head ? [head] : [];
    if (name === 'paths') {
      const folders = withFolders(await readNames(git, tips, only.path));
      return { list: folders.filter(path => inFolder(only.path, path) && path !== `${only.path}/`).map(path => ({ value: path, label: path, detail: path.endsWith('/') ? 'folder' : undefined })) };
    }
    if (name === 'pulls') { return this.pullChoices(git, order, ask, tips, only); }
    if (name === 'labels') { return this.labelsWithin(git, only, order, ask, tips); }
    const [{ commits }, held] = await Promise.all([this.log(git, order, tips), this.held(git, only, tips)]);
    const { users } = summarise(commits.filter(commit => held.has(commit.hash)));
    return { list: users.map(user => ({ value: user.name, label: user.name, detail: plural(user.commits, 'commit') })) };
  }

  /** The labels of pull requests that changed the file or folder. */
  private async labelsWithin(git: Git, only: Only, order: Order, ask: boolean, tips: string[]): Promise<Omit<Choices, 'more'>> {
    const found = await this.labelChoices(git, ask), labels = this.labels?.root === git.root ? this.labels.labels.byName : undefined;
    const open = await this.unmerged(git, [...labels?.values() ?? []].flatMap(label => [...label.pulls]));
    const [{ commits }, held] = await Promise.all([this.log(git, order, [...tips, ...open.tips]), this.held(git, only, [...tips, ...open.tips])]);
    const list = found.list.filter(({ value }) => {
      const label = labels?.get(String(value));
      if (!label) { return false; }
      const own = ownCommits(commits, open.pulls.filter(({ listed }) => [...label.pulls].some(number => this.labels!.labels.pulls.get(number) === listed)));
      return [...pullCommits(commits, label.pulls, label.commits), ...own].some(hash => held.has(hash));
    });
    return { ...found, list, note: found.note ?? (list.length ? undefined : 'No label is on a pull request that changed this.') };
  }

  private async fileNames(git: Git): Promise<string[]> {
    const head = (await git.read(['rev-parse', '--verify', '--quiet', 'HEAD'], { allow: [1] })).trim();
    if (this.files?.head !== git.root + head) {
      const mine = this.files = { head: git.root + head, list: git.read(['ls-files', '-z']).then(text => [...new Set(text.split('\0').filter(Boolean))]) };
      mine.list.catch(() => { if (this.files === mine) { this.files = undefined; } });
    }
    return this.files.list;
  }

  private readLabels(git: Git, ask: boolean): Promise<LabelsResult | undefined> {
    const { root } = git;
    if (this.asking?.root === root && !ask) { return this.asking.answer; }
    const mine = this.asking = {
      root, answer: lookUpLabels(git, ask).then(result => {
        // Switching the lookup off meanwhile, or asking again, makes this answer out of date.
        if (this.asking !== mine) { return undefined; }
        this.asking = undefined;
        this.failure = result?.state === 'failed' ? { root, message: result.message } : undefined;
        if (result?.state === 'found') { this.labels = { root, labels: result.labels, picked: this.labels?.root === root ? this.labels.picked : [] }; }
        return result;
      }),
    };
    return mine.answer;
  }

  private async labelChoices(git: Git, ask: boolean): Promise<Omit<Choices, 'more'>> {
    const isKnown = (): boolean => this.labels?.root === git.root;
    if (ask || (!isKnown() && this.failure?.root !== git.root)) {
      const result = await this.readLabels(git, ask);
      if (result?.state === 'signIn') { return { list: [], note: 'Sign in to GitHub to choose from the labels of its pull requests.', offer: 'signIn' }; }
    }
    if (!isKnown()) { return this.failure?.root === git.root ? { list: [], note: this.failure.message, offer: 'again' } : { list: [], note: settings.gitHubLookup() ? 'No remote of this repository is on github.com.' : 'The lookup on GitHub is switched off.' }; }
    const { labels } = this.labels!, read = labels.read.toLocaleString('en');
    return {
      list: [...labels.byName].map(([label, { pulls }]) => ({ value: label, label, detail: plural(pulls.size, 'pull request') })).sort((a, b) => a.label.localeCompare(b.label)),
      note: labels.problem ? `${labels.problem.message} Only the newest ${read} pull requests were read.` : labels.more ? `From the newest ${read} pull requests.` : labels.byName.size ? undefined : 'No pull request has a label.',
      offer: labels.problem ? 'again' : undefined,
    };
  }
}

/** A path pasted from elsewhere may be the whole address of the file. */
const withoutRoot = (root: string, path: string): string => (path.startsWith(`${root}/`) ? path.slice(root.length + 1) : path.replace(/^(\.\/)+/, ''));
