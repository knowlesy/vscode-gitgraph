// The filters above the graph: what they are, which commits they keep, and how those commits still connect.

import { Commit } from '../git/log';
import { isName, isRepoPath } from '../git/names';
import { pullRequestNumber } from '../github/pullRequest';

/** Days are written 2026-01-31 and are the user's own days. Both ends are included. `last` counts today as the first day. */
export interface Dates { last?: number; from?: string; to?: string }

/** Every filter in use narrows the graph. Within one filter, any of the choices will do. */
export interface Filters {
  branches: string[];
  tags: string[];
  /** Written as in userName. */
  users: string[];
  dates?: Dates;
  /** Files or folders, as they were named in the commits. */
  paths: string[];
  pulls: number[];
  /** Labels of pull requests on GitHub. */
  labels: string[];
}

export const NO_FILTERS: Filters = { branches: [], tags: [], users: [], paths: [], pulls: [], labels: [] };

const MOST = 100;

type Json = Record<string, unknown>;
const list = <T>(value: unknown, keep: (item: unknown) => item is T): T[] => (Array.isArray(value) ? [...new Set(value.filter(keep))].slice(0, MOST) : []);
const isText = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && value.length <= 500 && !value.includes('\0');
const isNumber = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) > 0 && (value as number) < 1e9;

/** Midnight at the start of a day, or undefined for something like 2026-02-30. */
function startOf(day: unknown): Date | undefined {
  const parts = typeof day === 'string' ? /^(\d{4})-(\d\d)-(\d\d)$/.exec(day)?.slice(1).map(Number) : undefined;
  if (!parts) { return undefined; }
  const date = new Date(parts[0], parts[1] - 1, parts[2]);
  return parts[0] >= 1970 && date.getMonth() === parts[1] - 1 && date.getDate() === parts[2] ? date : undefined;
}

function parseDates(value: unknown): Dates | undefined {
  const v = (typeof value === 'object' && value !== null ? value : {}) as Json;
  if (isNumber(v.last) && v.last <= 36_500) { return { last: v.last }; }
  const [from, to] = [v.from, v.to].map(day => (startOf(day) ? day as string : undefined));
  if (!from && !to) { return undefined; }
  return from && to && from > to ? { from: to, to: from } : { ...(from && { from }), ...(to && { to }) };
}

/** Checks filters from a page or from storage, and leaves out anything that can't be right. */
export function parseFilters(value: unknown): Filters {
  const v = (typeof value === 'object' && value !== null ? value : {}) as Json, dates = parseDates(v.dates);
  return {
    branches: list(v.branches, isName), tags: list(v.tags, isName), users: list(v.users, isText), ...(dates && { dates }),
    paths: list(v.paths, isRepoPath), pulls: list(v.pulls, isNumber), labels: list(v.labels, isText),
  };
}

/** Some commits between the tips and the first commit are left out, so not every line in the graph is one step. */
export const picksCommits = (f: Filters): boolean => Boolean(f.users.length || f.dates || f.paths.length || f.pulls.length || f.labels.length);
export const anyFilter = (f: Filters): boolean => picksCommits(f) || Boolean(f.branches.length || f.tags.length);

export const userName = ({ author, email }: Pick<Commit, 'author' | 'email'>): string => `${author} <${email}>`;

/** The seconds a range starts at and ends before. */
export function between({ last, from, to }: Dates, now = new Date()): [number, number] {
  const seconds = (date: Date): number => date.getTime() / 1000;
  if (last) { return [seconds(new Date(now.getFullYear(), now.getMonth(), now.getDate() - last + 1)), Infinity]; }
  const first = startOf(from), end = startOf(to);
  return [first ? seconds(first) : -Infinity, end ? seconds(new Date(end.getFullYear(), end.getMonth(), end.getDate() + 1)) : Infinity];
}

/** `commits` always has a commit before its parents. The result is every one that can be reached from `tips`. */
export function reachable(commits: readonly Commit[], tips: Iterable<string>): Set<string> {
  const found = new Set(tips), result = new Set<string>();
  for (const { hash, parents } of commits) {
    if (found.has(hash)) { result.add(hash); parents.forEach(parent => found.add(parent)); }
  }
  return result;
}

