// Joins the pull request lookup to VS Code's own GitHub sign-in. The token is asked for each time and never kept.

import * as vscode from 'vscode';
import { Git } from '../git/run';
import { Fetch, findPullRequest, LookupFailed, PullRequest, readPullRequest } from '../github/lookup';
import { findGitHubRepo } from '../github/pullRequest';
import { settings } from './settings';

/** GitHub has no read-only permission that also covers private repositories. */
const SCOPES = ['repo'];

export type LookupResult = { state: 'found'; pull: PullRequest } | { state: 'none' } | { state: 'signIn' } | { state: 'failed'; message: string };

/** `ask` lets VS Code show its sign-in prompt. Only a click by the user may set it. */
export async function lookUp(git: Git, hash: string, number: number | undefined, ask: boolean, signal: AbortSignal): Promise<LookupResult | undefined> {
  if (!settings.gitHubLookup()) { return undefined; }
  const repo = await findGitHubRepo(git);
  if (!repo) { return undefined; }
  try {
    const session = await vscode.authentication.getSession('github', SCOPES, ask ? { createIfNone: true } : { silent: true });
    if (!session) { return { state: 'signIn' }; }
    const request: Fetch = (url, init) => fetch(url, init), token = session.accessToken;
    const id = number ?? await findPullRequest(request, token, repo, hash, signal);
    return id ? { state: 'found', pull: await readPullRequest(request, token, repo, id, signal) } : { state: 'none' };
  } catch (error) {
    return error instanceof LookupFailed ? { state: 'failed', message: error.message } : { state: 'signIn' };
  }
}
