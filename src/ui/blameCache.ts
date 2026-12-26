// Blames a stretch of lines at a time and remembers the answer until the file or repository changes.

import * as vscode from 'vscode';
import { blame, BlameLine } from '../git/blame';
import { Cancelled, Git } from '../git/run';
import { Repositories } from './repositories';

const STRETCH = 200;
const MAX_LINES = 100_000;
const MAX_FILES = 20;

/** `line` is missing when the file has no history yet, or the line is the empty one after the last. */
export interface Blamed { git: Git; path: string; line?: BlameLine; tracked: boolean }

interface Entry { version: number; dirty: boolean; stop: AbortController; stretches: Map<number, Promise<Map<number, BlameLine> | undefined>> }

export class BlameCache {
  private readonly entries = new Map<string, Entry>();

  constructor(private readonly repositories: Repositories) {}

  /** `line` counts from 0. Gives undefined for a file outside any repository, or one that is too long. */
  async at(document: vscode.TextDocument, line: number): Promise<Blamed | undefined> {
    const file = this.repositories.forFile(document.uri);
    if (!file || document.lineCount > MAX_LINES) { return undefined; }
    const entry = this.entry(document), stretch = Math.floor(line / STRETCH);
    let lines = entry.stretches.get(stretch);
    if (!lines) {
      const text = document.isDirty ? document.getText() : undefined;
      lines = blame(file.git, file.path, stretch * STRETCH + 1, (stretch + 1) * STRETCH, text, entry.stop.signal);
      entry.stretches.set(stretch, lines);
      lines.catch(() => entry.stretches.delete(stretch));
    }
    try {
      const found = await lines;
      return { ...file, line: found?.get(line + 1), tracked: found !== undefined };
    } catch (error) {
      if (error instanceof Cancelled) { return undefined; }
      throw error;
    }
  }

  private entry(document: vscode.TextDocument): Entry {
    const key = document.uri.toString(), { version, isDirty: dirty } = document;
    let entry = this.entries.get(key);
    if (!entry || entry.version !== version || entry.dirty !== dirty) {
      this.forget(key);
      entry = { version, dirty, stop: new AbortController(), stretches: new Map() };
      this.entries.set(key, entry);
      if (this.entries.size > MAX_FILES) { this.forget(this.entries.keys().next().value!); }
    }
    return entry;
  }

  private forget(key: string): void {
    this.entries.get(key)?.stop.abort();
    this.entries.delete(key);
  }

  clear(): void { [...this.entries.keys()].forEach(key => this.forget(key)); }
}
