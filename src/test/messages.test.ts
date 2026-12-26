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
  ];
  for (const message of bad) { assert.equal(parseGraphMessage(message), undefined, JSON.stringify(message)); }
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
