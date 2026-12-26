// The file history page: versions down the left, and the chosen ones lined up on the right.
'use strict';
{
  const ROW = 46;
  /** Rows are drawn in blocks of this many, so that the browser can skip those out of view. */
  const BLOCK = 100;
  const LETTERS = 'ABCD';
  const NOW = 'working-tree';
  const app = document.getElementById('history-app');
  /** `picks` are the chosen versions, oldest first. `base` is one of them. */
  const state = Object.assign({ picks: [], base: null, change: 0 }, host.getState());
  const save = () => host.setState(state);
  let versions = [], shown = null, unfolded = new Set(), active = 0;

  const title = el('h1'), note = el('span', { class: 'soft', role: 'status' });
  const older = button('left', 'Older', () => move(1), { title: 'Move to the older version (Left arrow)' });
  const newer = button('right', 'Newer', () => move(-1), { title: 'Move to the newer version (Right arrow)' });
  const position = el('span', { class: 'soft', role: 'status' });
  const lines = svg('svg', { class: 'lines', 'aria-hidden': 'true' });
  const items = el('div', { id: 'versions', role: 'listbox', tabindex: 0, 'aria-multiselectable': 'true', 'aria-label': 'Versions of the file, newest first' });
  const grid = el('div', { id: 'grid', tabindex: 0, role: 'region', 'aria-label': 'Versions side by side' });
  app.append(
    el('header', { id: 'head' }, title, el('span', { class: 'group' }, older, newer),
      el('span', { class: 'group' }, button('up', 'Previous change', () => step(-1), { quiet: true }), button('down', 'Next change', () => step(1), { quiet: true }), position), note),
    el('div', { id: 'body' }, items, grid),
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
        el('span', { class: 'soft', text: [v.author, v.when].filter(Boolean).join(', ') || 'the file as it is in the editor' })),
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
    if (state.picks.length) { host.postMessage({ type: 'compare', versions: state.picks, base: state.base }); }
  }
  /** One version next to the one before it, which is the base. */
  const alone = i => choose(i + 1 < versions.length ? [versions[i + 1].hash, versions[i].hash] : [versions[i].hash]);

  function toggle(hash) {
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
    choose(to.map(i => versions[i].hash), versions[place(state.base) + by].hash);
    document.getElementById(`version-${active}`)?.scrollIntoView({ block: 'nearest' });
  }

  function makeBase(hash) { if (state.picks.includes(hash) && hash !== state.base) { state.base = hash; state.change = 0; save(); drawVersions(); compare(); } }

  // --- Side by side ---
  function cell(row, k) {
    const text = row.text[k], diff = row.diff[k], onlyHere = diff && row.text[shown.at] === null, gone = diff && text === null;
    const body = el('span', { class: 'text' });
    if (gone) { body.textContent = ''; }
    else if (diff?.range) { const [from, to] = diff.range; body.append(text.slice(0, from), ...(to > from ? [el('mark', { text: text.slice(from, to) })] : []), text.slice(to)); }
    else { body.textContent = text ?? ''; }
    return el('div', { class: `cell l${k}${gone ? ' missing' : onlyHere ? ' added' : diff ? ' changed' : ''}` },
      el('span', { class: 'line', text: row.line[k] || '' }), el('span', { class: 'sign', text: gone ? '−' : onlyHere ? '+' : diff ? '~' : '', 'aria-label': gone ? 'missing' : onlyHere ? 'added' : diff ? 'changed' : undefined }), body);
  }

  function heading(hash, k) {
    const v = versions[place(hash)] ?? { hash, subject: '' }, base = hash === shown.base, changed = shown.comparison?.changed[k];
    return el('div', { class: `heading l${k}${base ? ' base' : ''}` }, badge(hash),
      el('span', { class: 'words' }, el('span', { class: 'subject', text: `${nameOf(v)}${v.hash === NOW ? '' : ` ${v.subject}`}`, title: v.subject }),
        el('span', { class: 'soft', text: shown.problems ? '' : base ? 'the base' : changed ? count(changed, 'line') + (changed === 1 ? ' differs' : ' differ') : 'same as the base' })),
      !base && button(null, 'Make base', () => makeBase(hash)),
      !base && button('open', 'Open in the diff editor', () => host.postMessage({ type: 'diff', from: shown.base, to: hash }), { quiet: true }),
      base && button('open', 'Open this version', () => host.postMessage({ type: 'open', version: hash }), { quiet: true }));
  }

  function drawComparison() {
    const { versions: picks, comparison, problems } = shown, columns = `repeat(${picks.length}, minmax(0, 1fr))`;
    const top = grid.scrollTop, out = [el('div', { class: 'line-up headings' }, ...picks.map(heading))];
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
        block.push(el('div', { class: 'line-up', id: starts.has(r) ? `change-${starts.get(r)}` : undefined }, ...picks.map((_, k) => cell(row, k))));
        if (block.length === BLOCK) { close(); }
        r++;
      }
      close();
      if (!comparison.rows.length) { out.push(el('p', { class: 'soft problem', text: 'The file is empty in every version shown.' })); }
    }
    grid.style.setProperty('--columns', columns);
    grid.replaceChildren(...out);
    grid.scrollTop = top;
    showPosition();
  }

  function showPosition() {
    const total = shown?.comparison?.hunks.length ?? 0;
    position.textContent = !shown?.comparison || shown.versions.length < 2 ? '' : total ? `Change ${state.change + 1} of ${total}` : 'No differences';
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

  window.addEventListener('message', ({ data }) => {
    if (data.type === 'versions') {
      versions = data.rows;
      title.textContent = data.name;
      note.textContent = data.limit ? `The newest ${count(data.limit, 'version')}. Older ones are not shown.` : versions.length ? '' : 'Git has no history for this file yet.';
      const kept = state.picks.filter(hash => place(hash) >= 0);
      active = Math.min(active, Math.max(0, versions.length - 1));
      if (kept.length) { drawVersions(); if (kept.length !== state.picks.length) { choose(kept, state.base); } else { compare(); } }
      else if (versions.length) { active = versions.length > 2 && versions[0].hash === NOW ? 1 : 0; alone(active); }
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
