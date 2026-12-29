import { strict as assert } from 'node:assert';
import { rmSync, symlinkSync } from 'node:fs';
import * as path from 'node:path';
import { test } from 'node:test';
import { readFileHistory } from '../git/fileHistory';
import { lastChange, present, readChanged, readLog, readNames, Commit } from '../git/log';
import { readStatus } from '../git/status';
import { applyFilters, NO_FILTERS, pullOwn, pullsTouching, reaching } from '../graph/filters';
import { CHANGES, History } from '../graph/history';
import { readLabels } from '../github/lookup';
import { inFolder, parentFolder, within } from '../graph/scope';
import { folder, TestRepo } from './repo';

test('the next folder up ends at the repository', () => {
  assert.equal(parentFolder('a/b c/d.txt'), 'a/b c');
  assert.equal(parentFolder('a/b c'), 'a');
  assert.equal(parentFolder('a'), '');
  assert.equal(parentFolder(''), '');
});

test('a folder holds what is under it, not what only starts the same', () => {
  assert.ok(inFolder('src', 'src/a.ts') && inFolder('src', 'src/lib/a.ts') && inFolder('sub', 'sub'));
  assert.ok(!inFolder('src', 'src2/a.ts') && !inFolder('src/lib', 'src/a.ts'));
});

test('where a path is inside a repository', () => {
  const root = path.resolve('/repo');
  assert.equal(within(root, root), '');
  assert.equal(within(root, path.join(root, 'a', '-b')), 'a/-b');
  assert.equal(within(root, path.join(root, '..b')), '..b');
  assert.equal(within(root, path.resolve('/repo-2')), undefined);
  assert.equal(within(root, path.resolve('/')), undefined);
  const real = folder(), link = `${real}-link`;
  symlinkSync(real, link);
  assert.equal(within(link, real), undefined);
  rmSync(link);
});

/** The subjects of a folder's graph, found the way the window finds them. */
async function graphOf(repo: TestRepo, name: string): Promise<string[]> {
  const tips = repo.run('for-each-ref', '--format=%(objectname)', 'refs/heads').split('\n'), commits: Commit[] = [];
  await readLog(repo.git, tips, { order: 'date', limit: 100 }, commit => commits.push(commit));
  const changed = await readChanged(repo.git, tips, [name]);
  return applyFilters(commits, { ...NO_FILTERS, paths: [name] }, { changed }).map(c => c.subject);
}

test('a folder graph has what changed in it and below, from every branch, whatever the folder is called', async () => {
  const names = ['with space', 'quote"\'d', '-dash', 'ümlaut 目', '*', ':(top)', '[a]'];
  const repo = new TestRepo();
  for (const name of names) { repo.commit(`in ${name}`, `${name}/a.txt`); }
  repo.commit('deeper', 'with space/b/c.txt');
  repo.commit('beside', 'with space 2/a.txt');
  repo.run('checkout', '-q', '-b', 'side');
  repo.commit('on a branch', '-dash/side.txt');
  repo.run('checkout', '-q', 'main');
  for (const name of names) {
    const extra = name === 'with space' ? ['deeper'] : name === '-dash' ? ['on a branch'] : [];
    assert.deepEqual(await graphOf(repo, name), [...extra, `in ${name}`], name);
  }
});

test('a folder that was renamed or deleted, and a repository inside this one', async () => {
  const repo = new TestRepo();
  repo.commit('made', 'old/a.txt');
  repo.run('mv', 'old', 'new');
  repo.run('commit', '-q', '-m', 'renamed');
  assert.deepEqual(await graphOf(repo, 'old'), ['renamed', 'made']);
  assert.deepEqual(await graphOf(repo, 'new'), ['renamed']);
  repo.run('rm', '-qr', 'new');
  repo.run('commit', '-q', '-m', 'removed');
  assert.deepEqual(await graphOf(repo, 'new'), ['removed', 'renamed']);
  repo.write('inner/x.txt', 'x');
  const inner = new TestRepo(path.join(repo.root, 'inner'));
  inner.commit('inside', 'x.txt');
  assert.deepEqual(await graphOf(repo, 'inner'), []);
  repo.run('add', 'inner');
  repo.run('commit', '-q', '-m', 'add the inner repository as a link');
  assert.deepEqual(await graphOf(repo, 'inner'), ['add the inner repository as a link']);
});

