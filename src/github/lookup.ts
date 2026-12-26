// Reads a pull request from api.github.com. Only runs when the user has turned the lookup on and signed in.
// It sends the repository's name and a commit or pull request number, and nothing else about the user's work.

import { isHash } from '../git/names';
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
const MAX_BODY = 20_000;

export class LookupFailed extends Error {}

type Json = Record<string, unknown>;
const object = (value: unknown): Json => (typeof value === 'object' && value !== null ? value as Json : {});
const text = (value: unknown): string => (typeof value === 'string' ? value : '');
const number = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) ? value : 0);

async function get(fetch: Fetch, token: string, path: string, signal?: AbortSignal): Promise<unknown> {
  const stop = new AbortController(), cancel = (): void => stop.abort();
  let late = false, status: number;
  const timer = setTimeout(() => { late = true; cancel(); }, LIMIT_MS);
  if (signal?.aborted) { cancel(); }
  signal?.addEventListener('abort', cancel, { once: true });
  try {
    const response = await fetch(`https://api.github.com/${path}`, {
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'simple-git-graph' },
      redirect: 'error', // Never take the token anywhere else.
      signal: stop.signal,
    });
    if (response.ok) { return await response.json(); }
    status = response.status;
  } catch (error) {
    if (error instanceof SyntaxError) { throw new LookupFailed('GitHub sent an answer that could not be read.'); }
    throw new LookupFailed(late ? "GitHub didn't answer in time." : "GitHub couldn't be reached.");
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', cancel);
  }
  if (status === 401) { throw new LookupFailed('GitHub no longer accepts this sign-in. Sign in again from the Accounts menu.'); }
  if (status === 404) { throw new LookupFailed("GitHub has no such pull request, or your account can't see it."); }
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
