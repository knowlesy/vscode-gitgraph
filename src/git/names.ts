// Checks on hashes and names, so that text can never be read by Git as an option or an expression.

export const isHash = (value: unknown): value is string => typeof value === 'string' && /^([0-9a-f]{40}|[0-9a-f]{64})$/.test(value);

export const short = (hash: string): string => hash.slice(0, 8);

/** Why a branch or tag name can't be used, or undefined if it can. Follows `git help check-ref-format`. */
export function nameProblem(name: string): string | undefined {
  if (!name) { return 'Type a name.'; }
  if (name.length > 200) { return 'Use a shorter name.'; }
  if (name.startsWith('-')) { return "A name can't start with a dash."; }
  if (/[\x00-\x20\x7f~^:?*[\\]/.test(name)) { return "A name can't contain spaces or any of ~ ^ : ? * [ \\"; }
  if (name === '@' || name === 'HEAD' || name.includes('@{')) { return `"${name}" has a special meaning in Git.`; }
  if (name.includes('..') || name.endsWith('.')) { return "A name can't contain two dots together or end with a dot."; }
  if (name.split('/').some(part => !part || part.startsWith('.') || part.endsWith('.lock'))) {
    return "No part of a name can be empty, start with a dot or end with .lock.";
  }
  return undefined;
}

export const isName = (value: unknown): value is string => typeof value === 'string' && nameProblem(value) === undefined;

/** A path inside the repository, as Git writes it. */
export const isRepoPath = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.length < 4096 && !value.includes('\0')
  && !value.startsWith('/') && !/^[a-z]:/i.test(value) && !value.split(/[\\/]/).includes('..');
