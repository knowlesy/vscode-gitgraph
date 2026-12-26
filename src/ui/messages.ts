// Messages the pages send. Every one is checked here before anything acts on it.

import { WORKING_TREE } from '../git/details';
import { isHash, isRepoPath } from '../git/names';
import { CHANGES } from '../graph/history';

/** Commands a page may ask for. The rest are only reachable from menus that VS Code draws itself. */
export const PAGE_COMMANDS = ['fetch', 'pull', 'push', 'stash', 'discardChanges', 'cleanFiles', 'continueOperation', 'skipCommit', 'abortOperation'] as const;
export type PageCommand = typeof PAGE_COMMANDS[number];

const FILE_ACTIONS = ['diff', 'open', 'copy', 'history'] as const;
const LINKS = ['commit', 'pull', 'lookup', 'hash', 'message'] as const;

export type DetailsMessage =
  | { type: 'file'; action: typeof FILE_ACTIONS[number]; path: string }
  | { type: 'link'; link: typeof LINKS[number] };

export type GraphMessage =
  | { type: 'ready' } | { type: 'refresh' } | { type: 'pickRepository' } | { type: 'pickBranches' } | { type: 'closeDetails' }
  | { type: 'rows'; from: number }
  | { type: 'search'; text: string }
  | { type: 'show'; hash: string; against?: string }
  /** `reveal` goes to a commit. `locate` only asks which row it is on. */
  | { type: 'reveal' | 'locate'; hash: string }
  | { type: 'command'; command: PageCommand }
  | DetailsMessage;

export type HistoryMessage =
  | { type: 'ready' }
  | { type: 'compare'; versions: string[]; base: string }
  | { type: 'diff'; from: string; to: string }
  | { type: 'open'; version: string };

type Json = Record<string, unknown>;
const oneOf = <T extends string>(value: unknown, list: readonly T[]): value is T => list.includes(value as T);
const isRow = (value: unknown): value is string => value === CHANGES || isHash(value);
const isVersion = (value: unknown): value is string => value === WORKING_TREE || isHash(value);

function detailsMessage(m: Json): DetailsMessage | undefined {
  if (m.type === 'file' && oneOf(m.action, FILE_ACTIONS) && isRepoPath(m.path)) { return { type: 'file', action: m.action, path: m.path }; }
  if (m.type === 'link' && oneOf(m.link, LINKS)) { return { type: 'link', link: m.link }; }
  return undefined;
}

const asObject = (value: unknown): Json => (typeof value === 'object' && value !== null ? value as Json : {});

export const parseDetailsMessage = (value: unknown): DetailsMessage | undefined => detailsMessage(asObject(value));

export function parseGraphMessage(value: unknown): GraphMessage | undefined {
  const m = asObject(value);
  if (oneOf(m.type, ['ready', 'refresh', 'pickRepository', 'pickBranches', 'closeDetails'] as const)) { return { type: m.type }; }
  if (m.type === 'rows' && Number.isSafeInteger(m.from) && (m.from as number) >= 0) { return { type: 'rows', from: m.from as number }; }
  if (m.type === 'search' && typeof m.text === 'string') { return { type: 'search', text: m.text.slice(0, 200) }; }
  if (m.type === 'show' && isRow(m.hash) && (m.against === undefined || isRow(m.against))) { return { type: 'show', hash: m.hash, against: m.against }; }
  if ((m.type === 'reveal' || m.type === 'locate') && isRow(m.hash)) { return { type: m.type, hash: m.hash }; }
  if (m.type === 'command' && oneOf(m.command, PAGE_COMMANDS)) { return { type: 'command', command: m.command }; }
  return detailsMessage(m);
}

export const MAX_VERSIONS = 4;

export function parseHistoryMessage(value: unknown): HistoryMessage | undefined {
  const m = asObject(value);
  if (m.type === 'ready') { return { type: 'ready' }; }
  if (m.type === 'compare' && Array.isArray(m.versions) && m.versions.length <= MAX_VERSIONS && m.versions.every(isVersion)
    && new Set(m.versions).size === m.versions.length && m.versions.includes(m.base as string)) {
    return { type: 'compare', versions: m.versions, base: m.base as string };
  }
  if (m.type === 'diff' && isVersion(m.from) && isVersion(m.to)) { return { type: 'diff', from: m.from, to: m.to }; }
  if (m.type === 'open' && isVersion(m.version)) { return { type: 'open', version: m.version }; }
  return undefined;
}
