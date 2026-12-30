// Reads a pull request from api.github.com. Only runs when the user has turned the lookup on and signed in.
// It sends the repository's name, and a commit, pull request or page number, and nothing else about the user's work.

import { isHash } from '../git/names';
import { stamp } from '../text';
import { GitHubRepo } from './pullRequest';

export interface PullRequest {
  number: number;
  title: string;
  state: 'open' | 'draft' | 'merged' | 'closed';
  author: string;
  body: string;
  files: { path: string; status: string; added: number; removed: number }[];
  /** GitHub has more files than are listed here. */
  moreFiles: boolean;
}

export type Fetch = (url: string, init: RequestInit) => Promise<Response>;

const LIMIT_MS = 15_000;
const FILES = 100;
const PULLS = 100;
/** So at most this many requests, one after another, each time labels are read. */
const PULL_PAGES = 10;
const MAX_BODY = 20_000;

export class LookupFailed extends Error {
  /** `until` is when GitHub may be asked again, in milliseconds, if it has asked for a pause. */
  constructor(message: string, readonly until?: number) { super(message); }
}

/** Which pull requests have a label, by number and by the commit that GitHub says each became. */
export interface Labelled { pulls: Set<number>; commits: Set<string> }
/** One pull request from the same list. `head` is its last commit, and `merge` what it became once merged. */
export interface Listed { title: string; state: PullRequest['state']; base: string; head?: string; merge?: string }

export interface Labels {
  byName: Map<string, Labelled>;
  pulls: Map<number, Listed>;
  /** Pull requests read so far. */
  read: number;
  /** There are older pull requests that were not read. */
  more: boolean;
  /** Why reading stopped early, if it did. */
  problem?: LookupFailed;
}

type Json = Record<string, unknown>;
const object = (value: unknown): Json => (typeof value === 'object' && value !== null ? value as Json : {});
const text = (value: unknown): string => (typeof value === 'string' ? value : '');
const number = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) ? value : 0);

/** Follows https://docs.github.com/rest/using-the-rest-api/rate-limits-for-the-rest-api */
function pauseUntil({ status, headers }: Response): number | undefined {
  const wait = Number(headers.get('retry-after')), reset = Number(headers.get('x-ratelimit-reset'));
  if (status !== 403 && status !== 429) { return undefined; }
  if (wait > 0) { return Date.now() + wait * 1000; }
  if (headers.get('x-ratelimit-remaining') === '0' && reset > 0) { return reset * 1000; }
  return status === 429 ? Date.now() + 60_000 : undefined;
}

async function get(fetch: Fetch, token: string, path: string, signal?: AbortSignal): Promise<unknown> {
  const stop = new AbortController(), cancel = (): void => stop.abort();
  let late = false, status: number, until: number | undefined;
  const timer = setTimeout(() => { late = true; cancel(); }, LIMIT_MS);
  if (signal?.aborted) { cancel(); }
  signal?.addEventListener('abort', cancel, { once: true });
  try {
    const response = await fetch(`https://api.github.com/${path}`, {
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'vscode-ggraph' },
      redirect: 'error', // Never take the token anywhere else.
      signal: stop.signal,
    });
    if (response.ok) { return await response.json(); }
    status = response.status;
    until = pauseUntil(response);
  } catch (error) {
    if (error instanceof SyntaxError) { throw new LookupFailed('GitHub sent an answer that could not be read.'); }
    throw new LookupFailed(late ? "GitHub didn't answer in time." : "GitHub couldn't be reached.");
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', cancel);
  }
  if (status === 401) { throw new LookupFailed('GitHub no longer accepts this sign-in. Sign in again from the Accounts menu.'); }
  if (status === 404) { throw new LookupFailed("GitHub has no such pull request or repository, or your account can't see it."); }
  if (until) { throw new LookupFailed(`GitHub has had too many requests for now. It can be asked again at ${stamp(until / 1000).slice(-5)}.`, until); }
  if (status === 403 || status === 429) { throw new LookupFailed('GitHub refused the request. Your account may lack access, or has asked too often.'); }
  throw new LookupFailed(`GitHub answered with an error (${status}).`);
}

const place = ({ owner, name }: GitHubRepo): string => `repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`;

/** The pull request that brought in a commit, if GitHub knows one. */
export async function findPullRequest(fetch: Fetch, token: string, repo: GitHubRepo, hash: string, signal?: AbortSignal): Promise<number | undefined> {
  if (!isHash(hash)) { return undefined; }
  const answer = await get(fetch, token, `${place(repo)}/commits/${hash}/pulls`, signal);
  return Array.isArray(answer) ? number(object(answer[0]).number) || undefined : undefined;
}

export async function readPullRequest(fetch: Fetch, token: string, repo: GitHubRepo, id: number, signal?: AbortSignal): Promise<PullRequest> {
  if (!Number.isSafeInteger(id) || id < 1) { throw new LookupFailed('That is not a pull request number.'); }
  const [pull, files] = await Promise.all([
    get(fetch, token, `${place(repo)}/pulls/${id}`, signal),
    get(fetch, token, `${place(repo)}/pulls/${id}/files?per_page=${FILES}`, signal),
  ]);
  const p = object(pull), list = Array.isArray(files) ? files.slice(0, FILES).map(object) : [];
  return {
    number: id,
    title: text(p.title).slice(0, 500),
    state: p.merged === true ? 'merged' : p.state === 'closed' ? 'closed' : p.draft === true ? 'draft' : 'open',
    author: text(object(p.user).login).slice(0, 100),
    body: text(p.body).slice(0, MAX_BODY),
    files: list.map(f => ({ path: text(f.filename), status: text(f.status), added: number(f.additions), removed: number(f.deletions) })),
    moreFiles: number(p.changed_files) > list.length,
  };
}

/** The labels of the newest pull requests. Labels are matched here, so none is ever sent. What was read before a problem is kept. */
export async function readLabels(fetch: Fetch, token: string, repo: GitHubRepo, signal?: AbortSignal): Promise<Labels> {
  const labels: Labels = { byName: new Map(), pulls: new Map(), read: 0, more: false };
  for (let page = 1; page <= PULL_PAGES; page++) {
    let answer: unknown;
    try {
      answer = await get(fetch, token, `${place(repo)}/pulls?state=all&per_page=${PULLS}&page=${page}`, signal);
    } catch (error) {
      if (!(error instanceof LookupFailed) || !labels.read) { throw error; }
      return { ...labels, more: true, problem: error };
    }
    const pulls = Array.isArray(answer) ? answer.map(object) : [];
    for (const pull of pulls) {
      const id = number(pull.number), commit = pull.merged_at ? pull.merge_commit_sha : undefined;
      if (id < 1) { continue; }
      const head = object(pull.head).sha;
      labels.pulls.set(id, {
        title: text(pull.title).slice(0, 500), state: pull.merged_at ? 'merged' : pull.state === 'closed' ? 'closed' : pull.draft === true ? 'draft' : 'open',
        base: text(object(pull.base).ref).slice(0, 200), head: isHash(head) ? head : undefined, merge: isHash(commit) ? commit : undefined,
      });
      for (const label of Array.isArray(pull.labels) ? pull.labels : []) {
        const name = text(object(label).name).slice(0, 200);
        if (!name) { continue; }
        const found = labels.byName.get(name) ?? { pulls: new Set(), commits: new Set() };
        found.pulls.add(id);
        if (isHash(commit)) { found.commits.add(commit); }
        labels.byName.set(name, found);
      }
    }
    labels.read += pulls.length;
    if (pulls.length < PULLS) { return labels; }
  }
  return { ...labels, more: true };
}
