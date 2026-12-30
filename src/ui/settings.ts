// The extension's settings, with a fallback for anything a user left out of an object.

import * as vscode from 'vscode';
import type { Order } from '../git/log';
import { age, stamp } from '../text';

const SECTION = 'ggraph';

type Parts<K extends string> = Record<K, boolean>;
export type NotePart = 'author' | 'date' | 'message' | 'pullRequest';
export type HoverPart = NotePart | 'commit' | 'links';

const get = <T>(name: string, fallback: T): T => vscode.workspace.getConfiguration(SECTION).get<T>(name, fallback);
const parts = <K extends string>(name: string, defaults: Parts<K>): Parts<K> => ({ ...defaults, ...get<Partial<Parts<K>>>(name, {}) });

export const settings = {
  lineNote: () => get('blame.lineNote', true),
  lineNoteShows: () => parts<NotePart>('blame.lineNoteShows', { author: true, date: true, message: false, pullRequest: true }),
  hover: () => get<'anywhere' | 'note' | 'off'>('blame.hover', 'anywhere'),
  hoverShows: () => parts<HoverPart>('blame.hoverShows', { commit: false, author: true, date: true, message: false, pullRequest: true, links: true }),
  order: () => get<Order>('graph.order', 'date'),
  graphShows: () => parts('graph.shows', { remoteBranches: true, tags: true, stashes: true, uncommittedChanges: true }),
  statusBar: () => get('statusBar', true),
  prune: () => get('fetch.prune', false),
  gitHubLookup: () => get('github.lookup', false),
  date: (date: number) => (get('dateFormat', 'relative') === 'relative' ? age(date) : stamp(date)),
  relativeDates: () => get('dateFormat', 'relative') === 'relative',
};

export const setLineNote = (on: boolean): Thenable<void> =>
  vscode.workspace.getConfiguration(SECTION).update('blame.lineNote', on, vscode.ConfigurationTarget.Global);

export const onSettingsChange = (run: () => void): vscode.Disposable =>
  vscode.workspace.onDidChangeConfiguration(e => { if (e.affectsConfiguration(SECTION)) { run(); } });
