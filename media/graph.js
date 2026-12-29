// The graph window's page. Only the rows in view exist in the page. The rest are asked for as they are scrolled to.
'use strict';
{
  const ROW = 30;
  const PAGE = 200;
  const SPARE = 12;
  const app = document.getElementById('graph-app');

  /** Hashes, not positions, are what lasts when the graph is read again. */
  const state = Object.assign({ top: 0, selected: null, row: -1, marked: null, open: false, query: '' }, host.getState());
  const save = () => host.setState(state);
  let info = null, total = 0, lanes = 1, rows = [], found = null, foundAt = -1;
  let asked = new Set(), drawn = new Map(), timer;

  // --- The parts of the page ---
  const repository = button('down', 'Repository', () => host.postMessage({ type: 'pickRepository' }));
  const filters = createFilters((chosen, turn) => host.postMessage({ type: 'filter', filters: chosen, turn }));
  const scopeName = el('strong'), scopeIcon = el('span', { class: 'kind' });
  const up = button('up', 'Up', () => host.postMessage({ type: 'up', hash: state.selected ?? undefined }), { hidden: true });
  const scope = el('div', { id: 'scope', role: 'status', hidden: true }, scopeIcon, el('span', {}, el('span', { text: 'Only commits that changed ' }), scopeName),
    up, button('branch', 'Show Whole Repository', () => host.postMessage({ type: 'wholeRepository', hash: state.selected ?? undefined })));
  const search = el('input', { type: 'search', id: 'search', placeholder: 'Search message, author or hash', 'aria-label': 'Search message, author or hash', maxlength: 200, value: state.query });
  const result = el('span', { class: 'soft', role: 'status' });
  const steps = el('span', { class: 'group', hidden: true }, button('up', 'Previous match', () => step(-1), { quiet: true }), button('down', 'Next match', () => step(1), { quiet: true }));
  const place = el('span', { class: 'place' });
  const command = name => () => host.postMessage({ type: 'command', command: name });
  const remote = [button('fetch', 'Fetch', command('fetch')), button('down', 'Pull', command('pull')), button('up', 'Push', command('push'))];
  const banner = el('div', { id: 'banner', role: 'alert', hidden: true });
  const problem = el('div', { id: 'problem', class: 'warning', role: 'alert', hidden: true });
  const lines = svg('svg', { class: 'lines', 'aria-hidden': 'true' });
  const canvas = el('div', { id: 'canvas', role: 'presentation' });
  const list = el('div', { id: 'list', role: 'listbox', tabindex: 0, 'aria-label': 'Commits, newest first' }, canvas);
  const emptyText = el('p', { class: 'soft', text: 'Reading the repository…' });
  const clear = button('close', 'Clear All Filters', () => filters.clear(), { hidden: true });
  const empty = el('div', { id: 'empty' }, emptyText, clear);
  const side = el('aside', { id: 'side', class: 'details', 'aria-label': 'Details', hidden: true });
  const foot = el('span', { role: 'status' });
  const details = createDetails(side, { close: closeDetails, goTo: hash => host.postMessage({ type: 'reveal', hash }), context: refContext, command });
  canvas.append(lines);
  app.append(
    el('header', { id: 'head' }, repository, el('span', { class: 'group search' }, search, result, steps), place,
      el('span', { class: 'group', role: 'group', 'aria-label': 'Remote' }, ...remote), button('refresh', 'Refresh', () => host.postMessage({ type: 'refresh' }), { quiet: true }), filters.node, scope),
    banner, problem,
    el('div', { id: 'body' }, el('div', { id: 'main' }, list, empty), side),
    el('footer', {}, foot, el('span', { class: 'keys' }, ...[['↑ ↓', 'move'], ['Enter', 'details'], ['Space', 'mark to compare'], ['M', 'menu'], ['/', 'search']]
      .flatMap(([key, what]) => [el('kbd', { text: key }), el('span', { text: what })]))));

  // --- Rows ---
  const root = () => info?.root;
  /** The file or folder that the graph is of, as it is written on the page. A folder ends with a slash. */
  const only = () => info.file ?? (info.folder && `${info.folder}/`);
  function refContext(ref) {
    const known = rows.flatMap(row => row?.labels ?? []).find(label => label.kind === ref.kind && label.name === ref.name) ?? ref;
    return { webviewSection: ref.kind, root: root(), name: ref.name, kind: ref.kind, hash: state.selected, current: Boolean(known.current), replaceable: Boolean(known.replaceable) };
  }
  const chip = (label, row) => el('span', {
    class: `chip ${label.kind} c${row.colour}${label.current ? ' current' : ''}`, title: `${{ branch: 'Branch', remote: 'Remote branch', tag: 'Tag' }[label.kind]} ${label.name}${label.current ? ', checked out' : ''}`,
    context: { webviewSection: label.kind, root: root(), name: label.name, kind: label.kind, hash: row.hash, current: label.current, replaceable: label.replaceable },
  }, icon(label.kind), el('span', { text: label.name }));

  const MOST_CHIPS = 3;
  function drawRow(i) {
    const row = rows[i], top = `${i * ROW}px`;
    if (!row) {
      const waiting = el('div', { class: 'row waiting', role: 'option', id: `row-${i}`, 'aria-label': 'Loading' });
      waiting.style.top = top;
      return waiting;
    }
    const selected = row.hash === state.selected, marked = row.hash === state.marked, extra = row.labels.length - MOST_CHIPS;
    const words = [row.subject, row.pull && `in pull request ${row.pull}`, row.kind === 'stash' ? 'stash' : row.parents.length > 1 && 'merge', row.head && 'checked out', ...row.labels.map(l => `${l.kind} ${l.name}`),
      row.author && `by ${row.author}`, row.when, row.kind === 'commit' && shortHash(row.hash), marked && 'marked to compare'].filter(Boolean).join(', ');
    const node = el('div', {
      class: `row c${row.colour} ${row.kind}${selected ? ' selected' : ''}${marked ? ' marked' : ''}${row.head ? ' head' : ''}${found && !found.has(i) ? ' other' : ''}`,
      role: 'option', id: `row-${i}`, 'aria-selected': String(selected), 'aria-setsize': total, 'aria-posinset': i + 1, 'aria-label': words,
      // The actions on uncommitted changes are for every file, so the graph of one file or folder doesn't offer them.
      context: { webviewSection: row.kind === 'changes' && only() ? 'fileChanges' : row.kind, root: root(), ...(row.kind !== 'changes' && { hash: row.hash }) },
    },
    el('span', { class: 'what' }, marked && el('span', { class: 'mark', text: 'Compare' }), row.kind === 'stash' && el('span', { class: 'chip stash' }, icon('stash'), el('span', { text: 'stash' })),
      ...row.labels.slice(0, MOST_CHIPS).map(label => chip(label, row)), extra > 0 && el('span', { class: 'chip', title: row.labels.slice(MOST_CHIPS).map(l => l.name).join('\n'), text: `+${extra}` }),
      row.pull && el('span', { class: 'chip inpull', text: `#${row.pull}`, title: `In pull request #${row.pull}` }),
      el('span', { class: 'subject', text: row.subject || '(no message)' })),
    row.author && el('span', { class: 'who', title: `${row.author}, ${row.email}` }, avatar(row.author), el('span', { class: 'name', text: row.author })),
    el('span', { class: 'when', text: row.when, title: row.stamp }), el('code', { class: 'hash', text: row.kind === 'changes' ? '' : shortHash(row.hash) }));
    node.style.top = top;
    return node;
  }

  function view() {
    const first = Math.max(0, Math.floor(list.scrollTop / ROW) - SPARE);
    return [first, Math.min(total, Math.ceil((list.scrollTop + list.clientHeight) / ROW) + SPARE)];
  }

  /** Draws what is in view. `again` also redraws rows that are already there. */
  function draw(again = false) {
    const [first, last] = view();
    for (const [i, node] of drawn) { if (again || i < first || i >= last || (node.classList.contains('waiting') && rows[i])) { node.remove(); drawn.delete(i); } }
    for (let i = first; i < last; i++) {
      if (!rows[i]) { ask(i); }
      if (!drawn.has(i)) { const node = drawRow(i); drawn.set(i, node); canvas.append(node); }
    }
    drawLanes(lines, i => rows[i], first, last + 1, ROW);
    if (state.row >= first && state.row < last) { list.setAttribute('aria-activedescendant', `row-${state.row}`); } else { list.removeAttribute('aria-activedescendant'); }
  }

  function ask(i) {
    const from = i - (i % PAGE);
    if (!asked.has(from)) { asked.add(from); host.postMessage({ type: 'rows', from }); }
  }

  function take(from, some) {
    some.forEach((row, i) => {
      rows[from + i] = row;
      lanes = Math.max(lanes, row.lane + 1, ...row.lines.map(line => Math.max(line[0], line[1]) + 1));
    });
    app.style.setProperty('--lanes', `${lanesWidth(lanes - 1)}px`);
    lines.setAttribute('width', lanesWidth(lanes - 1));
  }

  const shownCount = () => `${count(info.commits, 'commit')}${only() ? ` changed ${only()}` : info.picked ? (info.commits === 1 ? ' matches the filters' : ' match the filters') : ''}`;

  function resize() {
    canvas.style.height = `${total * ROW}px`;
    lines.setAttribute('height', total * ROW);
    empty.hidden = total > 0;
    list.hidden = total === 0;
    const thing = info.file ? 'file' : 'folder';
    emptyText.textContent = info.filtered ? (info.done ? info.note ?? 'No commits match the filters.' : 'Looking for commits that match…') : only() ? (info.done ? `No commit has changed this ${thing} yet.` : `Reading the history of this ${thing}…`) : 'There are no commits yet.';
    clear.hidden = !info.filtered || !info.done;
    foot.textContent = !total ? '' : info.limit ? `${info.picked || only() ? `${shownCount()}, from the newest ${count(info.limit, 'commit')}` : `The newest ${count(info.limit, 'commit')}`}. Older ones are not shown.` : `${shownCount()}${info.done ? '' : ', still reading'}${info.note ? `. ${info.note}` : ''}`;
  }

  function scrollTo(i) {
    const top = i * ROW, { scrollTop, clientHeight } = list;
    if (top < scrollTop + ROW || top + 2 * ROW > scrollTop + clientHeight) { list.scrollTop = top - clientHeight / 2; }
  }

  // --- Selecting ---
  function select(i, { hash = rows[i]?.hash, open = state.open, soon = false } = {}) {
    if (hash === undefined || i < 0 || i >= total) { return; }
    Object.assign(state, { selected: hash, row: i, open });
    scrollTo(i);
    draw(true);
    save();
    clearTimeout(timer);
    if (open) { timer = setTimeout(showDetails, soon ? 120 : 0); }
  }

  function showDetails() {
    side.hidden = false;
    if (!side.childElementCount) { details.busy(); }
    const against = state.marked && state.marked !== state.selected ? state.marked : undefined;
    host.postMessage({ type: 'show', hash: state.selected, against });
    draw();
  }

  function closeDetails() {
    const focused = side.contains(document.activeElement);
    state.open = false;
    side.hidden = true;
    side.replaceChildren();
    host.postMessage({ type: 'closeDetails' });
    if (focused) { list.focus(); }
    draw();
    save();
  }

  function mark(hash) {
    state.marked = state.marked === hash ? null : hash;
    draw(true);
    save();
    if (state.open && state.selected) { showDetails(); }
  }

  // --- Searching ---
  const matches = n => `${n.toLocaleString('en')} ${n === 1 ? 'match' : 'matches'}`;

  function look() {
    clearTimeout(look.timer);
    state.query = search.value;
    save();
    if (!search.value.trim()) { found = null; foundAt = -1; result.textContent = ''; steps.hidden = true; draw(true); return; }
    look.timer = setTimeout(() => host.postMessage({ type: 'search', text: search.value }), 150);
  }

  function step(by) {
    if (!found?.size) { return; }
    const places = [...found];
    foundAt = foundAt < 0 ? (by > 0 ? 0 : places.length - 1) : (foundAt + by + places.length) % places.length;
    result.textContent = `${(foundAt + 1).toLocaleString('en')} of ${matches(places.length)}`;
    goTo(places[foundAt]);
  }

  /** Selects a row that may not have been loaded yet. */
  let going;
  function goTo(i, open = state.open) {
    if (rows[i]) { going = undefined; select(i, { open }); return; }
    going = { i, open };
    scrollTo(i);
    ask(i);
  }

  // --- Listening ---
  list.addEventListener('scroll', () => { state.top = list.scrollTop; requestAnimationFrame(() => draw()); }, { passive: true });
  list.addEventListener('scrollend', save);
  list.addEventListener('click', e => {
    const node = e.target.closest('.row'), i = node ? Number(node.id.slice(4)) : -1;
    if (!rows[i]) { return; }
    if ((e.ctrlKey || e.metaKey) && state.selected && state.selected !== rows[i].hash) { state.marked = state.selected; }
    select(i, { open: true });
  });
  list.addEventListener('contextmenu', e => {
    const node = e.target.closest('.row'), i = node ? Number(node.id.slice(4)) : -1;
    if (e.isTrusted && rows[i]) { select(i); }
  });
  list.addEventListener('keydown', e => {
    const page = Math.max(1, Math.floor(list.clientHeight / ROW) - 1), at = state.row < 0 ? -1 : state.row;
    const to = { ArrowDown: at + 1, ArrowUp: at - 1, PageDown: at + page, PageUp: at - page, Home: 0, End: total - 1 }[e.key];
    if (to !== undefined && !e.metaKey && !e.ctrlKey) { e.preventDefault(); const i = Math.min(total - 1, Math.max(0, to)); if (rows[i]) { select(i, { soon: true }); } else { goTo(i); } return; }
    if (at < 0 || !rows[at]) { return; }
    if (e.key === 'Enter') { e.preventDefault(); select(at, { open: true }); }
    else if (e.key === ' ') { e.preventDefault(); mark(rows[at].hash); }
    else if (e.key === 'p' && !e.metaKey && !e.ctrlKey && rows[at].parents.length) { host.postMessage({ type: 'reveal', hash: rows[at].parents[0] }); }
    else if (wantsMenu(e)) { e.preventDefault(); scrollTo(at); const node = document.getElementById(`row-${at}`); if (node) { openMenu(node); } }
  });
  search.addEventListener('input', look);
  search.addEventListener('keydown', e => {
    if (e.key === 'Enter') { e.preventDefault(); step(e.shiftKey ? -1 : 1); }
    if (e.key === 'Escape') { search.value = ''; look(); list.focus(); e.stopPropagation(); }
    if (e.key === 'ArrowDown') { e.preventDefault(); list.focus(); }
  });
  document.addEventListener('keydown', e => {
    const typing = e.target.matches('input');
    if ((e.key === '/' && !typing) || (e.key === 'f' && (e.ctrlKey || e.metaKey))) { e.preventDefault(); search.focus(); search.select(); }
    if (e.key === 'Escape' && !typing && !e.defaultPrevented) { if (state.open) { closeDetails(); } else if (state.marked) { mark(state.marked); } }
  });
  new ResizeObserver(() => { if (info) { draw(); } }).observe(list);

  function showBanner() {
    const { operation, conflicts } = info;
    banner.hidden = !operation;
    if (!operation) { return; }
    banner.replaceChildren(
      el('span', { text: `A ${operation} is in progress. ${conflicts ? `${count(conflicts, 'file')} ${conflicts === 1 ? 'has' : 'have'} conflicts: fix and stage, then continue.` : 'There are no conflicts left.'}` }),
      button(null, 'Continue', command('continueOperation'), { disabled: conflicts > 0 }), ...(operation === 'merge' ? [] : [button(null, 'Skip Commit...', command('skipCommit'))]),
      button(null, 'Abort...', command('abortOperation')));
  }

  function showHead() {
    const { status } = info;
    repository.hidden = !info.several;
    repository.lastChild.textContent = info.repository;
    filters.update(info);
    filters.showLabels(info.gitHub);
    filters.showFiles(!info.file);
    scope.hidden = !only();
    // At the top of the repository, the next step up is the whole of it, which has its own button.
    up.hidden = !info.up;
    if (info.up) { up.lastChild.textContent = `Up to ${info.up}/`; }
    if (only()) { scopeName.textContent = only(); scopeIcon.replaceChildren(icon(info.file ? 'file' : 'folder')); }
    place.replaceChildren(...[el('strong', { text: status.branch ?? (status.detached ? 'No branch checked out' : '') }),
      status.ahead > 0 && el('span', { text: `↑${status.ahead}` }), status.behind > 0 && el('span', { text: `↓${status.behind}` })].filter(Boolean));
    place.title = status.text;
    remote.forEach(node => { node.disabled = !info.hasRemote; });
  }

  const receive = {
    reset(message) {
      info = message;
      total = message.total;
      rows = [];
      lanes = 1;
      asked = new Set([0]);
      found = null;
      drawn.forEach(node => node.remove());
      drawn = new Map();
      problem.hidden = true;
      take(0, message.rows);
      resize();
      showHead();
      showBanner();
      list.scrollTop = state.top;
      draw();
      if (state.query) { search.value = state.query; host.postMessage({ type: 'search', text: state.query }); }
      if (state.selected) { host.postMessage({ type: 'locate', hash: state.selected }); }
    },
    total(message) {
      if (message.generation !== info?.generation) { return; }
      Object.assign(info, { done: true, limit: message.limit, commits: message.commits });
      total = message.total;
      const { top } = state;
      resize();
      if (list.scrollTop !== top) { list.scrollTop = top; }
      draw();
    },
    rows(message) {
      if (message.generation !== info?.generation) { return; }
      take(message.from, message.rows);
      draw();
      if (going && rows[going.i]) { goTo(going.i, going.open); }
    },
    found(message) {
      if (message.text !== search.value) { return; }
      found = new Set(message.rows);
      foundAt = -1;
      steps.hidden = !found.size;
      result.textContent = matches(found.size);
      draw(true);
    },
    /** The selected commit after the graph was read again. */
    located({ hash, row }) {
      if (hash !== state.selected) { return; }
      if (row < 0) { state.selected = null; state.row = -1; if (state.open) { closeDetails(); } draw(true); return; }
      state.row = row;
      draw(true);
      if (state.open) { showDetails(); }
    },
    reveal({ hash, row, details: open }) {
      state.selected = hash;
      goTo(row, open || state.open);
      list.focus();
    },
    mark({ hash }) { if (state.marked !== hash) { mark(hash); } },
    filters: message => filters.update(message),
    choices: message => filters.choices(message),
    failed({ message }) { problem.hidden = false; problem.textContent = message; },
  };
  window.addEventListener('message', ({ data }) => { (Object.hasOwn(receive, data.type) ? receive[data.type] : details.receive)(data); });
  host.postMessage({ type: 'ready' });
}
