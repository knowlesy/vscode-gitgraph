import { strict as assert } from 'node:assert';
import { chmodSync, unlinkSync } from 'node:fs';
import { test } from 'node:test';
import { blame } from '../git/blame';
import { changedFiles, fileAt, readCommit, WORKING_TREE } from '../git/details';
import { pathAt, readFileHistory } from '../git/fileHistory';
import { readNow } from '../git/fileNow';
import { matchLines, parseChanges, sharedLines } from '../git/lineDiff';
import { Commit, commitReader, readLog } from '../git/log';
import { isHash, isRepoPath, nameProblem } from '../git/names';
import { readRefs, readStashes, splitRemote } from '../git/refs';
import { Cancelled, explain, Git, GitError } from '../git/run';
import { readOperation, readStatus } from '../git/status';
import { TestRepo } from './repo';

const ODD = ['sp ace.txt', 'ha#sh?.txt', '100%.txt', "it's \"quoted\".txt", 'café/naïve.txt', '-dash.txt', ':(top)x.txt', '*.txt', 'tab\there.txt'];

test('names that Git could misread are refused', () => {
  for (const good of ['main', 'feature/x', 'v1.0', 'é', 'a-b_c']) { assert.equal(nameProblem(good), undefined, good); }
  for (const bad of ['', '-f', '--force', 'a b', 'a..b', 'a/', '/a', 'a//b', '.a', 'a/.b', 'a.lock', 'a.', 'HEAD', '@', 'a@{1}', 'a~1', 'a^', 'a:b', 'a?', 'a*', 'a[', 'a\\b', 'a\nb', 'x'.repeat(201)]) {
    assert.ok(nameProblem(bad), JSON.stringify(bad));
  }
  assert.ok(isHash('a'.repeat(40)) && isHash('0'.repeat(64)));
  for (const bad of ['a'.repeat(39), `${'a'.repeat(39)}g`, `${'a'.repeat(40)}\n`, 'HEAD', 7, undefined]) { assert.ok(!isHash(bad)); }
  for (const good of ['a', 'a/b.txt', '..a', '-x']) { assert.ok(isRepoPath(good), good); }
  for (const bad of ['', '/etc/passwd', '../x', 'a/../../x', 'a\\..\\x', 'C:/x', 'a\0b', 3]) { assert.ok(!isRepoPath(bad), String(bad)); }
});

test('a GIT_DIR left in the environment does not point Git at another repository', async () => {
  const mine = new TestRepo(), other = new TestRepo(), hash = mine.commit('Mine');
  other.commit('Other');
  process.env.GIT_DIR = `${other.root}/.git`;
  try { assert.equal((await mine.git.read(['rev-parse', 'HEAD'])).trim(), hash); } finally { delete process.env.GIT_DIR; }
});

test('errors are short, plain and hide sign-in details in addresses', () => {
  assert.equal(explain("hint: do this\nfatal: can't reach https://user:secret@example.com/x.git\n"), "can't reach https://example.com/x.git");
  assert.equal(explain('', 'CONFLICT (content): x'), 'CONFLICT (content): x');
  // A remote chooses this text, so no line may take long.
  const started = Date.now();
  for (const long of ['a'.repeat(100_000), 'a://'.repeat(50_000), '@'.repeat(200_000), `https://${'x'.repeat(200_000)}`]) { explain(long); }
  assert.ok(Date.now() - started < 500, `${Date.now() - started} ms`);
  assert.ok(explain(''));
});

