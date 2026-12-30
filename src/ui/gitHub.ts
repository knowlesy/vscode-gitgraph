// Joins the pull request lookup to VS Code's own GitHub sign-in. The token is asked for each time and never kept.

import * as vscode from 'vscode';
import { Git } from '../git/run';
import { Fetch, findPullRequest, Labels, LookupFailed, PullRequest, readLabels, readPullRequest } from '../github/lookup';
import { findGitHubRepo, GitHubRepo } from '../github/pullRequest';
import { settings } from './settings';

/** GitHub has no read-only permission that also covers private repositories. */
const SCOPES = ['repo'];

export type LookupResult = { state: 'found'; pull: PullRequest } | { state: 'none' } | { state: 'signIn' } | { state: 'failed'; message: string };

export type LabelsResult = { state: 'found'; labels: Labels } | { state: 'signIn' } | { state: 'failed'; message: string };

/** GitHub asked not to be asked again before this time. */
let quiet: LookupFailed | undefined;

/** The repository on GitHub, or undefined when the lookup is switched off or there is none. */
export const lookupRepo = async (git: Git): Promise<GitHubRepo | undefined> => (settings.gitHubLookup() ? findGitHubRepo(git) : undefined);

/** Signs in and asks. `ask` lets VS Code show its sign-in prompt. Only a click by the user may set it. */
async function withToken<T>(ask: boolean, run: (request: Fetch, token: string) => Promise<T>): Promise<T | { state: 'signIn' } | { state: 'failed'; message: string }> {
  try {
    if (quiet?.until && quiet.until > Date.now()) { throw quiet; }
    const session = await vscode.authentication.getSession('github', SCOPES, ask ? { createIfNone: true } : { silent: true });
    if (!session) { return { state: 'signIn' }; }
    return await run((url, init) => fetch(url, init), session.accessToken);
  } catch (error) {
    if (error instanceof LookupFailed && error.until) { quiet = error; }
    return error instanceof LookupFailed ? { state: 'failed', message: error.message } : { state: 'signIn' };
  }
}

export async function lookUp(git: Git, hash: string, number: number | undefined, ask: boolean, signal: AbortSignal): Promise<LookupResult | undefined> {
  const repo = await lookupRepo(git);
  return repo && withToken<LookupResult>(ask, async (request, token) => {
    const id = number ?? await findPullRequest(request, token, repo, hash, signal);
    return id ? { state: 'found', pull: await readPullRequest(request, token, repo, id, signal) } : { state: 'none' };
  });
}

export async function lookUpLabels(git: Git, ask: boolean): Promise<LabelsResult | undefined> {
  const repo = await lookupRepo(git);
  return repo && withToken<LabelsResult>(ask, async (request, token) => {
    const labels = await readLabels(request, token, repo);
    if (labels.problem?.until) { quiet = labels.problem; }
    return { state: 'found', labels };
  });
}