test("uncommitted changes sit on the last commit of this branch that changed the folder, not on another branch's", async () => {
  const repo = new TestRepo();
  const mine = repo.commit('mine', 'dir/a.txt');
  repo.commit('elsewhere', 'b.txt');
  repo.run('checkout', '-q', '-b', 'side');
  repo.commit('theirs', 'dir/c.txt');
  repo.run('checkout', '-q', 'main');
  const head = repo.hash();
  assert.equal(await lastChange(repo.git, head, 'dir'), mine);
  assert.equal(await lastChange(repo.git, head, 'nowhere'), undefined);
  repo.write('dir/new file.txt', 'x');
  const { files } = await readStatus(repo.git);
  assert.deepEqual(files.filter(f => inFolder('dir', f.path)).map(f => f.path), ['dir/new file.txt']);
  const commits: Commit[] = [];
  await readLog(repo.git, [repo.hash('side')], { order: 'date', limit: 100 }, commit => commits.push(commit));
  const history = new History(repo.git, { order: 'date', tips: [], head, stashes: [], changes: 1, limit: 100, changesParent: { hash: mine }, collect: async () => ({ commits, capped: false }) });
  const [top] = await history.slice(0, 10);
  assert.deepEqual([top.hash, top.parents], [CHANGES, [mine]]);
});

test('what the filters of a file or folder offer: branches, tags and pull requests that reach its commits', async () => {
  const repo = new TestRepo();
  repo.commit('start', 'other.txt');
  repo.run('tag', 'before');
  repo.run('checkout', '-q', '-b', 'side');
  const inside = repo.commit('change it', 'dir/a.txt');
  repo.run('checkout', '-q', 'main');
  repo.commit('beside (#2)', 'b.txt');
  repo.run('merge', '-q', '--no-ff', '-m', 'Merge pull request #7 from x/side', 'side');
  const tips = [repo.hash('main'), repo.hash('side'), repo.hash('before')], commits: Commit[] = [];
  await readLog(repo.git, tips, { order: 'date', limit: 100 }, commit => commits.push(commit));
  const held = await readChanged(repo.git, tips, ['dir']), reach = reaching(commits, held);
  assert.deepEqual(tips.map(tip => reach.has(tip)), [true, true, false]);
  assert.deepEqual([...pullsTouching(commits, held)], [7]);
  assert.deepEqual(await readNames(repo.git, tips, 'dir'), ['dir/a.txt']);
  // A file's history goes back from what is chosen, not only from what is checked out.
  repo.run('checkout', '-q', '-b', 'later', 'side');
  const more = repo.commit('more', 'dir/a.txt');
  repo.run('checkout', '-q', 'main');
  assert.deepEqual((await readFileHistory(repo.git, 'dir/a.txt', 100)).commits.filter(c => c.parents.length < 2).map(c => c.hash), [inside]);
  assert.deepEqual((await readFileHistory(repo.git, 'dir/a.txt', 100, undefined, [more])).commits.map(c => c.hash), [more, inside]);
});

test("pull requests by state: the list's facts, and each one's own commits", async () => {
  const repo = new TestRepo();
  const start = repo.commit('start', 'a.txt');
  repo.run('checkout', '-q', '-b', 'side');
  const mine = repo.commit('on the branch', 'b.txt');
  repo.run('checkout', '-q', 'main');
  const later = repo.commit('later', 'c.txt');
  const commits: Commit[] = [];
  await readLog(repo.git, [later, mine], { order: 'date', limit: 100 }, commit => commits.push(commit));
  const places = new Map(commits.map((c, i) => [c.hash, i])), base = new Set([later, start]);
  assert.deepEqual(pullOwn(commits, places, { state: 'open', head: mine }, base), [mine]);
  assert.deepEqual(pullOwn(commits, places, { state: 'merged', merge: later }, base), [later]);
  assert.deepEqual(pullOwn(commits, places, { state: 'draft', head: 'f'.repeat(40) }, base), []);
  assert.deepEqual(await present(repo.git, [mine, 'f'.repeat(40)]), new Set([mine]));
  const page = [{ number: 1, state: 'open', title: 'a', head: { sha: mine }, base: { ref: 'main' } }, { number: 2, state: 'open', draft: true },
    { number: 3, state: 'closed', merged_at: 'x', merge_commit_sha: later }, { number: 4, state: 'closed', merge_commit_sha: later }];
  const { pulls } = await readLabels(async () => Response.json(page), 'made-up', { owner: 'example', name: 'tides' });
  assert.deepEqual([...pulls.values()].map(p => p.state), ['open', 'draft', 'merged', 'closed']);
  assert.deepEqual(pulls.get(4), { title: '', state: 'closed', base: '', head: undefined, merge: undefined });
});