test('running Git: failure, missing program, time limit and cancelling', async () => {
  const { git, root } = new TestRepo();
  await assert.rejects(git.read(['nonsense']), GitError);
  await assert.rejects(new Git('/no/such/git', root).read(['status']), /couldn't be started/);
  await assert.rejects(git.read(['-c', 'alias.wait=!sleep 5', 'wait'], { timeoutMs: 100 }), /longer than 0.1 seconds/);
  const stop = new AbortController();
  const running = git.read(['-c', 'alias.wait=!sleep 5', 'wait'], { signal: stop.signal });
  setTimeout(() => stop.abort(), 50);
  await assert.rejects(running, Cancelled);
  await assert.rejects(git.read(['status'], { signal: AbortSignal.abort() }), Cancelled);
});

test('a hostile environment cannot point Git at another repository', async () => {
  const { git, root } = new TestRepo(), other = new TestRepo();
  process.env.GIT_DIR = `${other.root}/.git`;
  try { assert.equal((await git.read(['rev-parse', '--show-toplevel'])).trim(), root); } finally { delete process.env.GIT_DIR; }
});

test('log output is read correctly wherever the chunks are cut', async () => {
  const repo = new TestRepo();
  repo.commit('Première — ünïcode ✓');
  repo.commit('Second');
  const bytes = await repo.git.bytes(['log', '-z', '--format=%H%x00%P%x00%aN%x00%aE%x00%at%x00%s']);
  for (const size of [1, 7, 1000]) {
    const commits: Commit[] = [], read = commitReader(c => commits.push(c));
    for (let i = 0; i < bytes.length; i += size) { read(bytes.subarray(i, i + size)); }
    assert.deepEqual(commits.map(c => c.subject), ['Second', 'Première — ünïcode ✓']);
    assert.deepEqual(commits[0].parents, [commits[1].hash]);
    assert.equal(commits[0].email, 'ada@example.com');
  }
  const none: Commit[] = [];
  await readLog(repo.git, [], { order: 'date', limit: 5 }, c => none.push(c));
  assert.equal(none.length, 0);
});

test('refs: branches, remotes, both kinds of tag and stashes', async () => {
  const repo = new TestRepo();
  const first = repo.commit('one');
  repo.addRemote();
  repo.run('tag', 'light');
  repo.run('tag', '-a', 'noted', '-m', 'A note');
  repo.run('tag', 'a-file', 'HEAD:file.txt');
  repo.write('file.txt', 'edited');
  repo.run('stash', 'push', '-m', 'half done');
  const { list, defaults } = await readRefs(repo.git);
  assert.deepEqual(list.map(r => [r.kind, r.name, r.hash === first]), [['branch', 'main', true], ['remote', 'origin/main', true], ['tag', 'light', true], ['tag', 'noted', true]]);
  assert.equal(list[0].upstream, 'origin/main');
  assert.notEqual(list[3].object, first);
  assert.equal(defaults.get('origin'), 'main');
  const [stash] = await readStashes(repo.git);
  assert.deepEqual([stash.index, stash.base, stash.message], [0, first, 'On main: half done']);
  assert.deepEqual(splitRemote('team/one/feature/x', ['team', 'team/one']), { remote: 'team/one', branch: 'feature/x' });
  assert.equal(splitRemote('gone/x', ['origin']), undefined);
});

test('status: before the first commit, odd names, renames, conflicts and a detached head', async () => {
  const repo = new TestRepo();
  assert.deepEqual(await readStatus(repo.git), { branch: 'main', ahead: 0, behind: 0, files: [] });
  ODD.forEach(name => repo.write(name, 'x'));
  assert.deepEqual((await readStatus(repo.git)).files.map(f => f.path).sort(), [...ODD].sort());
  const base = repo.commit('odd names');
  repo.run('mv', 'sp ace.txt', 'new name.txt');
  assert.deepEqual((await readStatus(repo.git)).files, [{ path: 'new name.txt', oldPath: 'sp ace.txt', staged: 'R', unstaged: '' }]);
  repo.commit('ours', 'c.txt', 'ours');
  repo.run('checkout', '-q', '-b', 'other', base);
  repo.commit('theirs', 'c.txt', 'theirs');
  assert.equal(await readOperation(repo.git), undefined);
  assert.throws(() => repo.run('merge', 'main'));
  assert.deepEqual((await readStatus(repo.git)).files.filter(f => f.conflict).map(f => f.path), ['c.txt']);
  assert.equal(await readOperation(repo.git), 'merge');
  repo.run('merge', '--abort');
  repo.run('checkout', '-q', '--detach');
  assert.equal((await readStatus(repo.git)).branch, undefined);
});

test('details: first commit, merge, rename, binary and odd names', async () => {
  const repo = new TestRepo();
  ODD.forEach(name => repo.write(name, 'one\ntwo\nthree\nfour\n'));
  const first = repo.commit('Subject\n\nBody line', 'bin', '\0\x01\x02');
  const details = await readCommit(repo.git, first);
  assert.equal(details.message, 'Subject\n\nBody line');
  assert.deepEqual(details.parents, []);
  const files = await changedFiles(repo.git, undefined, first);
  assert.deepEqual(files.map(f => f.path).sort(), [...ODD, 'bin'].sort());
  assert.equal(files.find(f => f.path === 'bin')!.added, undefined);
  assert.equal(files.find(f => f.path === 'sp ace.txt')!.added, 4);
  repo.run('mv', 'sp ace.txt', 'moved.txt');
  const second = repo.commit('move', 'moved.txt', 'one\ntwo\nthree\nfour\nfive\n');
  assert.deepEqual(await changedFiles(repo.git, first, second), [{ status: 'R', oldPath: 'sp ace.txt', path: 'moved.txt', added: 1, removed: 0 }]);
  repo.write('new.txt', 'x');
  repo.write('moved.txt', 'changed');
  assert.deepEqual((await changedFiles(repo.git, second, WORKING_TREE)).map(f => [f.status, f.path, f.untracked ?? false]), [['M', 'moved.txt', false], ['A', 'new.txt', true]]);
  for (const name of ODD.slice(1)) { assert.equal((await fileAt(repo.git, second, name)).toString(), 'one\ntwo\nthree\nfour\n'); }
});

test('blame: commits, unsaved edits, new files, odd names and the end of the file', async () => {
  const repo = new TestRepo();
  for (const name of ODD) { repo.write(name, '1\n2\n'); }
  const one = repo.commit('one', 'a.txt', '1\n2\n3\n');
  const two = repo.commit('two (#7)', 'a.txt', '1\nTWO\n3\n');
  const lines = (await blame(repo.git, 'a.txt', 1, 200))!;
  assert.deepEqual([1, 2, 3].map(n => lines.get(n)!.commit.hash), [one, two, one]);
  assert.deepEqual(lines.get(2)!.commit, {
    hash: two, author: 'Ada Marsh', email: 'ada@example.com', date: lines.get(2)!.commit.date, summary: 'two (#7)',
    path: 'a.txt', previous: { hash: one, path: 'a.txt' }, uncommitted: false,
  });
  const edited = (await blame(repo.git, 'a.txt', 1, 200, 'new\n1\nTWO\n3\n'))!;
  assert.deepEqual([1, 2, 3, 4].map(n => edited.get(n)!.commit.uncommitted), [true, false, false, false]);
  assert.equal(edited.get(3)!.line, 2);
  assert.equal((await blame(repo.git, 'a.txt', 4, 200))!.size, 0);
  for (const name of ODD) { assert.equal((await blame(repo.git, name, 1, 2))!.get(1)!.commit.hash, one, name); }
  repo.write('untracked.txt', 'x');
  assert.equal(await blame(repo.git, 'untracked.txt', 1, 1), undefined);
  const empty = new TestRepo();
  empty.write('a.txt', 'x');
  assert.equal(await blame(empty.git, 'a.txt', 1, 1), undefined);
});

test('file history follows renames through merges and stays connected', async () => {
  const repo = new TestRepo(), text = (n: number): string => Array.from({ length: 9 }, (_, i) => `line ${i}${i === n ? ' changed' : ''}`).join('\n') + '\n';
  const start = repo.commit('start', 'old.txt', text(-1));
  repo.run('checkout', '-q', '-b', 'side');
  repo.run('mv', 'old.txt', 'new.txt');
  const renamed = repo.commit('rename', 'new.txt', text(-1));
  repo.run('checkout', '-q', 'main');
  repo.commit('unrelated', 'other.txt');
  const onMain = repo.commit('edit on main', 'old.txt', text(8));
  repo.run('merge', '-q', '--no-edit', 'side');
  const merge = repo.hash();
  const last = repo.commit('last', 'new.txt', text(1));
  const history = await readFileHistory(repo.git, 'new.txt', 100);
  const byHash = new Map(history.commits.map(c => [c.hash, c]));
  assert.deepEqual([...byHash.keys()].sort(), [start, renamed, onMain, merge, last].sort());
  assert.deepEqual(byHash.get(last)!.parents, [merge]);
  assert.deepEqual(byHash.get(merge)!.parents, [onMain, renamed]);
  assert.deepEqual(byHash.get(onMain)!.parents, [start]);
  assert.deepEqual(history.commits.map(c => c.path), history.commits.map(c => ({ [last]: 'new.txt', [renamed]: 'new.txt', [onMain]: 'old.txt', [start]: 'old.txt' }[c.hash])));
  assert.equal(await pathAt(repo.git, history, byHash.get(merge)!), 'new.txt');
  assert.equal((await readFileHistory(repo.git, 'new.txt', 2)).capped, true);
  assert.equal((await readFileHistory(repo.git, 'missing.txt', 2)).commits.length, 0);
});

test('file history leaves out an unrelated file that later took the old name', async () => {
  const repo = new TestRepo(), text = 'a\nb\nc\nd\ne\nf\n';
  const start = repo.commit('start', 'old.txt', text);
  repo.run('mv', 'old.txt', 'new.txt');
  const renamed = repo.commit('rename', 'new.txt', text);
  repo.commit('another file with the old name', 'old.txt', 'nothing alike\n');
  const last = repo.commit('last', 'new.txt', `${text}g\n`);
  const { commits } = await readFileHistory(repo.git, 'new.txt', 100);
  assert.deepEqual(commits.map(c => c.hash), [last, renamed, start]);
  assert.deepEqual(commits[0].parents, [renamed]);
});

test('the file as it is now: same, unsaved, saved, new, deleted and made again', async () => {
  const repo = new TestRepo(), saved = { onDisk: true }, gone = { onDisk: false };
  repo.write('a.txt', 'one\n');
  assert.equal(await readNow(repo.git, 'a.txt', saved), 'new');
  assert.equal(await readNow(repo.git, 'none.txt', gone), undefined);
  assert.deepEqual(await readFileHistory(repo.git, 'a.txt', 10), { commits: [], names: ['a.txt'], capped: false });
  repo.commit('one', 'a.txt', 'one\n');
  assert.equal(await readNow(repo.git, 'a.txt', saved), undefined);
  assert.equal(await readNow(repo.git, 'a.txt', { onDisk: true, unsaved: 'two\n' }), 'unsaved');
  assert.equal(await readNow(repo.git, 'a.txt', { onDisk: true, unsaved: 'one\n' }), undefined);
  repo.write('a.txt', 'two\n');
  assert.equal(await readNow(repo.git, 'a.txt', saved), 'changed');
  repo.run('add', 'a.txt');
  assert.equal(await readNow(repo.git, 'a.txt', saved), 'changed');
  // The editor holds what was committed, although the file on disk and the index don't.
  assert.equal(await readNow(repo.git, 'a.txt', { onDisk: true, unsaved: 'one\n' }), undefined);
  repo.write('a.txt', 'one\n');
  assert.equal(await readNow(repo.git, 'a.txt', saved), undefined);
  repo.run('add', 'a.txt');
  repo.run('rm', '-q', '--cached', 'a.txt');
  assert.equal(await readNow(repo.git, 'a.txt', saved), undefined);
  repo.run('reset', '-q');
  chmodSync(`${repo.root}/a.txt`, 0o755);
  assert.equal(await readNow(repo.git, 'a.txt', saved), undefined);
  // Line endings that Git converts aren't a difference. Others are.
  repo.write('a.txt', 'one\r\n');
  assert.equal(await readNow(repo.git, 'a.txt', saved), 'changed');
  repo.run('config', 'core.autocrlf', 'true');
  assert.equal(await readNow(repo.git, 'a.txt', saved), undefined);
  assert.equal(await readNow(repo.git, 'a.txt', { onDisk: true, unsaved: 'one\r\n' }), undefined);
  unlinkSync(`${repo.root}/a.txt`);
  assert.equal(await readNow(repo.git, 'a.txt', gone), 'deleted');
  repo.run('commit', '-qam', 'gone');
  assert.equal(await readNow(repo.git, 'a.txt', gone), undefined);
  repo.write('a.txt', 'again\n');
  assert.equal(await readNow(repo.git, 'a.txt', saved), 'new');
  for (const name of ODD) { repo.write(name, 'x'); }
  repo.commit('odd');
  for (const name of ODD) {
    assert.equal(await readNow(repo.git, name, saved), undefined, name);
    assert.equal(await readNow(repo.git, name, { onDisk: true, unsaved: 'y' }), 'unsaved', name);
    repo.write(name, 'z');
    assert.equal(await readNow(repo.git, name, saved), 'changed', name);
  }
});

test('line matching: hunk headers, and every pair really is the same line', async () => {
  assert.deepEqual(parseChanges('@@ -0,0 +1,2 @@\n+x\n@@ -5 +6,0 @@ f\n@@ -9,2 +10 @@'), [
    { a: 0, lengthA: 0, b: 0, lengthB: 2 }, { a: 4, lengthA: 1, b: 6, lengthB: 0 }, { a: 8, lengthA: 2, b: 9, lengthB: 1 },
  ]);
  assert.deepEqual(sharedLines([], 2, 2), [[0, 0], [1, 1]]);
  const { git } = new TestRepo();
  const cases: [string[], string[]][] = [
    [[], []], [[''], ['']], [['a'], []], [[], ['a']], [['a', 'b', 'c'], ['x', 'a', 'c', 'y']],
    [['@@ -1 +1 @@', 'b'], ['b', '@@ -1 +1 @@']], [['\0binary', 'b'], ['b']],
    [Array.from({ length: 500 }, (_, i) => `${i % 7}`), Array.from({ length: 480 }, (_, i) => `${i % 5}`)],
  ];
  for (const [a, b] of cases) {
    const pairs = await matchLines(git, a, b);
    pairs.forEach(([i, j], k) => {
      assert.equal(a[i], b[j]);
      if (k) { assert.ok(i > pairs[k - 1][0] && j > pairs[k - 1][1]); }
    });
    if (a.join() === b.join()) { assert.equal(pairs.length, a.length); }
  }
  assert.deepEqual(await matchLines(git, ['a', 'b', 'c'], ['x', 'a', 'c', 'y']), [[0, 1], [2, 2]]);
});
