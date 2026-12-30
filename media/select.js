// Selecting text side by side. A selection stays in the version it started in, and copying gives only that version's lines.
'use strict';

/**
 * `target` holds rows with one cell for each version. `rowOf(node)` gives a row's place in `rows()`, which has every row,
 * including those that are folded away. The page's styles let only the version in `data-side` be selected.
 */
function createSelecting(target, rows, rowOf) {
  const side = () => Number(target.dataset.side ?? 0);
  /** The lines of the version being selected that are in the page, in order. */
  const linesShown = () => [...target.querySelectorAll('.line-up')].flatMap(row => { const node = lineIn(row); return node ? [{ row: rowOf(row), node }] : []; });

  /** How far into a line the start or end of the selection is, or `otherwise` if it is outside the line. */
  function place(node, container, offset, otherwise) {
    if (!node.contains(container)) { return otherwise; }
    const before = document.createRange();
    before.selectNodeContents(node);
    before.setEnd(container, offset);
    return before.toString().length;
  }

  /** The selected text, or null when nothing here is selected. Folded lines in between are included. */
  function text() {
    const selection = getSelection(), k = side();
    if (!selection.rangeCount || selection.isCollapsed) { return null; }
    const range = selection.getRangeAt(0), shown = linesShown(), touched = shown.filter(line => range.intersectsNode(line.node));
    if (!touched.length) { return null; }
    const first = touched[0], last = touched[touched.length - 1], cell = row => rows()[row].text[k];
    let from = place(first.node, range.startContainer, range.startOffset, 0), to = place(last.node, range.endContainer, range.endOffset, cell(last.row).length);
    // Everything that can be selected is, so this means the whole version, with any folded lines at its start and end.
    const whole = first === shown[0] && last === shown[shown.length - 1] && from === 0 && to === cell(last.row).length;
    const start = whole ? 0 : first.row, end = whole ? rows().length - 1 : last.row, out = [];
    for (let row = start; row <= end; row++) {
      const line = cell(row);
      if (line !== null) { out.push(line.slice(!whole && row === first.row ? from : 0, !whole && row === last.row ? to : undefined)); }
    }
    return out.join('\n');
  }

  function all() {
    const shown = linesShown(), last = shown[shown.length - 1];
    if (last) { getSelection().setBaseAndExtent(shown[0].node, 0, last.node, last.node.childNodes.length); }
  }

  /** Where the pointer is while the button is held down. */
  let held;
  const ownText = node => {
    const cell = node?.closest?.('.cell > .text')?.parentNode;
    return Boolean(cell) && [...cell.parentNode.children].indexOf(cell) === side();
  };

  const anchored = () => { const { anchorNode: node } = getSelection(); return Boolean(node) && ownText(node.nodeType === Node.TEXT_NODE ? node.parentNode : node); };

  /** The text of a drawn row in the version being selected, unless there is none. */
  function lineIn(node) {
    const row = node && rowOf(node);
    return row === undefined || row === null || rows()[row].text[side()] === null ? undefined : node.children[side()].querySelector('.text');
  }

  /** The nearest text in the version being selected, going up (-1) or down (1). Without `node` it starts at that end. */
  function nearest(node, by) {
    const next = by < 0 ? 'previousElementSibling' : 'nextElementSibling', end = by < 0 ? 'lastElementChild' : 'firstElementChild', block = node?.closest('.block');
    const from = row => { for (; row; row = row[next]) { const line = lineIn(row); if (line) { return line; } } return undefined; };
    let line = block ? from(node[next]) : undefined;
    for (let other = (block ?? node)?.[next] ?? (node ? null : target[end]); other && !line; other = other[next]) { if (other.matches('.block')) { line = from(other[end]); } }
    return line;
  }

  /**
   * The browser loses its place over anything that can't be selected, such as another version or a gap.
   * There, the selection goes to the nearest place in its own version, on the line the pointer is level with.
   */
  function follow() {
    const { x, y } = held, selection = getSelection();
    if (anchored() && !ownText(document.elementFromPoint(x, y))) {
      const heading = target.firstElementChild.children[side()].getBoundingClientRect(), box = target.getBoundingClientRect();
      const level = Math.max(heading.bottom + 1, Math.min(box.top + target.clientHeight - 2, y));
      const at = document.elementFromPoint(heading.left + 2, level)?.closest('.line-up, .fold'), text = lineIn(at);
      if (text) {
        const edge = text.getBoundingClientRect();
        const caret = document.caretRangeFromPoint(Math.max(edge.left + 1, Math.min(edge.right - 1, x)), level);
        if (caret && text.contains(caret.startContainer)) { selection.extend(caret.startContainer, caret.startOffset); }
      } else {
        // The end of the line above, or the start of the first line if there is none above.
        const above = nearest(at, -1), line = above ?? nearest(null, 1);
        if (line) { selection.extend(line, above ? line.childNodes.length : 0); }
      }
    }
  }
  const keepUp = () => { if (held) { follow(); requestAnimationFrame(keepUp); } };

  target.addEventListener('mousedown', e => {
    const cell = e.target.closest('.cell');
    if (!cell || e.button !== 0) { return; }
    // Shift+click makes a selection longer, so it keeps to the version last clicked in.
    if (!e.shiftKey || !anchored()) {
      target.dataset.side = [...cell.parentNode.children].indexOf(cell);
      // Otherwise, pressing on text that is already selected would start to drag it somewhere.
      if (e.detail === 1) { getSelection().removeAllRanges(); }
    }
    held = { x: e.clientX, y: e.clientY };
    requestAnimationFrame(keepUp);
  });
  addEventListener('mousemove', e => { if (held) { held = e.buttons & 1 ? { x: e.clientX, y: e.clientY } : undefined; } });
  addEventListener('mouseup', () => { if (held) { follow(); held = undefined; } });
  document.addEventListener('copy', e => {
    const copied = text();
    if (copied !== null) { e.clipboardData.setData('text/plain', copied); e.preventDefault(); }
  });
  document.addEventListener('keydown', e => {
    if (e.key === 'a' && (e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey) { e.preventDefault(); all(); }
  });
  return { text, all };
}
