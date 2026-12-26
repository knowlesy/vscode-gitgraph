// The rows of the graph: commits as Git finds them, with stashes and uncommitted changes put in their places.

import { Commit, Order, readLog } from '../git/log';
import { Stash } from '../git/refs';
import { Git } from '../git/run';
import { Lanes, Line } from './lanes';

/** The row for uncommitted changes has this instead of a hash. */
export const CHANGES = 'changes';

export interface Row extends Commit {
  kind: 'commit' | 'stash' | 'changes';
  lane: number;
  colour: number;
  lines: Line[];
  stash?: number;
}

export interface HistoryOptions {
  order: Order;
  tips: string[];
  head?: string;
  stashes: Stash[];
  /** How many files have uncommitted changes. No row is added for 0, or when `head` isn't a tip. */
  changes: number;
  /** The most commits to read. */
  limit: number;
}

export class History {
  readonly rows: Row[] = [];
  done = false;
  /** The limit was reached, so older commits are missing. */
  capped = false;
  /** How many of the rows are commits. */
  commits = 0;
  private readonly places = new Map<string, number>();
  private readonly lanes: Lanes;
  private readonly stashes = new Map<string, Stash[]>();
  private readonly stop = new AbortController();
  private waiting: { count: number; hash?: string; wake: () => void }[] = [];
  private failure: unknown;

  constructor(private readonly git: Git, private readonly options: HistoryOptions) {
    const { head, tips } = options, headShown = head === undefined || tips.includes(head);
    const changes = headShown && options.changes;
    this.lanes = new Lanes(changes ? CHANGES : headShown ? head : undefined);
    for (const stash of options.stashes) { this.stashes.set(stash.base, [...(this.stashes.get(stash.base) ?? []), stash]); }
    if (changes) {
      const subject = `Uncommitted changes in ${changes} file${changes === 1 ? '' : 's'}`;
      this.add({ hash: CHANGES, parents: head ? [head] : [], author: '', email: '', date: 0, subject }, 'changes');
    }
    void this.read();
  }

  private async read(): Promise<void> {
    const { tips, order, limit } = this.options;
    try {
      await readLog(this.git, tips, { order, limit, signal: this.stop.signal }, commit => {
        this.commits++;
        for (const { hash, base, author, email, date, message, index } of this.stashes.get(commit.hash) ?? []) {
          this.add({ hash, parents: [base], author, email, date, subject: message }, 'stash', index);
        }
        this.add(commit, 'commit');
      });
      this.capped = this.commits >= limit;
    } catch (error) {
      this.failure = error;
    }
    this.done = true;
    this.wake();
  }

  private add(commit: Commit, kind: Row['kind'], stash?: number): void {
    this.places.set(commit.hash, this.rows.length);
    this.rows.push({ ...commit, kind, ...this.lanes.place(commit.hash, commit.parents), ...(stash !== undefined && { stash }) });
    if (this.waiting.length) { this.wake(); }
  }

  private wake(): void {
    const ready = this.waiting.filter(w => this.done || this.rows.length >= w.count || (w.hash !== undefined && this.places.has(w.hash)));
    this.waiting = this.waiting.filter(w => !ready.includes(w));
    ready.forEach(w => w.wake());
  }

  private async wait(count: number, hash?: string): Promise<void> {
    if (!this.done) { await new Promise<void>(wake => { this.waiting.push({ count, hash, wake }); this.wake(); }); }
    if (this.failure) { throw this.failure; }
  }

  /** Rows `from` up to `to`, once they have been read. */
  async slice(from: number, to: number): Promise<Row[]> {
    await this.wait(to);
    return this.rows.slice(from, to);
  }

  /** The row of a commit, or -1 if it isn't in this graph. */
  async indexOf(hash: string): Promise<number> {
    await this.wait(Infinity, hash);
    return this.places.get(hash) ?? -1;
  }

  /** Positions of rows whose message, author or hash contains the text. Reads everything first. */
  async search(text: string): Promise<number[]> {
    await this.wait(Infinity);
    const wanted = text.trim().toLowerCase();
    if (!wanted) { return []; }
    const hash = /^[0-9a-f]{4,64}$/.test(wanted);
    return this.rows.flatMap((row, i) => (
      row.kind !== 'changes' && (row.subject.toLowerCase().includes(wanted) || row.author.toLowerCase().includes(wanted)
      || row.email.toLowerCase().includes(wanted) || (hash && row.hash.startsWith(wanted))) ? [i] : []));
  }

  dispose(): void { this.stop.abort(); }
}
