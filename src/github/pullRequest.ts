// Pull request numbers from commit messages, and GitHub addresses from remotes. No network.

import { Git } from '../git/run';

export interface GitHubRepo { owner: string; name: string }

/** The number in "Add search (#12)" or "Merge pull request #12 from ...". */
export function pullRequestNumber(subject: string): number | undefined {
  const merged = /^Merge pull request #(\d{1,9})\b/.exec(subject);
  const last = [...subject.matchAll(/\(#(\d{1,9})\)/g)].pop();
  const number = Number((merged ?? last)?.[1]);
  return number || undefined;
}

/** Understands https, ssh and the short `git@github.com:owner/name` form. Any other host gives undefined. */
export function gitHubRepo(address: string): GitHubRepo | undefined {
  const match = /^(?:https?:\/\/(?:[^/@]*@)?|ssh:\/\/git@|git@)github\.com(?::(?:22|443)\/|[/:])([A-Za-z0-9-]{1,39})\/([A-Za-z0-9._-]{1,100}?)(?:\.git)?\/?$/i.exec(address.trim());
  return match && !/^\.+$/.test(match[2]) ? { owner: match[1], name: match[2] } : undefined;
}

/** The repository pull requests belong to: the `upstream` remote if there is one, then `origin`, then any other. */
export async function findGitHubRepo(git: Git): Promise<GitHubRepo | undefined> {
  const text = await git.read(['config', '-z', '--get-regexp', '^remote\\..*\\.url$'], { allow: [1] });
  const remotes = text.split('\0').filter(Boolean).map(entry => {
    const [key, ...value] = entry.split('\n');
    return { name: key.slice('remote.'.length, -'.url'.length), repo: gitHubRepo(value.join('\n')) };
  }).filter(remote => remote.repo);
  const rank = (name: string): number => (name === 'upstream' ? 0 : name === 'origin' ? 1 : 2);
  return remotes.sort((a, b) => rank(a.name) - rank(b.name))[0]?.repo;
}

export const pullRequestUrl = (repo: GitHubRepo, number: number): string => `https://github.com/${repo.owner}/${repo.name}/pull/${number}`;
export const commitUrl = (repo: GitHubRepo, hash: string): string => `https://github.com/${repo.owner}/${repo.name}/commit/${hash}`;
