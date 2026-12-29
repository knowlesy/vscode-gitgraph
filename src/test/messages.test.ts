import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { mergeMessage } from '../actions/branches';
import { WORKING_TREE } from '../git/details';
import { CHANGES } from '../graph/history';
import { parseDetailsMessage, parseGraphMessage, parseHistoryMessage } from '../ui/messages';

const A = 'a'.repeat(40), B = 'b'.repeat(40);

test('graph messages: good ones pass and lose anything extra', () => {
  assert.deepEqual(parseGraphMessage({ type: 'ready', extra: 1 }), { type: 'ready' });
  assert.deepEqual(parseGraphMessage({ type: 'rows', from: 200 }), { type: 'rows', from: 200 });
  assert.deepEqual(parseGraphMessage({ type: 'show', hash: CHANGES, against: A }), { type: 'show', hash: CHANGES, against: A });
  assert.deepEqual(parseGraphMessage({ type: 'command', command: 'push' }), { type: 'command', command: 'push' });
  assert.deepEqual(parseGraphMessage({ type: 'file', action: 'diff', path: 'src/a b.ts' }), { type: 'file', action: 'diff', path: 'src/a b.ts' });
  assert.deepEqual(parseGraphMessage({ type: 'choices', filter: 'users', text: 'a', ask: 1 }), { type: 'choices', filter: 'users', text: 'a', ask: false });
  assert.deepEqual(parseGraphMessage({ type: 'wholeRepository', hash: '--all' }), { type: 'wholeRepository', hash: undefined });
  // Going up never takes a folder from the page.
  assert.deepEqual(parseGraphMessage({ type: 'up', hash: A, folder: '../..' }), { type: 'up', hash: A });
  assert.deepEqual(parseGraphMessage({ type: 'up', hash: '--all' }), { type: 'up', hash: undefined });
  const search = parseGraphMessage({ type: 'search', text: 'x'.repeat(10_000) });
  assert.equal(search?.type === 'search' && search.text.length, 200);
});

test('graph messages: odd and hostile ones are dropped', () => {
  const bad: unknown[] = [
    undefined, null, 7, 'ready', [], {}, { type: 'constructor' }, { type: '__proto__' }, { type: ['ready'] },
    { type: 'rows', from: -1 }, { type: 'rows', from: 1.5 }, { type: 'rows', from: '0' }, { type: 'rows', from: Infinity },
    { type: 'search', text: { length: 1 } },
    { type: 'show', hash: '--help' }, { type: 'show', hash: 'HEAD' }, { type: 'show', hash: 'A'.repeat(40) }, { type: 'show', hash: `${A}\n` }, { type: 'show', hash: A, against: '-x' },
    { type: 'reveal' }, { type: 'command', command: 'forcePush' }, { type: 'command', command: 'reset' }, { type: 'command', command: 'toString' },
    { type: 'file', action: 'delete', path: 'a' }, { type: 'link', link: 'https://example.com' },
    { type: 'choices', filter: 'dates', text: '' }, { type: 'choices', filter: 'constructor', text: '' }, { type: 'choices', filter: 'users', text: 7 }, { type: 'pickBranches' }, { type: 'filter', filters: {} }, { type: 'filter', filters: {}, turn: '1' },
  ];
  for (const message of bad) { assert.equal(parseGraphMessage(message), undefined, JSON.stringify(message)); }
});

