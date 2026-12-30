// The details of a commit, of uncommitted changes, or of what differs between two points.
'use strict';
const STATUS = { A: 'Added', M: 'Modified', D: 'Deleted', R: 'Renamed', C: 'Copied', T: 'Type changed', U: 'In conflict' };
const PULL_STATE = { open: 'Open', draft: 'Draft', merged: 'Merged', closed: 'Closed' };

/** `actions` can have `close`, `goTo(hash)`, `context(ref)`, which gives a ref a menu, and `command(name)`, which runs an action. */
function createDetails(target, actions = {}) {
  const link = name => () => host.postMessage({ type: 'link', link: name });
  const file = (action, path) => () => host.postMessage({ type: 'file', action, path });
  const pullBox = el('div', { class: 'pull', hidden: true });

  const counts = f => f.added === undefined ? (f.untracked ? [] : [el('span', { class: 'plus', text: 'binary' })])
    : [el('span', { class: 'plus', text: `+${f.added}` }), el('span', { class: 'minus', text: `−${f.removed}` })];

  /** `own` is a file that the graph is about. */
  function fileRow(f, own) {
    const cut = f.path.lastIndexOf('/') + 1, status = f.untracked ? 'New, not in Git yet' : STATUS[f.status] ?? f.status;
    const title = `${status}: ${f.oldPath ? `${f.oldPath} → ` : ''}${f.path}`;
    return el('li', { class: `file${own ? ' own' : ''}` },
      el('button', { type: 'button', class: 'main', title, 'aria-label': `${title}. Show the change`, on: { click: file('diff', f.path) } },
        el('span', { class: `status s${f.status}`, 'aria-hidden': 'true', text: f.untracked ? '?' : f.status }),
        el('span', { class: 'name', text: f.path.slice(cut) }), el('span', { class: 'folder', text: f.path.slice(0, cut).replace(/\/$/, '') }),
        el('span', { class: 'counts' }, ...counts(f))),
      el('span', { class: 'tools' },
        button('open', 'Open the file as it is now', file('open', f.path), { quiet: true }),
        button('history', 'Show File Graph Compare', file('history', f.path), { quiet: true }),
        button('copy', 'Copy path', file('copy', f.path), { quiet: true })));
  }

  function refChip(ref) {
    const context = actions.context?.(ref), chip = el(context ? 'button' : 'span', { class: `chip ${ref.kind}`, context, title: context && 'Show actions' }, icon(ref.kind), el('span', { text: ref.name }));
    if (context) { chip.addEventListener('click', () => openMenu(chip)); }
    return chip;
  }

  function facts(view) {
    const { commit } = view, list = el('dl', { class: 'facts' });
    const add = (name, ...values) => list.append(el('dt', { text: name }), el('dd', {}, ...values));
    add('Author', el('span', { text: `${commit.author} ` }), el('span', { class: 'soft', text: commit.email }));
    add('Date', el('span', { text: view.written }));
    if (commit.committer !== commit.author || Math.abs(commit.committed - commit.date) > 60) {
      add('Committed', el('span', { text: `${commit.committer === commit.author ? '' : `by ${commit.committer}, `}${view.committed}` }));
    }
    add('Commit', el('code', { text: shortHash(commit.hash), title: commit.hash }), button('copy', 'Copy the full hash', link('hash'), { quiet: true }));
    if (commit.parents.length) {
      add(commit.parents.length > 1 ? 'Parents' : 'Parent', ...commit.parents.map(parent => (actions.goTo
        ? el('button', { type: 'button', class: 'link', text: shortHash(parent), title: 'Go to this commit', on: { click: () => actions.goTo(parent) } })
        : el('code', { text: shortHash(parent) }))));
    }
    if (view.pullRequest) {
      const text = `Pull request #${view.pullRequest}`;
      add('From', view.gitHub ? el('button', { type: 'button', class: 'link', text, title: 'Open on GitHub', on: { click: link('pull') } }) : el('span', { text }));
    }
    return list;
  }

  function show(view) {
    const { commit, files } = view, body = commit?.message.split('\n').slice(1).join('\n').trim();
    const sum = key => files.reduce((n, f) => n + (f[key] ?? 0), 0);
    pullBox.hidden = true;
    target.replaceChildren(...[
      el('header', {}, commit && avatar(commit.author), el('h2', { text: view.title }), actions.close && button('close', 'Close details', actions.close, { quiet: true })),
      view.refs.length > 0 && el('div', { class: 'chips' }, ...view.refs.map(refChip)),
      commit && facts(view),
      body && el('p', { class: 'message', text: body }),
      commit && el('div', { class: 'buttons' },
        button('copy', 'Copy Message', link('message')), view.gitHub && button('open', 'Open on GitHub', link('commit'))),
      view.kind === 'changes' && !view.names && !view.folder && actions.command && el('div', { class: 'buttons' },
        button('stash', 'Stash...', actions.command('stash')), button(null, 'Discard...', actions.command('discardChanges')), button(null, 'Delete Untracked...', actions.command('cleanFiles'))),
      pullBox,
      el('h3', {}, el('span', { text: count(files.length + view.moreFiles, 'changed file') }), el('span', { class: 'counts' },
        el('span', { class: 'plus', text: `+${sum('added').toLocaleString('en')}` }), el('span', { class: 'minus', text: `−${sum('removed').toLocaleString('en')}` }))),
      view.against && el('p', { class: 'soft', text: `Compared with ${view.against}.` }),
      el('ul', { class: 'files' }, ...files.map(f => fileRow(f, view.names?.includes(f.path) || (view.folder !== undefined && f.path.startsWith(`${view.folder}/`))))),
      view.moreFiles > 0 && el('p', { class: 'soft', text: `${count(view.moreFiles, 'more file')} not listed.` }),
    ].filter(Boolean));
    target.scrollTop = 0;
  }

  /** Everything here was written by other people, so it is shown as plain text. */
  function pull(result) {
    pullBox.hidden = !result || result.state === 'none';
    if (pullBox.hidden) { return; }
    const ask = label => button('pull', label, link('lookup'));
    if (result.state === 'loading') { pullBox.replaceChildren(el('p', { class: 'soft', text: 'Asking GitHub…' })); return; }
    if (result.state === 'signIn') { pullBox.replaceChildren(el('p', { class: 'soft', text: 'Sign in to GitHub to see the pull request here.' }), ask('Sign In to GitHub')); return; }
    if (result.state === 'failed') { pullBox.replaceChildren(el('p', { class: 'warning', text: result.message }), ask('Try Again')); return; }
    const { pull: p } = result;
    pullBox.replaceChildren(
      el('h3', {}, icon('pull'), el('span', { text: `#${p.number} ${p.title}` })),
      el('p', { class: 'soft' }, el('span', { class: `state ${p.state}`, text: PULL_STATE[p.state] }), el('span', { text: ` by ${p.author}, ${count(p.files.length, 'file')}${p.moreFiles ? ' and more' : ''}` })),
      ...(p.body ? [el('p', { class: 'message', text: p.body })] : []),
      el('details', {}, el('summary', { text: 'Files in the pull request' }),
        el('ul', { class: 'files' }, ...p.files.map(f => el('li', { class: 'file' }, el('span', { class: 'main' },
          el('span', { class: 'name', text: f.path }), el('span', { class: 'counts' }, el('span', { class: 'plus', text: `+${f.added}` }), el('span', { class: 'minus', text: `−${f.removed}` }))))))));
  }

  return {
    busy: () => target.replaceChildren(el('p', { class: 'soft', text: 'Loading…' })),
    receive(message) {
      if (message.type === 'details') { show(message.view); }
      if (message.type === 'pull') { pull(message.result); }
      if (message.type === 'detailsFailed') {
        target.replaceChildren(el('header', {}, el('h2', { text: "This couldn't be shown" }), actions.close && button('close', 'Close details', actions.close, { quiet: true })), el('p', { class: 'warning', text: message.message }));
      }
    },
  };
}
