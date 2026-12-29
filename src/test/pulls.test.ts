// The window's filters, with VS Code and GitHub stood in for, on a real repository.
import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { Listed } from '../github/lookup';
import { NO_FILTERS } from '../graph/filters';
import { TestRepo } from './repo';

type Loader = (request: string, ...rest: unknown[]) => unknown;
// eslint-disable-next-line @typescript-eslint/no-require-imports
const modules = require('node:module') as { _load: Loader };

test('10, 14: labels find unmerged requests, and one request shows main beside its own branch', async () => {
  const repo = new TestRepo();
  repo.commit('one');
  repo.run('checkout', '-q', '-b', 'develop');
  const dev = repo.commit('on develop', 'd');
  repo.run('checkout', '-q', '-b', 'topic');
  const first = repo.commit('first', 't'), last = repo.commit('second', 't2');
  repo.run('checkout', '-q', '-b', 'other', 'develop');
  const other = repo.commit('other work', 'o');
  repo.run('checkout', '-q', '-b', 'done', 'main');
  const done = repo.commit('done work', 'n');
  repo.run('checkout', '-q', 'main');
  repo.run('merge', '-q', '--no-ff', '-m', 'Merge pull request #18', 'done');
  const merged = repo.hash();
  const newer = repo.commit('newer on main', 'm');
  repo.run('branch', '-q', '-D', 'topic', 'other', 'done');
  const listed = new Map<number, Listed>([[30, { title: 't', state: 'open', base: 'develop', head: last }], [31, { title: 'o', state: 'closed', base: 'develop', head: other }],
    [18, { title: 'm', state: 'merged', base: 'main', merge: merged }]]);
  const found = { state: 'found', labels: { byName: new Map([['open label', { pulls: new Set([30, 18]), commits: new Set([merged]) }]]), pulls: listed, read: 3, more: false } };
  const load = modules._load;
  modules._load = (request, ...rest) => (request === 'vscode' ? {} : request === './gitHub' ? { lookUpLabels: async () => found }
    : request === './settings' ? { settings: { gitHubLookup: () => true } } : load(request, ...rest));
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { Filtering } = require('../ui/filtering') as typeof import('../ui/filtering');
    const filtering = new Filtering({ get: () => undefined, update: async () => undefined, keys: () => [] });
    await filtering.choices(repo.git, 'labels', '', [], 'date', false);
    const kept = async (filters: object): Promise<string[]> => {
      const collect = filtering.collector(repo.git, { ...NO_FILTERS, ...filters }, 'date', [repo.hash('main'), repo.hash('develop')], undefined)!;
      return (await collect(new AbortController().signal)).commits.map(commit => commit.hash).sort();
    };
    assert.deepEqual(await kept({ labels: ['open label'] }), [first, last, merged, done].sort());
    // With a branch ticked, neither the merged request nor the open one is on it.
    const narrowed = filtering.collector(repo.git, { ...NO_FILTERS, labels: ['open label'], branches: ['develop'] }, 'date', [dev], undefined)!;
    assert.deepEqual((await narrowed(new AbortController().signal)).commits, []);
    // Two ticked, one of them merged: its merge and what that brought in are there.
    assert.deepEqual(await kept({ pulls: [30, 18] }), [first, last, merged, done].sort());
    const one = await kept({ pulls: [30] });
    for (const hash of [newer, dev, first, last]) { assert.ok(one.includes(hash), hash); }
    assert.match(filtering.note!, /on main and on develop/);
    // Two ticked: each one's own commits, and nothing else.
    assert.deepEqual(await kept({ pulls: [30, 31] }), [first, last, other].sort());
    filtering.enter({ path: 't', folder: false, names: ['t'] });
    assert.deepEqual((await filtering.choices(repo.git, 'labels', '', [], 'date', false)).list.map(choice => choice.value), ['open label']);
  } finally { modules._load = load; }
});
