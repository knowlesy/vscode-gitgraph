// A map of every change, down the right-hand edge. Each version has its own column in it.
'use strict';

/** `pieces()` lists what `scroller` holds, in order: `{ node, row, length }`, where `row` is the first of `length` rows. */
function createMap(scroller, pieces) {
  const map = el('div', { id: 'map', 'aria-hidden': 'true', title: 'All changes. Click to go there' }), range = el('b');
  const LEAST = 3;

  /** `lanes` are the columns other than the base, and `slots` gives each column's letter, which gives its colour. */
  function draw(hunks, lanes, slots) {
    const total = scroller.scrollHeight || 1, tall = map.clientHeight || 1, marks = lanes.map(() => []), list = pieces();
    // Read once for each block of rows. A row out of view has no height of its own until it is scrolled to.
    const boxes = list.map(piece => ({ ...piece, top: piece.node.offsetTop, height: piece.node.offsetHeight }));
    let at = 0;
    const find = row => { while (at < boxes.length - 1 && row >= boxes[at].row + boxes[at].length) { at++; } return boxes[at]; };
    const y = (box, row) => (box.top + (row - box.row) / box.length * box.height) / total * tall;
    for (const hunk of hunks) {
      const top = y(find(hunk.row), hunk.row), last = hunk.row + hunk.length - 1, bottom = Math.max(top + LEAST, y(find(last), last + 1));
      for (const column of hunk.columns) {
        const lane = marks[lanes.indexOf(column)], before = lane[lane.length - 1];
        // Changes closer than a pixel are drawn as one, so a file full of them stays quick.
        if (before && top <= before[1] + 1) { before[1] = Math.max(before[1], bottom); } else { lane.push([top, bottom]); }
      }
    }
    map.replaceChildren(range, ...marks.flatMap((lane, i) => lane.map(([top, bottom]) => {
      const mark = el('i', { class: `l${slots[lanes[i]]} lane${i}` });
      mark.style.top = `${top}px`;
      mark.style.height = `${bottom - top}px`;
      return mark;
    })));
    showRange();
  }

  function showRange() {
    const total = scroller.scrollHeight || 1;
    range.style.top = `${scroller.scrollTop / total * 100}%`;
    range.style.height = `${Math.min(100, scroller.clientHeight / total * 100)}%`;
  }

  scroller.addEventListener('scroll', showRange, { passive: true });
  map.addEventListener('click', e => {
    const box = map.getBoundingClientRect();
    scroller.scrollTop = (e.clientY - box.top) / box.height * scroller.scrollHeight - scroller.clientHeight / 2;
  });
  return { node: map, draw };
}