test('filters from a page keep only what can be right', () => {
  const none = { branches: [], tags: [], users: [], paths: [], pulls: [], labels: [] };
  for (const filters of [undefined, null, 7, 'all', [], { branches: '--all', users: { length: 1 }, dates: 'today', pulls: 12 }]) { assert.deepEqual(parseGraphMessage({ type: 'filter', filters, turn: 1 }), { type: 'filter', filters: none, turn: 1 }); }
  assert.deepEqual(parseGraphMessage({ type: 'filter', turn: 2, filters: {
    branches: ['main', '--all', 'a..b', 'main', 7], tags: ['v1', '-d'], users: ['Ada <ada@example.com>', '', 'a\0b', '--author=x', 'x'.repeat(501)], dates: { last: 7, from: '--since' },
    paths: ['src/a b.ts', '../x', '/etc', '-p', ':(top)x', 'a\0b'], pulls: [12, -1, 1.5, '3', Infinity, 2e9], labels: ['bug', null], extra: 1,
  } }), { type: 'filter', turn: 2, filters: { branches: ['main'], tags: ['v1'], users: ['Ada <ada@example.com>', '--author=x'], dates: { last: 7 }, paths: ['src/a b.ts', '-p', ':(top)x'], pulls: [12], labels: ['bug'] } });
  const dates = (value: unknown): unknown => { const m = parseGraphMessage({ type: 'filter', turn: 1, filters: { dates: value } }); return m?.type === 'filter' && m.filters.dates; };
  assert.deepEqual(dates({ from: '2026-03-02', to: '2026-01-31' }), { from: '2026-01-31', to: '2026-03-02' });
  assert.deepEqual(dates({ from: '2026-02-30', to: '2024-02-29' }), { to: '2024-02-29' });
  for (const bad of [{}, { last: 0 }, { last: -1 }, { last: 1e6 }, { from: '1969-12-31' }, { from: '2026-13-01' }, { from: '2026-01-01\n' }, { to: 20260101 }]) { assert.equal(dates(bad), undefined, JSON.stringify(bad)); }
  const many = parseGraphMessage({ type: 'filter', turn: 1, filters: { users: Array.from({ length: 5000 }, (_, i) => `u${i}`) } });
  assert.equal(many?.type === 'filter' && many.filters.users.length, 100);
});

test('paths in messages stay inside the repository', () => {
  for (const path of ['', '/etc/passwd', '../a', 'a/../../b', 'a\\..\\b', 'C:\\a', 'c:/a', 'a\0b', 'x'.repeat(5000), 7]) {
    assert.equal(parseDetailsMessage({ type: 'file', action: 'open', path }), undefined, String(path).slice(0, 20));
  }
  assert.ok(parseDetailsMessage({ type: 'file', action: 'open', path: 'a..b/..c/-d' }));
});

test('history messages: two to four different versions, with the base among them', () => {
  const versions = [A, B, WORKING_TREE];
  assert.deepEqual(parseHistoryMessage({ type: 'compare', versions, base: B }), { type: 'compare', versions, base: B });
  assert.deepEqual(parseHistoryMessage({ type: 'compare', versions, base: B, has: 3 }), { type: 'compare', versions, base: B, has: 3 });
  assert.deepEqual(parseHistoryMessage({ type: 'compare', versions, base: B, has: '3' }), { type: 'compare', versions, base: B });
  const five = ['1', '2', '3', '4', '5'].map(c => c.repeat(40));
  for (const bad of [{ versions: five, base: five[0] }, { versions: [A, A], base: A }, { versions: [A, B], base: WORKING_TREE }, { versions: ['--output=x'], base: '--output=x' }, { versions: 'ab', base: 'a' }]) {
    assert.equal(parseHistoryMessage({ type: 'compare', ...bad }), undefined, JSON.stringify(bad).slice(0, 60));
  }
  assert.equal(parseHistoryMessage({ type: 'diff', from: A, to: 'HEAD~1' }), undefined);
  assert.equal(parseHistoryMessage({ type: 'open', version: CHANGES }), undefined);
});

test('merge messages read like the ones Git writes', () => {
  const cases: [string, string | undefined, string][] = [
    ['refs/heads/side', 'main', "Merge branch 'side'"], ['refs/heads/side', 'dev', "Merge branch 'side' into dev"],
    ['refs/remotes/origin/x', 'main', "Merge remote-tracking branch 'origin/x'"], ['refs/tags/v1', 'master', "Merge tag 'v1'"], [A, undefined, `Merge commit '${A}'`],
  ];
  for (const [ref, into, message] of cases) { assert.equal(mergeMessage(ref, into), message); }
});
