// The row of filters above the graph. Each opens a list to search and tick, or a calendar.
'use strict';

const LISTS = {
  branches: { icon: 'branch', none: 'All branches', many: 'branches', search: 'Search branches' },
  tags: { icon: 'tag', none: 'Tags', many: 'tags', search: 'Search tags' },
  users: { icon: 'user', none: 'Users', many: 'users', search: 'Search names and emails' },
  dates: { icon: 'calendar', none: 'Dates' },
  paths: { icon: 'file', none: 'Files', many: 'files or folders', search: 'Search files and folders' },
  pulls: { icon: 'pull', none: 'Pull requests', many: 'pull requests', search: 'Search numbers and messages' },
  labels: { icon: 'label', none: 'Labels', many: 'labels', search: 'Search labels' },
};
const QUICK = [['Today', 1], ['Last 7 days', 7], ['Last 30 days', 30], ['Last 90 days', 90]];

const two = n => String(n).padStart(2, '0');
const dayOf = date => `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
/** The day, or undefined for something like 2026-02-30. */
function dateOf(day) {
  const parts = /^(\d{4})-(\d\d)-(\d\d)$/.exec(day.trim())?.slice(1).map(Number), date = parts && new Date(parts[0], parts[1] - 1, parts[2]);
  return date && parts[0] >= 1970 && dayOf(date) === day.trim() ? date : undefined;
}

/** `change(filters, turn)` is called with all the filters when any of them changes. The answer has the same `turn`. */
function createFilters(change) {
  let filters = { branches: [], tags: [], users: [], paths: [], pulls: [], labels: [] }, open = null, turn = 0;
  const parts = {};
  const clearAll = button('close', 'Clear All', () => { shut(); set(Object.fromEntries(Object.keys(LISTS).filter(name => name !== 'dates').map(name => [name, []]))); parts.branches.main.focus(); });
  const panel = el('div', { class: 'popover', role: 'dialog', hidden: true });
  const node = el('div', { id: 'filters', role: 'group', 'aria-label': 'Filters' });
  for (const [name, about] of Object.entries(LISTS)) {
    const main = button(about.icon, about.none, () => (open === name ? shut(true) : show(name)), { 'aria-haspopup': 'dialog', 'aria-expanded': 'false' });
    const clear = button('close', `Clear ${about.many ?? 'dates'}`, () => { shut(); clearOne(name); main.focus(); }, { quiet: true, hidden: true });
    parts[name] = { main, clear, box: el('span', { class: 'filter' }, main, clear) };
    node.append(parts[name].box);
  }
  parts.labels.box.hidden = true;
  node.append(clearAll, panel);

  const words = {
    users: name => name.replace(/ <[^<]*>$/, ''), pulls: n => `#${n}`, paths: path => path.replace(/^.*\/(?=.)/, ''),
    dates: ({ last, from, to }) => (last === 1 ? 'Today' : last ? `Last ${last} days` : from && to ? (from === to ? from : `${from} to ${to}`) : from ? `Since ${from}` : `Until ${to}`),
  };
  const isOn = name => (name === 'dates' ? Boolean(filters.dates) : filters[name].length > 0);

  function draw() {
    for (const [name, about] of Object.entries(LISTS)) {
      const { main, clear, box } = parts[name], on = isOn(name), picked = name === 'dates' ? (on ? [filters.dates] : []) : filters[name];
      main.lastChild.textContent = !on ? about.none : picked.length > 1 ? `${picked.length} ${about.many}` : words[name]?.(picked[0]) ?? picked[0];
      main.title = on && name !== 'dates' ? picked.map(value => (name === 'pulls' ? `#${value}` : value)).join('\n') : '';
      if (on) { main.setAttribute('aria-label', `${about.none}: ${main.lastChild.textContent}`); } else { main.removeAttribute('aria-label'); }
      box.classList.toggle('on', on);
      clear.hidden = !on;
    }
    clearAll.hidden = !Object.keys(LISTS).some(isOn);
  }

  function set(to) {
    filters = to;
    draw();
    change(to, ++turn);
  }
  function clearOne(name) { const { dates, ...rest } = filters; set(name === 'dates' ? rest : { ...filters, [name]: [] }); }

  // --- The panel under a filter ---
  function show(name) {
    shut();
    open = name;
    const { main } = parts[name];
    main.setAttribute('aria-expanded', 'true');
    panel.setAttribute('aria-label', `Filter by ${LISTS[name].many ?? 'dates'}`);
    panel.hidden = false;
    const focus = name === 'dates' ? showDates() : showList(name);
    panel.style.top = `${main.offsetTop + main.offsetHeight + 4}px`;
    panel.style.left = `${Math.max(8, Math.min(main.offsetLeft, node.offsetLeft + node.clientWidth - panel.offsetWidth))}px`;
    focus.focus();
  }

  function shut(back = false) {
    if (!open) { return; }
    const { main } = parts[open];
    open = null;
    main.setAttribute('aria-expanded', 'false');
    panel.hidden = true;
    panel.replaceChildren();
    if (back) { main.focus(); }
  }

  let list;
  function showList(name) {
    const search = el('input', {
      type: 'text', class: 'find', placeholder: LISTS[name].search, maxlength: 200, spellcheck: 'false', autocomplete: 'off',
      role: 'combobox', 'aria-label': LISTS[name].search, 'aria-expanded': 'true', 'aria-controls': 'choices', 'aria-autocomplete': 'list',
    });
    const options = el('div', { id: 'choices', role: 'listbox', 'aria-multiselectable': 'true', 'aria-label': LISTS[name].none });
    list = { name, search, options, status: el('p', { class: 'soft', role: 'status', text: name === 'labels' ? 'Asking GitHub…' : 'Loading…' }), offer: el('div', { class: 'buttons' }), choices: [], at: -1 };
    const mine = list;
    const ask = (again = false) => host.postMessage({ type: 'choices', filter: name, text: search.value, ask: again });
    list.ask = ask;
    search.addEventListener('input', () => { clearTimeout(mine.timer); mine.timer = setTimeout(ask, 120); });
    search.addEventListener('keydown', e => {
      const last = mine.choices.length - 1, to = { ArrowDown: Math.min(last, mine.at + 1), ArrowUp: Math.max(0, mine.at - 1), PageDown: Math.min(last, mine.at + 8), PageUp: Math.max(0, mine.at - 8) }[e.key];
      if (to !== undefined && last >= 0) { e.preventDefault(); point(to); }
      if (e.key === 'Enter' && mine.choices[mine.at]) { e.preventDefault(); toggle(mine.at); }
    });
    options.addEventListener('mousedown', e => { e.preventDefault(); search.focus(); }); // The arrow keys carry on from the one that was clicked.
    options.addEventListener('click', e => { const option = e.target.closest('[role=option]'); if (option) { point([...options.querySelectorAll('[role=option]')].indexOf(option)); toggle(mine.at); } });
    panel.replaceChildren(search, options, mine.status, mine.offer);
    ask();
    return search;
  }

  function point(i) {
    list.options.querySelectorAll('[role=option]')[list.at]?.classList.remove('active');
    list.at = i;
    const option = list.options.querySelectorAll('[role=option]')[i];
    if (!option) { list.search.removeAttribute('aria-activedescendant'); return; }
    option.classList.add('active');
    option.scrollIntoView({ block: 'nearest' });
    list.search.setAttribute('aria-activedescendant', option.id);
  }

  function toggle(i) {
    const { name, choices, options } = list, { value } = choices[i], on = !filters[name].includes(value);
    options.querySelectorAll('[role=option]')[i].setAttribute('aria-selected', String(on));
    set({ ...filters, [name]: on ? [...filters[name], value] : filters[name].filter(other => other !== value) });
  }

  /** What there is to choose from. */
  function choices(message) {
    if (open !== message.filter || message.text !== list.search.value) { return; }
    list.choices = message.list;
    list.options.replaceChildren(...list.choices.flatMap(({ value, label, detail, group }, i) => [group && group !== list.choices[i - 1]?.group && el('div', { class: 'heading', role: 'presentation', text: group }), el('div', { role: 'option', id: `choice-${i}`, 'aria-selected': String(filters[message.filter].includes(value)), title: detail ? `${label}, ${detail}` : label },
      el('span', { class: 'tick', 'aria-hidden': 'true' }), el('span', { class: 'name', text: label }), detail && el('span', { class: 'soft', text: detail }))].filter(Boolean)));
    point(list.choices.length ? 0 : -1);
    list.status.textContent = [message.more ? `${message.more.toLocaleString('en')} more. Type to find them.` : !list.choices.length && !message.note ? 'Nothing matches.' : '', message.note].filter(Boolean).join(' ');
    list.offer.replaceChildren(...(message.offer ? [button('pull', message.offer === 'signIn' ? 'Sign In to GitHub' : 'Try Again', () => { list.status.textContent = 'Asking GitHub…'; list.ask(true); list.search.focus(); })] : []));
  }

  function showDates() {
    let end = 'from', shown;
    const problem = el('p', { class: 'warning', role: 'alert' }), month = el('strong', { 'aria-live': 'polite' }), grid = el('div', { class: 'days', role: 'grid' });
    const inputs = Object.fromEntries(['from', 'to'].map(name => [name, el('input', { type: 'text', class: 'find', placeholder: '2026-01-31', maxlength: 10, 'aria-label': name === 'from' ? 'From, as year-month-day' : 'To, as year-month-day' })]));
    const quick = QUICK.map(([text, last]) => button(null, text, () => put({ last }), { 'aria-pressed': 'false' }));
    const year = button(null, 'This year', () => put({ from: `${new Date().getFullYear()}-01-01` }));
    const put = dates => {
      const { dates: _, ...rest } = filters;
      set(dates.last || dates.from || dates.to ? { ...rest, dates } : rest);
      problem.textContent = '';
      fill();
    };
    const range = () => { const { from, to } = filters.dates ?? {}; return { ...(from && { from }), ...(to && { to }) }; };
    /** Sets one end, and lets go of the other if they are now the wrong way round. */
    function pick(name, day) {
      const dates = { ...range(), [name]: day };
      if (dates.from > dates.to) { delete dates[name === 'from' ? 'to' : 'from']; }
      end = name === 'from' ? 'to' : 'from';
      put(dates);
    }
    function fill() {
      const dates = range(), last = filters.dates?.last;
      for (const [name, input] of Object.entries(inputs)) { input.value = dates[name] ?? ''; input.removeAttribute('aria-invalid'); input.classList.toggle('next', name === end); }
      quick.forEach((node_, i) => node_.setAttribute('aria-pressed', String(last === QUICK[i][1])));
      days();
    }
    function days(focus = false) {
      const first = new Date(shown.getFullYear(), shown.getMonth(), 1), today = dayOf(new Date()), { from, to } = range(), at = dayOf(shown);
      month.textContent = first.toLocaleDateString('en', { month: 'long', year: 'numeric' });
      grid.setAttribute('aria-label', month.textContent);
      const start = new Date(first.getFullYear(), first.getMonth(), 1 - (first.getDay() + 6) % 7), rows = [];
      for (let week = 0; week < 6; week++) {
        rows.push(el('div', { role: 'row' }, ...Array.from({ length: 7 }, (_, i) => {
          const date = new Date(start.getFullYear(), start.getMonth(), start.getDate() + week * 7 + i), day = dayOf(date), inside = (from || to) && day >= (from ?? '') && day <= (to ?? '9');
          return el('span', { role: 'gridcell', 'aria-selected': String(Boolean(inside)) }, el('button', {
            type: 'button', text: String(date.getDate()), 'data-day': day, tabindex: day === at ? 0 : -1, 'aria-label': date.toLocaleDateString('en', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }),
            class: `${date.getMonth() === first.getMonth() ? '' : 'other'}${inside ? ' inside' : ''}${day === from || day === to ? ' end' : ''}`, 'aria-current': day === today && 'date',
          }));
        })));
      }
      grid.replaceChildren(el('div', { role: 'row', class: 'soft' }, ...[['Mo', 'Monday'], ['Tu', 'Tuesday'], ['We', 'Wednesday'], ['Th', 'Thursday'], ['Fr', 'Friday'], ['Sa', 'Saturday'], ['Su', 'Sunday']].map(([text, name]) => el('span', { role: 'columnheader', 'aria-label': name, text }))), ...rows);
      if (focus) { grid.querySelector('[tabindex="0"]').focus(); }
    }
    const go = (date, focus) => { if (date.getFullYear() >= 1970 && date.getFullYear() <= 9999) { shown = date; days(focus); } };
    const turn = by => { const last = new Date(shown.getFullYear(), shown.getMonth() + by + 1, 0).getDate(); return new Date(shown.getFullYear(), shown.getMonth() + by, Math.min(shown.getDate(), last)); };
    grid.addEventListener('click', e => { const { day } = e.target.dataset; if (day) { shown = dateOf(day); pick(end, day); grid.querySelector('[tabindex="0"]').focus(); } });
    grid.addEventListener('keydown', e => {
      const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7, Home: -((shown.getDay() + 6) % 7), End: 6 - (shown.getDay() + 6) % 7 }[e.key];
      const to = step !== undefined ? new Date(shown.getFullYear(), shown.getMonth(), shown.getDate() + step) : e.key === 'PageUp' ? turn(-1) : e.key === 'PageDown' ? turn(1) : undefined;
      if (to) { e.preventDefault(); go(to, true); }
    });
    for (const [name, input] of Object.entries(inputs)) {
      input.addEventListener('focus', () => { end = name; Object.entries(inputs).forEach(([other, node_]) => node_.classList.toggle('next', other === name)); });
      input.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); input.dispatchEvent(new Event('change')); } });
      input.addEventListener('change', () => {
        const text = input.value.trim(), date = dateOf(text);
        if (text === (range()[name] ?? '')) { return; }
        if (text && !date) { input.setAttribute('aria-invalid', 'true'); problem.textContent = 'Write a day as year-month-day, such as 2026-01-31.'; return; }
        if (date) { shown = date; }
        if (text) { pick(name, text); } else { const dates = range(); delete dates[name]; put(dates); }
      });
    }
    shown = dateOf(range().to ?? range().from ?? '') ?? new Date();
    panel.replaceChildren(
      el('div', { class: 'quick' }, ...quick, year),
      el('div', { class: 'range' }, el('label', {}, el('span', { text: 'From' }), inputs.from), el('label', {}, el('span', { text: 'To' }), inputs.to)), problem,
      el('div', { class: 'month' }, button('left', 'Month before', () => go(turn(-1)), { quiet: true }), month, button('right', 'Month after', () => go(turn(1)), { quiet: true })), grid);
    fill();
    return inputs.from;
  }

  // --- Leaving it ---
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && open) { e.preventDefault(); shut(true); } });
  document.addEventListener('mousedown', e => { if (open && !panel.contains(e.target) && !parts[open].main.contains(e.target)) { shut(); } });
  node.addEventListener('focusout', e => { if (open && e.relatedTarget && !panel.contains(e.relatedTarget) && e.relatedTarget !== parts[open].main) { shut(); } });

  draw();
  return {
    node, choices,
    /** What the extension uses now. The answer to a newer change is still on its way if `turn` is older. */
    update(message) {
      if (message.turn < turn) { return; }
      filters = message.filters;
      draw();
    },
    /** Only for repositories on GitHub, while the lookup is on. */
    showLabels(on) {
      parts.labels.box.hidden = !on;
      if (!on && open === 'labels') { shut(); }
    },
    /** A graph of one file has nothing to choose there. */
    showFiles(on) {
      parts.paths.box.hidden = !on;
      if (!on && open === 'paths') { shut(); }
    },
    clear: () => clearAll.click(),
  };
}
