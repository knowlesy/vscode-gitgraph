import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { Commit, readChanged, readLog } from '../git/log';
import { applyFilters, between, brought, Filters, keepSome, NO_FILTERS, pullCommits, reachable, summarise, withFolders } from '../graph/filters';
import { History } from '../graph/history';
import { TestRepo } from './repo';

/** 'm x y: Subject' is commit m with parents x and y. */
const commits = (...lines: string[]): Commit[] => lines.map(line => {
  const [names, subject = ''] = line.split(': '), [hash, ...parents] = names.split(' ');
  return { hash, parents, author: 'Ada', email: 'a@example.com', date: 0, subject };
});
const names = (list: readonly Commit[]): string => list.map(c => [c.hash, ...c.parents].join(' ')).join(', ');
const some = (list: Commit[], keep: string): Commit[] => keepSome(list, c => keep.includes(c.hash));
const filters = (more: Partial<Filters>): Filters => ({ ...NO_FILTERS, ...more });

const MERGE = commits('m c y: Merge pull request #7 from ada/side', 'c b', 'y x', 'x b', 'b a: Start (#3)', 'a');

test('commits that are left out are bridged by the nearest ones that are kept', () => {
  assert.equal(names(some(MERGE, 'mcyxba')), 'm c y, c b, y x, x b, b a, a');
  assert.equal(names(some(MERGE, 'ma')), 'm a, a');
  assert.equal(names(some(MERGE, 'mya')), 'm a y, y a, a');
  assert.equal(names(some(MERGE, 'cx')), 'c, x');
  assert.equal(names(some(MERGE, 'xa')), 'x a, a');
  assert.equal(names(some(MERGE, '')), '');
  // A commit whose parents were never read still counts as a start.
  assert.equal(names(keepSome(commits('b gone', 'a gone'), () => true)), 'b, a');
});

test('a pull request is its merge, what that brought in, and any commit that names it', () => {
  const pull = (n: number): string => [...pullCommits(MERGE, new Set([n]))].sort().join('');
  assert.deepEqual([pull(7), pull(3), pull(1)], ['mxy', 'b', '']);
  assert.deepEqual([...pullCommits(MERGE, new Set(), new Set(['x']))], ['x']);
  // Main was merged into the side branch meanwhile, which doesn't make main's commits part of the pull request.
  const back = commits('m d y', 'd c', 'y x c', 'c b', 'x b', 'b a', 'a'), places = new Map(back.map((c, i) => [c.hash, i]));
  assert.deepEqual(brought(back, places, 0).map(i => back[i].hash), ['y', 'x']);
});

test('what a merge brought in is what Git says', async () => {
  const repo = new TestRepo();
  repo.commit('start');
  let seed = 7;
  const random = (n: number): number => (seed = seed * 48271 % 2147483647) % n;
  for (let i = 0; i < 60; i++) {
    const branches = repo.run('branch', '--format=%(refname:short)').split('\n').filter(name => !name.startsWith('('));
    const name = branches[random(branches.length)], what = random(4);
    repo.run('checkout', '-q', name);
    if (what === 0 && branches.length < 6) { repo.run('checkout', '-q', '-b', `b${i}`); }
    if (what === 1) { try { repo.run('merge', '-q', '--no-ff', '-m', `Merge ${i}`, branches[random(branches.length)]); } catch { repo.run('merge', '--abort'); } } else { repo.commit(`c${i}`, `f${i}.txt`); }
  }
  const all: Commit[] = [], tips = repo.run('for-each-ref', '--format=%(objectname)', 'refs/heads').split('\n');
  await readLog(repo.git, tips, { order: 'date', limit: 1000 }, commit => all.push(commit));
  const places = new Map(all.map((c, i) => [c.hash, i])), merges = all.flatMap((c, i) => (c.parents.length > 1 ? [i] : []));
  assert.ok(merges.length > 5, String(merges.length));
  for (const at of merges) {
    const [first, second] = all[at].parents;
    assert.deepEqual(brought(all, places, at).map(i => all[i].hash).sort(), repo.run('rev-list', second, `^${first}`).split('\n').filter(Boolean).sort());
  }
  for (const tip of tips) { assert.deepEqual([...reachable(all, [tip])].sort(), repo.run('rev-list', tip).split('\n').sort()); }
});

test('dates are whole days here, with both ends included, through changes of the clocks', () => {
  const at = (...parts: [number, number, number, number?, number?, number?]): number => new Date(...parts).getTime() / 1000;
  assert.deepEqual(between({ from: '2026-03-29', to: '2026-03-29' }), [at(2026, 2, 29), at(2026, 2, 30)]);
  assert.deepEqual(between({ from: '2026-10-25', to: '2026-12-31' }), [at(2026, 9, 25), at(2027, 0, 1)]);
  assert.deepEqual(between({ last: 1 }, new Date(2026, 2, 1, 23, 59)), [at(2026, 2, 1), Infinity]);
  assert.deepEqual(between({ last: 7 }, new Date(2026, 2, 3, 0, 0)), [at(2026, 1, 25), Infinity]);
  assert.deepEqual([between({ from: '2026-01-31' })[1], between({ to: '2026-01-31' })[0]], [Infinity, -Infinity]);
});