/** What a merge brought in: the commits that its first parent can't reach. */
export function brought(commits: readonly Commit[], places: ReadonlyMap<string, number>, merge: number): number[] {
  const [first, ...others] = commits[merge].parents, mine = new Map<number, boolean>(), result: number[] = [];
  /** Places still to look at. Going through them in order means a commit's children have all been seen first. */
  const queue: number[] = [];
  let open = 0;
  const add = (hash: string, isMine: boolean): void => {
    const at = places.get(hash);
    if (at === undefined) { return; }
    const known = mine.get(at);
    if (known === undefined) { push(queue, at); }
    if (known !== false && known !== isMine) { mine.set(at, isMine); open += isMine ? 1 : known ? -1 : 0; }
  };
  add(first, false);
  others.forEach(hash => add(hash, true));
  while (open > 0) {
    const at = pop(queue)!, isMine = mine.get(at)!;
    if (isMine) { open--; result.push(at); }
    commits[at].parents.forEach(parent => add(parent, isMine));
  }
  return result;
}

// A small heap, with the lowest number first.
function push(heap: number[], value: number): void {
  let i = heap.push(value) - 1;
  for (let up; i > 0 && heap[up = (i - 1) >> 1] > value; i = up) { heap[i] = heap[up]; }
  heap[i] = value;
}
function pop(heap: number[]): number | undefined {
  const [top] = heap, value = heap.pop();
  if (value === undefined || !heap.length) { return top; }
  let i = 0;
  for (;;) {
    let down = 2 * i + 1;
    if (down + 1 < heap.length && heap[down + 1] < heap[down]) { down++; }
    if (down >= heap.length || heap[down] >= value) { break; }
    heap[i] = heap[down];
    i = down;
  }
  heap[i] = value;
  return top;
}

/** The commits of some pull requests: those that name one, those in `known`, and those that their merges brought in. */
export function pullCommits(commits: readonly Commit[], pulls: ReadonlySet<number>, known: ReadonlySet<string> = new Set()): Set<string> {
  const places = new Map(commits.map((commit, i) => [commit.hash, i])), result = new Set<string>();
  commits.forEach((commit, i) => {
    const number = pullRequestNumber(commit.subject);
    if (!known.has(commit.hash) && !(number && pulls.has(number))) { return; }
    result.add(commit.hash);
    if (commit.parents.length > 1) { brought(commits, places, i).forEach(at => result.add(commits[at].hash)); }
  });
  return result;
}

/** Every commit that is one of `held`, or has one of them behind it. `commits` has a commit before its parents. */
export function reaching(commits: readonly Commit[], held: ReadonlySet<string>): Set<string> {
  const result = new Set<string>();
  for (let i = commits.length - 1; i >= 0; i--) {
    const { hash, parents } = commits[i];
    if (held.has(hash) || parents.some(parent => result.has(parent))) { result.add(hash); }
  }
  return result;
}

/** The pull requests whose filter would keep at least one of `held`: by naming it, or by their merge having brought it in. */
export function pullsTouching(commits: readonly Commit[], held: ReadonlySet<string>): Set<number> {
  const places = new Map(commits.map((commit, i) => [commit.hash, i])), result = new Set<number>();
  commits.forEach((commit, i) => {
    const number = pullRequestNumber(commit.subject);
    if (number && (held.has(commit.hash) || (commit.parents.length > 1 && brought(commits, places, i).some(at => held.has(commits[at].hash))))) { result.add(number); }
  });
  return result;
}

