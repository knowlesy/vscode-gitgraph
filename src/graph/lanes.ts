// Decides which column each commit sits in and which lines join the rows.
// It keeps its state between calls, so a long history can be laid out as it is read.

/** A line from a column on the row above to a column on this row. */
export type Line = [from: number, to: number, colour: number];

export interface Place { lane: number; colour: number; /** Lines arriving from the row above. */ lines: Line[] }

interface Lane {
  /** The commit this lane leads down to. */
  next: string;
  colour: number;
  /** Where its line starts on the row above. More than one when a merge joins a lane that already exists. */
  from: number[];
}

/** The pages have this many lane colours. */
const COLOURS = 8;

export class Lanes {
  private readonly lanes: (Lane | undefined)[] = [];
  private lastColour = -1;

  /** `first` is kept in the leftmost column, so the checked-out branch runs straight down the side. */
  constructor(first?: string) {
    if (first) { this.lanes.push({ next: first, colour: this.newColour(), from: [] }); }
  }

  place(hash: string, parents: string[]): Place {
    const { lanes } = this;
    let lane = lanes.findIndex(l => l?.next === hash);
    if (lane < 0) {
      lane = this.free();
      lanes[lane] = { next: hash, colour: this.newColour(), from: [] };
    }
    const { colour } = lanes[lane]!;

    const lines: Line[] = [];
    lanes.forEach((l, i) => {
      if (!l) { return; }
      const to = l.next === hash ? lane : i;
      for (const from of l.from) { lines.push([from, to, l.colour]); }
      if (l.next === hash) { lanes[i] = undefined; } else if (l.from.length) { l.from = [i]; }
    });

    parents.forEach((parent, n) => {
      if (n === 0) { lanes[lane] = { next: parent, colour, from: [lane] }; return; }
      const joined = lanes.find((l, i) => l?.next === parent && i !== lane);
      if (joined) { joined.from.push(lane); return; }
      lanes[this.free()] = { next: parent, colour: this.newColour(), from: [lane] };
    });
    while (lanes.length && !lanes[lanes.length - 1]) { lanes.pop(); }
    return { lane, colour, lines };
  }

  /** The next colour in turn that no open lane has, so that lanes side by side can be told apart. */
  private newColour(): number {
    const used = new Set(this.lanes.map(lane => lane?.colour));
    for (let step = 1; step <= COLOURS; step++) {
      const colour = (this.lastColour + step) % COLOURS;
      if (!used.has(colour)) { return this.lastColour = colour; }
    }
    return this.lastColour = (this.lastColour + 1) % COLOURS;
  }

  private free(): number {
    const gap = this.lanes.findIndex(l => !l);
    return gap < 0 ? this.lanes.length : gap;
  }
}
