// The file history page: versions down the left, and the chosen ones lined up on the right.
'use strict';
{
  const ROW = 46;
  /** Rows are drawn in blocks of this many, so that the browser can skip those out of view. */
  const BLOCK = 100;
  const LETTERS = 'ABCD';
  const NOW = 'working-tree';
  const app = document.getElementById('history-app');
  /** `picks` are the chosen versions, oldest first. `base` is one of them. `opening` lasts until the user chooses some. */
  const state = Object.assign({ picks: [], base: null, change: 0, opening: true }, host.getState());
  const save = () => host.setState(state);
  let versions = [], shown = null, unfolded = new Set(), active = 0, pieces = [];
  /** The row each drawn line belongs to. */
  const rowOf = new WeakMap();

  const title = el('h1'), note = el('span', { class: 'soft', role: 'status' });
  const older = button('left', 'Older', () => move(1), { title: 'Move to the older version (Left arrow)' });
  const newer = button('right', 'Newer', () => move(-1), { title: 'Move to the newer version (Right arrow)' });
  const position = el('span', { class: 'soft', role: 'status' });
  const lines = svg('svg', { class: 'lines', 'aria-hidden': 'true' });
  const items = el('div', { id: 'versions', role: 'listbox', tabindex: 0, 'aria-multiselectable': 'true', 'aria-label': 'Versions of the file, newest first' });
  const grid = el('div', { id: 'grid', tabindex: 0, role: 'region', 'aria-label': 'Versions side by side' });
  const map = createMap(grid, () => pieces);
  createSelecting(grid, () => shown?.comparison?.rows ?? [], node => rowOf.get(node));
  app.append(
    el('header', { id: 'head' }, title, el('span', { class: 'group' }, older, newer),
      el('span', { class: 'group' }, button('up', 'Previous change', () => step(-1), { quiet: true }), button('down', 'Next change', () => step(1), { quiet: true }), position), note),
    el('div', { id: 'body' }, items, grid, map.node),
    el('footer', {}, ...[['← →', 'older, newer'], ['Space', 'add or remove a version, up to four'], ['B', 'make it the base'], ['N P', 'next, previous change']]
      .flatMap(([key, what]) => [el('kbd', { text: key }), el('span', { text: what })])));

  const place = hash => versions.findIndex(v => v.hash === hash);
  const letter = hash => LETTERS[state.picks.indexOf(hash)];
  const badge = hash => el('span', { class: `badge l${state.picks.indexOf(hash)}${hash === state.base ? ' fill' : ''}`, 'aria-hidden': 'true', text: letter(hash) });
  const nameOf = v => (v.hash === NOW ? 'Now' : shortHash(v.hash));

  function drawVersions() {
    const lanes = Math.max(1, ...versions.map(v => v.lane + 1), ...versions.flatMap(v => v.lines.map(l => l[1] + 1)));
    items.style.setProperty('--lanes', `${lanesWidth(lanes - 1)}px`);
    lines.setAttribute('width', lanesWidth(lanes - 1));
    lines.setAttribute('height', versions.length * ROW);
    drawLanes(lines, i => versions[i], 0, versions.length, ROW);
    items.replaceChildren(lines, ...versions.map((v, i) => {
      const picked = state.picks.includes(v.hash);
      return el('div', {
        class: `version${picked ? ' picked' : ''}${i === active ? ' active' : ''}`, role: 'option', id: `version-${i}`, 'aria-selected': String(picked),
        'aria-label': [picked && `${letter(v.hash)}${v.hash === state.base ? ', the base' : ''}`, v.subject, v.author, v.when, nameOf(v)].filter(Boolean).join(', '),
        title: v.author ? `${v.author}, ${v.stamp}` : v.subject,
      },
      el('span', { class: 'words' }, el('span', { class: 'subject', text: v.subject || '(no message)' }),
        el('span', { class: 'soft', text: [v.author, v.when].filter(Boolean).join(', ') || 'the file as it is now' })),
      el('button', { type: 'button', tabindex: -1, class: 'tick', 'aria-label': picked ? 'Remove from the comparison' : 'Add to the comparison', title: picked ? 'Remove from the comparison' : 'Add to the comparison', on: { click: e => { e.stopPropagation(); active = i; toggle(v.hash); } } },
        picked ? badge(v.hash) : el('span', { class: 'badge empty', text: '+' })));
    }));
    items.setAttribute('aria-activedescendant', `version-${active}`);
    const at = state.picks.map(place);
    older.disabled = !at.length || Math.max(...at) >= versions.length - 1;
    newer.disabled = !at.length || Math.min(...at) <= 0;
  }

  /** Oldest first, so A is always the oldest. The base stays the same version unless it was removed. */
  function choose(hashes, base) {
    state.picks = [...hashes].sort((a, b) => place(b) - place(a));
    state.base = state.picks.includes(base) ? base : state.picks[0] ?? null;
    state.change = 0;
    unfolded = new Set();
    save();
    drawVersions();
    compare();
  }
  function compare() {
    if (state.picks.length) { host.postMessage({ type: 'compare', versions: state.picks, base: state.base, has: shown?.id }); }
  }
  /** A version and the one before it, which is on another row when branches run side by side. */
  function pair(i) {
    const before = place(versions[i].parents[0]), next = before < 0 ? i + 1 : before;
    return next < versions.length ? [versions[next].hash, versions[i].hash] : [versions[i].hash];
  }
  /** One version next to the one before it, which is the base. */
  const alone = i => { state.opening = false; choose(pair(i)); };

  function toggle(hash) {
    state.opening = false;
    if (state.picks.includes(hash)) { if (state.picks.length > 1) { choose(state.picks.filter(p => p !== hash), state.base); } return; }
    if (state.picks.length === LETTERS.length) { note.textContent = 'Four versions is the most. Remove one first.'; return; }
    note.textContent = '';
    choose([...state.picks, hash], state.base);
  }

  /** Moves every chosen version one step, so the distance between them stays the same. */
  function move(by) {
    const to = state.picks.map(hash => place(hash) + by);
    if (!to.length || Math.min(...to) < 0 || Math.max(...to) >= versions.length) { return; }
    active = Math.min(...to);
    state.opening = false;
    choose(to.map(i => versions[i].hash), versions[place(state.base) + by].hash);
    document.getElementById(`version-${active}`)?.scrollIntoView({ block: 'nearest' });
  }

  function makeBase(hash) { if (state.picks.includes(hash) && hash !== state.base) { state.opening = false; state.base = hash; state.change = 0; save(); drawVersions(); compare(); } }

  // --- Side by side ---
  const SIGNS = { missing: ['−', 'not in this version'], added: ['+', 'added'], changed: ['~', 'changed'] };

  /** The line in pieces, with the part that differs marked. */
  function marked(text, range) {
    const [from, to] = range ?? [0, 0];
    return to > from ? [text.slice(0, from), el('mark', { text: text.slice(from, to) }), text.slice(to)] : [text];
  }

  function cell(row, k) {
    // The base is what the others are compared with, so none of its lines is marked.
    const text = row.text[k], diff = row.diff[k], base = k === shown.at;
    const kind = text === null ? 'missing' : base ? '' : !diff ? 'same' : row.text[shown.at] === null ? 'added' : 'changed';
    const [sign, meaning] = SIGNS[kind] ?? [''];
    return el('div', { class: `cell l${k} ${kind}` },
      el('span', { class: 'line', text: row.line[k] || '' }), el('span', { class: 'sign', text: sign, role: sign && 'img', 'aria-label': meaning }),
      el('span', { class: 'text' }, ...(text === null ? [] : marked(text, diff?.range))),
      text === null && el('span', { class: 'none', 'aria-hidden': 'true', text: `not in ${LETTERS[k]}` }));
  }

  function heading(hash, k) {
    const v = versions[place(hash)] ?? { hash, subject: '' }, base = hash === shown.base, changed = shown.comparison?.changed[k];
    const about = shown.problems ? '' : shown.absent[k] ? (base ? 'the base, without the file' : 'the file is not in this version') : base ? 'the base'
      : changed ? count(changed, 'line') + (changed === 1 ? ' differs' : ' differ') : shown.otherBytes[k] ? 'same text, but the bytes differ: an encoding difference'
        : shown.otherEnds[k] ? 'same lines, with different line endings' : 'same as the base';
    return el('div', { class: `heading l${k}${base ? ' base' : ''}` }, badge(hash),
      el('span', { class: 'words' }, el('span', { class: 'subject', text: `${nameOf(v)}${v.hash === NOW ? '' : ` ${v.subject}`}`, title: v.subject }),
        el('span', { class: 'soft', text: about, title: about })),
      !base && button(null, 'Make base', () => makeBase(hash)),
      !base && button('open', 'Open in the diff editor', () => host.postMessage({ type: 'diff', from: shown.base, to: hash }), { quiet: true }),
      base && button('open', 'Open this version', () => host.postMessage({ type: 'open', version: hash }), { quiet: true }));
  }

  function drawComparison() {
    const { versions: picks, comparison, problems } = shown, columns = `repeat(${picks.length}, minmax(0, 1fr))`;
    const top = grid.scrollTop, out = [el('div', { class: 'line-up headings' }, ...picks.map(heading))];
    pieces = [];
    if (problems) {
      out.push(...problems.flatMap((problem, k) => (problem ? [el('p', { class: 'warning problem', text: `${LETTERS[k]} can't be shown side by side: it ${problem}.` })] : [])));
    } else {
      const folds = new Map(comparison.folds.filter(f => !unfolded.has(f.row)).map(f => [f.row, f])), starts = new Map(comparison.hunks.map((h, i) => [h.row, i]));
      let block = [];
      const close = () => {
        if (!block.length) { return; }
        const node = el('div', { class: 'block' }, ...block);
        node.style.setProperty('--rows', block.length);
        out.push(node);
        pieces.push({ node, row: rowOf.get(block[0]), length: block.length });
        block = [];
      };
      for (let r = 0; r < comparison.rows.length;) {
        const fold = folds.get(r);
        if (fold) {
          close();
          out.push(el('button', { type: 'button', class: 'fold', text: `${count(fold.length, 'unchanged line')}. Show them`, on: { click: () => { unfolded.add(fold.row); drawComparison(); } } }));
          r += fold.length;
          continue;
        }
        const row = comparison.rows[r];
        const node = el('div', { class: 'line-up', id: starts.has(r) ? `change-${starts.get(r)}` : undefined }, ...picks.map((_, k) => cell(row, k)));
        rowOf.set(node, r);
        block.push(node);
        if (block.length === BLOCK) { close(); }
        r++;
      }
      close();
      if (!comparison.rows.length) { out.push(el('p', { class: 'soft problem', text: 'The file is empty in every version shown.' })); }
    }
    grid.style.setProperty('--columns', columns);
    grid.replaceChildren(...out);
    grid.scrollTop = top;
    grid.dataset.side = Math.min(grid.dataset.side ?? picks.length - 1, picks.length - 1);
    drawMap();
    showPosition();
  }

  function drawMap() {
    map.node.hidden = !shown?.comparison || shown.versions.length < 2;
    if (!map.node.hidden) { map.draw(shown.comparison.hunks, shown.versions.flatMap((_, k) => (k === shown.at ? [] : [k]))); }
  }

  function showPosition() {
    const total = shown?.comparison?.hunks.length ?? 0;
    position.textContent = !shown?.comparison || shown.versions.length < 2 ? '' : total ? `Change ${state.change + 1} of ${total}` : shown.otherBytes.some(Boolean) ? 'Only the encoding differs' : shown.otherEnds.some(Boolean) ? 'Only the line endings differ' : 'No differences';
  }

  function step(by) {
    const total = shown?.comparison?.hunks.length ?? 0;
    if (!total) { return; }
    state.change = (state.change + by + total) % total;
    show(state.change);
    showPosition();
    save();
  }
  function show(change) {
    document.getElementById(`change-${change}`)?.scrollIntoView({ block: 'center' });
  }

  items.addEventListener('click', e => {
    const node = e.target.closest('.version');
    if (!node) { return; }
    active = Number(node.id.slice('version-'.length));
    if (e.ctrlKey || e.metaKey) { toggle(versions[active].hash); } else { alone(active); }
  });
  items.addEventListener('keydown', e => {
    const to = { ArrowDown: active + 1, ArrowUp: active - 1, Home: 0, End: versions.length - 1 }[e.key];
    if (to !== undefined) { e.preventDefault(); active = Math.max(0, Math.min(versions.length - 1, to)); drawVersions(); document.getElementById(`version-${active}`)?.scrollIntoView({ block: 'nearest' }); }
    if (e.key === ' ') { e.preventDefault(); toggle(versions[active].hash); }
    if (e.key === 'Enter') { e.preventDefault(); alone(active); }
    if (e.key === 'b') { makeBase(versions[active].hash); }
  });
  document.addEventListener('keydown', e => {
    if (e.ctrlKey || e.metaKey || e.altKey) { return; }
    if (e.key === 'ArrowLeft') { e.preventDefault(); move(1); }
    if (e.key === 'ArrowRight') { e.preventDefault(); move(-1); }
    if (e.key === 'n') { step(1); }
    if (e.key === 'p') { step(-1); }
  });

  // The heights of lines out of view are only guessed until they are scrolled to.
  grid.addEventListener('scrollend', drawMap);
  new ResizeObserver(drawMap).observe(grid);
  window.addEventListener('message', ({ data }) => {
    if (data.type === 'versions') {
      const { hash } = versions[active] ?? {};
      versions = data.rows;
      title.textContent = data.name;
      note.textContent = data.limit ? `The newest ${count(data.limit, 'version')}. Older ones are not shown.` : !data.commits ? 'Git has no history for this file yet.'
        : versions.length === 1 ? 'This is the only version, so there is nothing to compare it with.' : '';
      active = Math.max(0, place(hash));
      if (!versions.length) { return; }
      // Without changes the file is the same as in the newest commit, so that takes the place of the top row.
      const newest = versions[0].hash, wanted = state.picks.map(pick => (pick === NOW && place(NOW) < 0 ? newest : pick));
      let kept = [...new Set(wanted)].filter(pick => place(pick) >= 0);
      if (state.opening || !kept.length || (kept.length === 1 && state.picks.length > 1)) { state.opening = true; active = 0; kept = pair(0); }
      if (kept.length === state.picks.length && kept.every(pick => state.picks.includes(pick))) { drawVersions(); compare(); } else { choose(kept, state.opening ? kept[0] : state.base); }
    }
    if (data.type === 'comparison' && data.versions.join() === state.picks.join() && data.base === state.base) {
      const first = !shown || shown.versions.join() !== data.versions.join() || shown.base !== data.base;
      shown = { ...data, at: data.versions.indexOf(data.base) };
      state.change = Math.min(state.change, Math.max(0, (data.comparison?.hunks.length ?? 1) - 1));
      drawComparison();
      if (first) { grid.scrollTop = 0; show(state.change); }
    }
    if (data.type === 'failed') { note.textContent = data.message; }
  });
  host.postMessage({ type: 'ready' });
}
