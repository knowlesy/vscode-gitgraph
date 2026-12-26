// Draws the lines and dots of the graph. Which column everything is in was decided by src/graph/lanes.ts.
'use strict';
const LANE = 16;
const EDGE = 16;
const MAX_LANES = 14;

const laneX = lane => EDGE + Math.min(lane, MAX_LANES) * LANE;
const lanesWidth = lanes => laneX(Math.min(lanes, MAX_LANES)) + EDGE;

/** Rows `first` up to `last` of a list with rows `height` tall. `rowAt` gives undefined for a row that isn't loaded. */
function drawLanes(target, rowAt, first, last, height) {
  const paths = new Map(), dots = [];
  const middle = i => i * height + height / 2;
  for (let i = Math.max(0, first); i < last; i++) {
    const row = rowAt(i);
    if (!row) { continue; }
    for (const [from, to, colour] of row.lines) {
      const x = laneX(from), y = middle(i - 1), toX = laneX(to), toY = middle(i), bend = height * 0.55;
      const line = x === toX ? `M${x} ${y}V${toY}` : `M${x} ${y}C${x} ${y + bend} ${toX} ${toY - bend} ${toX} ${toY}`;
      const key = `c${colour % 8}${rowAt(i - 1)?.kind === 'changes' && from === rowAt(i - 1).lane ? ' dashed' : ''}`;
      paths.set(key, (paths.get(key) ?? '') + line);
    }
    dots.push(dot(row, laneX(row.lane), middle(i)));
  }
  target.replaceChildren(...[...paths].map(([key, d]) => svg('path', { d, class: `lane ${key}` })), ...dots);
}

/** Each kind of row has its own shape, so that colour is never the only difference. */
function dot(row, x, y) {
  const colour = `c${row.colour % 8}`;
  if (row.kind === 'changes') { return svg('circle', { cx: x, cy: y, r: 5, class: `dot open dashed ${colour}` }); }
  if (row.kind === 'stash') { return svg('rect', { x: x - 4, y: y - 4, width: 8, height: 8, transform: `rotate(45 ${x} ${y})`, class: `dot ${colour}` }); }
  if (row.head) { return svg('g', { class: colour }, svg('circle', { cx: x, cy: y, r: 7, class: 'dot open' }), svg('circle', { cx: x, cy: y, r: 3.5, class: 'dot' })); }
  if (row.parents.length > 1) { return svg('circle', { cx: x, cy: y, r: 4, class: `dot open ${colour}` }); }
  return svg('circle', { cx: x, cy: y, r: 4.5, class: `dot ${colour}` });
}
