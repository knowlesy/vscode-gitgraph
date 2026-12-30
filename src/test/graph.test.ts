import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { readRefs, readStashes } from '../git/refs';
import { readStatus } from '../git/status';
import { CHANGES, History, HistoryOptions } from '../graph/history';
import { Lanes, Place } from '../graph/lanes';
import { TestRepo } from './repo';

type Node = [hash: string, ...parents: string[]];
const layout = (nodes: Node[], first?: string): Place[] => {
  const lanes = new Lanes(first);
  return nodes.map(([hash, ...parents]) => lanes.place(hash, parents));
};

test('a straight history stays in one column', () => {
  assert.deepEqual(layout([['c', 'b'], ['b', 'a'], ['a']]), [
    { lane: 0, colour: 0, lines: [] }, { lane: 0, colour: 0, lines: [[0, 0, 0]] }, { lane: 0, colour: 0, lines: [[0, 0, 0]] },
  ]);
});

test('a merge opens a column and the branch point closes it', () => {
  const [m, x, y, a, z] = layout([['m', 'x', 'y'], ['x', 'a'], ['y', 'a'], ['a', 'z'], ['z']]);
  assert.deepEqual(x.lines, [[0, 0, 0], [0, 1, 1]]);
  assert.deepEqual([m.lane, x.lane, y.lane, a.lane, z.lane], [0, 0, 1, 0, 0]);
  assert.deepEqual(a.lines, [[0, 0, 0], [1, 0, 1]]);
  assert.deepEqual(z.lines, [[0, 0, 0]]);
});

test('the checked-out branch keeps the left column even when another branch is newer', () => {
  const [other, head, base] = layout([['other', 'base'], ['head', 'base'], ['base']], 'head');
  assert.deepEqual([other.lane, head.lane, base.lane], [1, 0, 0]);
  assert.deepEqual(other.lines, []);
  assert.deepEqual(head.lines, [[1, 1, 1]]);
});

test('a merge into a column that already exists joins it, and freed columns are used again', () => {
  const rows = layout([['t', 'b'], ['m', 'a', 'b'], ['b', 'a'], ['a', 'r'], ['n', 'r'], ['r']]);
  assert.deepEqual(rows[2].lines, [[0, 0, 0], [1, 0, 0], [1, 1, 1]]);
  assert.equal(rows[4].lane, 1);
});

test('lanes open at the same time have different colours, until there are more than eight', () => {
  const busy = new Lanes('main');
  for (let i = 0; i < 50; i++) {
    const { colour } = busy.place(`branch ${i}`, ['main']);
    assert.notEqual(colour, 0);
    busy.place('main', [`main ${i}`]);
    busy.place(`main ${i}`, ['main']);
  }
  const wide = new Lanes();
  assert.deepEqual(Array.from({ length: 10 }, (_, i) => wide.place(`tip ${i}`, ['base']).colour), [0, 1, 2, 3, 4, 5, 6, 7, 0, 1]);
});

test('an octopus merge and a missing parent do not break anything', () => {
  const rows = layout([['o', 'a', 'b', 'c'], ['a'], ['b'], ['c', 'never seen'], ['d']]);
  assert.equal(rows[1].lines.length, 3);
  assert.equal(rows[4].lane, 0);
});

test('every line starts where the row above left it, in a large random history', () => {
  const nodes: Node[] = Array.from({ length: 3000 }, (_, i) => {
    const pick = (n: number): string => String(Math.min(2999, i + 1 + (i * n) % 9));
    return i === 2999 ? [String(i)] : i % 4 ? [String(i), pick(7)] : [String(i), pick(3), pick(5)];
  });
  const rows = layout(nodes);
  for (let i = 1; i < rows.length; i++) {
    const above = new Set(rows[i - 1].lines.map(([, to]) => to).concat(rows[i - 1].lane));
    rows[i].lines.forEach(([from]) => assert.ok(above.has(from), `row ${i}`));
  }
});

async function optionsFor(repo: TestRepo, more: Partial<HistoryOptions> = {}): Promise<HistoryOptions> {
  const [refs, stashes, status] = await Promise.all([readRefs(repo.git), readStashes(repo.git), readStatus(repo.git)]);
  return { order: 'topology', tips: refs.list.map(r => r.hash), head: status.head, stashes, changes: status.files.length, limit: 1000, ...more };
}

test('history puts uncommitted changes on top and a stash beside its commit', async () => {
  const repo = new TestRepo();
  const one = repo.commit('one'), two = repo.commit('two');
  repo.write('file.txt', 'stashed');
  repo.run('stash');
  repo.write('file.txt', 'now');
  const history = new History(repo.git, await optionsFor(repo));
  const rows = await history.slice(0, 50);
  assert.deepEqual(rows.map(r => r.kind), ['changes', 'stash', 'commit', 'commit']);
  assert.deepEqual(rows.map(r => r.lane), [0, 1, 0, 0]);
  assert.equal(rows[0].subject, 'Uncommitted changes in 1 file');
  assert.equal(await history.indexOf(one), 3);
  assert.equal(await history.indexOf(CHANGES), 0);
  assert.equal(await history.indexOf('f'.repeat(40)), -1);
  assert.deepEqual(await history.search('TWO'), [1, 2]);
  assert.deepEqual(await history.search(two.slice(0, 10)), [2]);
  assert.deepEqual(await history.search('ada@example'), [1, 2, 3]);
  assert.deepEqual(await history.search('.*'), []);
  assert.deepEqual(await history.search('  '), []);
});

test('history: an empty repository, a limit, and a filter that leaves out the checked-out branch', async () => {
  const empty = new TestRepo();
  empty.write('a', 'x');
  assert.deepEqual((await new History(empty.git, await optionsFor(empty)).slice(0, 5)).map(r => r.kind), ['changes']);

  const repo = new TestRepo();
  const one = repo.commit('one');
  repo.commit('two');
  const short = new History(repo.git, await optionsFor(repo, { limit: 1 }));
  assert.equal((await short.slice(0, 5)).length, 1);
  assert.ok(short.capped);
  const filtered = new History(repo.git, await optionsFor(repo, { tips: [one], changes: 3 }));
  assert.deepEqual((await filtered.slice(0, 5)).map(r => r.subject), ['one']);
});

test('a failure to read history reaches whoever asked', async () => {
  const repo = new TestRepo();
  repo.commit('one');
  const history = new History(repo.git, await optionsFor(repo, { tips: ['f'.repeat(40)] }));
  await assert.rejects(history.slice(0, 5));
});

test('50,000 commits are read and laid out in reasonable time', async t => {
  const repo = new TestRepo();
  const lines: string[] = [];
  for (let i = 1; i <= 50_000; i++) {
    const branch = i % 10 < 3 && i > 10;
    lines.push(`commit refs/heads/${branch ? 'side' : 'main'}`, `mark :${i}`, `committer Ada <ada@example.com> ${1_600_000_000 + i} +0000`, 'data 6', 'commit');
    if (i % 10 === 0 && i > 10) { lines.push(`merge :${i - 8}`); }
  }
  await repo.git.change(['fast-import', '--quiet'], { input: `${lines.join('\n')}\n` });
  const started = Date.now();
  const history = new History(repo.git, await optionsFor(repo, { limit: 100_000 }));
  await history.slice(0, 200);
  const first = Date.now() - started;
  assert.equal((await history.slice(0, Infinity)).length, 50_000);
  const all = Date.now() - started;
  const searching = Date.now();
  await history.search('nothing has this');
  t.diagnostic(`first rows ${first} ms, all ${all} ms, search ${Date.now() - searching} ms`);
  assert.ok(all < 20_000);
});