test('filters combine, and each narrows the graph', () => {
  const list = commits('e d', 'd c', 'c b', 'b a', 'a').map((c, i) => ({ ...c, date: new Date(2026, 0, 10 - i, 12).getTime() / 1000, author: i % 2 ? 'Ben' : 'Ada', subject: `Work (#${i})` }));
  const run = (more: Partial<Filters>, found = {}): string => applyFilters(list, filters(more), found).map(c => c.hash).join('');
  assert.equal(run({}), 'edcba');
  assert.equal(run({ users: ['Ada <a@example.com>'] }), 'eca');
  assert.equal(run({ users: ['Ada <a@example.com>'], dates: { from: '2026-01-07', to: '2026-01-08' } }), 'c');
  assert.equal(run({ users: ['Ada <a@example.com>', 'Ben <a@example.com>'], pulls: [1, 4] }), 'da');
  assert.equal(run({ pulls: [1, 4] }, { changed: new Set(['a', 'b']) }), 'a');
  assert.equal(run({}, { tagged: ['c'] }), 'cba');
  assert.equal(run({}, { labelled: { pulls: new Set([2]), commits: new Set(['e']) } }), 'ec');
  assert.equal(run({}, { labelled: { pulls: new Set(), commits: new Set() } }), '');
  // The text of a name is compared, and never used as a pattern.
  assert.equal(run({ users: ['.*'] }), '');
  assert.deepEqual(summarise(list), { users: [{ name: 'Ada <a@example.com>', commits: 3 }, { name: 'Ben <a@example.com>', commits: 2 }], pulls: [4, 3, 2, 1].map(number => ({ number, subject: `Work (#${number})` })) });
});

test('folders are listed before files', () => {
  assert.deepEqual(withFolders(['a/b/c.txt', 'a/d.txt', 'e.txt']), ['a/', 'a/b/', 'a/b/c.txt', 'a/d.txt', 'e.txt']);
});

test('files and folders with odd names are looked up exactly, and can\'t become options', async () => {
  const repo = new TestRepo(), first = repo.commit('one', 'src/a.txt'), glob = repo.commit('two', 'src/[ab].txt'), dash = repo.commit('three', '--all'), top = repo.commit('four', ':(top)src/x');
  repo.run('checkout', '-q', '-b', 'side', first);
  const side = repo.commit('five', 'src/a.txt', 'side\n');
  repo.run('checkout', '-q', 'main');
  repo.run('merge', '-q', '--no-ff', '-s', 'ours', '-m', 'Keep ours', 'side');
  const changed = async (...paths: string[]): Promise<string[]> => [...await readChanged(repo.git, [repo.hash()], paths)].sort();
  assert.deepEqual(await changed('src/[ab].txt'), [glob]);
  // The merge kept main's version, so what the side branch did to the file isn't in its history.
  assert.deepEqual(await changed('src/a.txt'), [first]);
  assert.deepEqual(await changed('src/'), [first, glob].sort());
  assert.deepEqual([...await readChanged(repo.git, [repo.hash(), side], ['src/a.txt'])].sort(), [first, side].sort());
  assert.deepEqual(await changed('--all'), [dash]);
  assert.deepEqual(await changed(':(top)src/x'), [top]);
  assert.deepEqual(await changed('gone', '--all', 'src/[ab].txt'), [dash, glob].sort());
  assert.deepEqual([...await readChanged(repo.git, [], ['src'])], []);
});

test('a graph of some commits joins them, and starts with the changes when there are any', async () => {
  const repo = new TestRepo(), list = commits('c b', 'b a', 'a');
  const make = (changes: number, found = list, head = 'c'): History => new History(repo.git, {
    order: 'date', tips: [], head, stashes: [], changes, limit: 9, changesText: 'This file', collect: async () => ({ commits: found, capped: true }),
  });
  const rows = await make(1).slice(0, 9);
  assert.deepEqual(rows.map(r => [r.hash, r.parents.join(), r.lane, r.subject]), [['changes', 'c', 0, 'This file'], ['c', 'b', 0, ''], ['b', 'a', 0, ''], ['a', '', 0, '']]);
  const plain = make(0, list, 'elsewhere');
  assert.deepEqual([await plain.indexOf('a'), await plain.indexOf('gone'), plain.commits, plain.capped], [2, -1, 3, true]);
  assert.deepEqual((await make(1, []).slice(0, 9)).map(r => r.parents), [[]]);
  const failed = new History(repo.git, { order: 'date', tips: [], stashes: [], changes: 0, limit: 9, collect: async () => { throw new Error('no'); } });
  await assert.rejects(failed.slice(0, 9), /no/);
});

test('100,000 commits are filtered quickly', () => {
  const list: Commit[] = [];
  for (let i = 100_000; i > 0; i--) {
    const merge = i % 10 === 0;
    list.push({ hash: `h${i}`, parents: i === 1 ? [] : merge && i > 5 ? [`h${i - 5}`, `h${i - 1}`] : i % 10 === 6 ? [`h${i - 1}`] : [`h${i - 1}`], author: `P${i % 300}`, email: 'p@example.com', date: i, subject: merge ? `Merge pull request #${i} from x/y` : 'Work' });
  }
  const time = (run: () => unknown): number => { const start = performance.now(); run(); return Math.round(performance.now() - start); };
  const all = new Set(list.filter(c => c.parents.length > 1).map(c => Number(c.hash.slice(1))));
  const took = {
    user: time(() => applyFilters(list, filters({ users: ['P7 <p@example.com>'] }), {})), everyPull: time(() => applyFilters(list, filters({}), { labelled: { pulls: all, commits: new Set() } })),
    summary: time(() => summarise(list)), tag: time(() => applyFilters(list, filters({}), { tagged: ['h50000'] })),
  };
  console.log(`# 100,000 commits, ms: ${JSON.stringify(took)}`);
  for (const [what, ms] of Object.entries(took)) { assert.ok(ms < 3000, `${what} took ${ms} ms`); }
});