/** A pull request's own commits: what its merge brought in, or for one not merged, what its branch has that `base` doesn't. */
export function pullOwn(commits: readonly Commit[], places: ReadonlyMap<string, number>, { state, head, merge }: { state: string; head?: string; merge?: string }, base: ReadonlySet<string>): string[] {
  if (state === 'merged') {
    const at = merge === undefined ? undefined : places.get(merge);
    return at === undefined ? [] : [commits[at].hash, ...(commits[at].parents.length > 1 ? brought(commits, places, at).map(i => commits[i].hash) : [])];
  }
  const found = new Set<string>(), queue = head === undefined ? [] : [head];
  while (queue.length) {
    const hash = queue.pop()!, at = places.get(hash);
    if (at === undefined || found.has(hash) || base.has(hash)) { continue; }
    found.add(hash);
    queue.push(...commits[at].parents);
  }
  return [...found];
}

/** Keeps some of the commits. The parents of each become the nearest ones that are kept. */
export function keepSome(commits: readonly Commit[], keep: (commit: Commit) => boolean): Commit[] {
  const kept = new Set(commits.filter(keep)), nearest = new Map<string, string>(), result: Commit[] = [];
  for (let i = commits.length - 1; i >= 0; i--) {
    const commit = commits[i], parents = [...new Set(commit.parents.flatMap(parent => nearest.get(parent) ?? []))];
    if (kept.has(commit)) { nearest.set(commit.hash, commit.hash); result.push({ ...commit, parents }); }
    else if (parents.length) { nearest.set(commit.hash, parents[0]); }
  }
  return result.reverse();
}

export interface Found {
  /** Commits that changed one of the paths, if there is a filter on those. */
  changed?: ReadonlySet<string>;
  /** The commits that the chosen tags point to. Only needed when branches are chosen too. */
  tagged?: Iterable<string>;
  /** What the pull request filter keeps, if more is known than the commit messages say. */
  pulls?: ReadonlySet<string>;
  /** Pull requests that have one of the labels, and the commits GitHub says they became. */
  labelled?: { pulls: ReadonlySet<number>; commits: ReadonlySet<string>; /** The commits of those not merged, found by their last one. */ own?: ReadonlySet<string> };
}

/** The commits that every filter keeps. `commits` is what the chosen branches, or tags without branches, can reach. */
export function applyFilters(commits: readonly Commit[], filters: Filters, { changed, tagged, labelled, pulls }: Found, now?: Date): Commit[] {
  const sets = [changed, tagged && reachable(commits, tagged), filters.pulls.length ? pulls ?? pullCommits(commits, new Set(filters.pulls)) : undefined,
    labelled && new Set([...pullCommits(commits, labelled.pulls, labelled.commits), ...labelled.own ?? []])].filter(set => set !== undefined);
  const users = new Set(filters.users), [from, before] = filters.dates ? between(filters.dates, now) : [-Infinity, Infinity];
  return keepSome(commits, commit => commit.date >= from && commit.date < before && (!users.size || users.has(userName(commit))) && sets.every(set => set.has(commit.hash)));
}

/** The people and pull requests named in some commits, for the lists to choose from. */
export function summarise(commits: readonly Commit[]): { users: { name: string; commits: number }[]; pulls: { number: number; subject: string }[] } {
  const users = new Map<string, number>(), pulls = new Map<number, string>();
  for (const commit of commits) {
    const name = userName(commit), number = pullRequestNumber(commit.subject);
    users.set(name, (users.get(name) ?? 0) + 1);
    if (number && !pulls.has(number)) { pulls.set(number, commit.subject); }
  }
  return {
    users: [...users].map(([name, n]) => ({ name, commits: n })).sort((a, b) => b.commits - a.commits || a.name.localeCompare(b.name)),
    pulls: [...pulls].map(([number, subject]) => ({ number, subject })).sort((a, b) => b.number - a.number),
  };
}

/** Files, and the folders they are in, with the folders first. A folder ends with a slash. */
export function withFolders(files: readonly string[]): string[] {
  const folders = new Set<string>();
  for (const file of files) {
    for (let cut = file.lastIndexOf('/'); cut > 0 && !folders.has(file.slice(0, cut + 1)); cut = file.lastIndexOf('/', cut - 1)) { folders.add(file.slice(0, cut + 1)); }
  }
  return [...[...folders].sort(), ...files];
}
