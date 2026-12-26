import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { compare, differingRange, Pairs, splitLines } from '../compare/align';
import { matchLines } from '../git/lineDiff';
import { Fetch, findPullRequest, LookupFailed, readPullRequest } from '../github/lookup';
import { commitUrl, findGitHubRepo, gitHubRepo, pullRequestNumber, pullRequestUrl } from '../github/pullRequest';
import { age, clip, inline, listed, plural, stamp } from '../text';
import { TestRepo } from './repo';

test('ages and short text', () => {
  const now = 1_700_000_000, ago = (seconds: number): string => age(now - seconds, now);
  assert.deepEqual([0, 59, 60, 7200, 86_400 * 2, 86_400 * 8, 86_400 * 100, 86_400 * 800].map(ago),
    ['just now', 'just now', '1 minute ago', '2 hours ago', '2 days ago', '1 week ago', '3 months ago', '2 years ago']);
  assert.equal(ago(-500), 'just now');
  assert.match(stamp(now), /^2023-11-1[45] \d\d:\d\d$/);
  assert.equal(clip('👍👍👍', 2), '👍…');
  assert.equal(plural(1, 'file'), '1 file');
  assert.equal(listed(['a', 'b', 'c'], 2), '• a\n• b\nand 1 more');
  assert.equal(inline(['a', 'b', 'c'], 2), 'a, b and 1 more');
  assert.equal(inline(['a']), 'a');
});

test('pull request numbers in commit messages', () => {
  const cases: [string, number | undefined][] = [
    ['Add search (#12)', 12], ['Merge pull request #12 from someone/branch', 12], ['Revert "Add search (#12)" (#15)', 15],
    ['Fix #12', undefined], ['(#0)', undefined], ['(#99999999999)', undefined], ['', undefined], [`${'('.repeat(300_000)}#1`, undefined],
  ];
  for (const [subject, number] of cases) { assert.equal(pullRequestNumber(subject), number, subject.slice(0, 50)); }
});

test('only github.com addresses count as GitHub', () => {
  const repo = { owner: 'octo', name: 'hello.world' };
  for (const good of ['https://github.com/octo/hello.world', 'https://github.com/octo/hello.world.git', 'https://user:token@github.com/octo/hello.world/', 'git@github.com:octo/hello.world.git', 'ssh://git@github.com/octo/hello.world', 'ssh://git@github.com:22/octo/hello.world.git']) {
    assert.deepEqual(gitHubRepo(good), repo, good);
  }
  for (const bad of ['', 'https://github.com.evil.example/octo/x', 'https://evil.example/github.com/octo/x', 'https://notgithub.com/octo/x', 'https://githubxcom/octo/x', 'https://github.com/octo', 'https://github.com/octo/..', 'https://github.com/octo/x/../../y', 'https://evil.example/@github.com/octo/x', '/home/me/github.com/octo/x']) {
    assert.equal(gitHubRepo(bad), undefined, bad);
  }
  assert.equal(pullRequestUrl(repo, 3), 'https://github.com/octo/hello.world/pull/3');
  assert.equal(commitUrl(repo, 'abc'), 'https://github.com/octo/hello.world/commit/abc');
});

test('the upstream remote wins, then origin', async () => {
  const repo = new TestRepo();
  assert.equal(await findGitHubRepo(repo.git), undefined);
  repo.run('remote', 'add', 'elsewhere', 'https://example.com/a/b');
  assert.equal(await findGitHubRepo(repo.git), undefined);
  repo.run('remote', 'add', 'origin', 'https://github.com/me/fork');
  assert.equal((await findGitHubRepo(repo.git))?.owner, 'me');
  repo.run('remote', 'add', 'upstream', 'https://github.com/them/main');
  assert.equal((await findGitHubRepo(repo.git))?.owner, 'them');
});

const REPO = { owner: 'octo', name: 'hello' }, HASH = 'a'.repeat(40);

test('GitHub lookup sends only the repository and number, and only to api.github.com', async () => {
  const calls: { url: string; init: RequestInit }[] = [];
  const answer: Fetch = async (url, init) => {
    calls.push({ url, init });
    return Response.json(url.includes('/files') ? [{ filename: '<b>x</b>', status: 'added', additions: 2, deletions: 0 }, 7]
      : { title: '<img src=x>', state: 'closed', merged: true, user: { login: 'ada' }, body: null, changed_files: 5 });
  };
  const pull = await readPullRequest(answer, 'made-up', REPO, 12);
  assert.deepEqual(calls.map(c => c.url), ['https://api.github.com/repos/octo/hello/pulls/12', 'https://api.github.com/repos/octo/hello/pulls/12/files?per_page=100']);
  for (const { init } of calls) {
    assert.equal(init.redirect, 'error');
    assert.equal(init.body, undefined);
    assert.deepEqual(Object.keys(init.headers as object).sort(), ['Accept', 'Authorization', 'User-Agent', 'X-GitHub-Api-Version']);
  }
  assert.deepEqual(pull, {
    number: 12, title: '<img src=x>', state: 'merged', author: 'ada', body: '', moreFiles: true,
    files: [{ path: '<b>x</b>', status: 'added', added: 2, removed: 0 }, { path: '', status: '', added: 0, removed: 0 }],
  });
  assert.equal(await findPullRequest(async () => Response.json([{ number: 9 }]), 'made-up', REPO, HASH), 9);
  assert.equal(await findPullRequest(async () => Response.json([]), 'made-up', REPO, HASH), undefined);
  assert.equal(await findPullRequest(async () => assert.fail('no request expected'), 'made-up', REPO, 'HEAD'), undefined);
});

test('GitHub lookup failures are explained and never contain the token', async () => {
  const failures: [Fetch, RegExp][] = [
    [async () => new Response('', { status: 401 }), /Sign in again/], [async () => new Response('', { status: 404 }), /no such pull request/],
    [async () => new Response('', { status: 429 }), /asked too often/], [async () => new Response('', { status: 500 }), /500/],
    [async () => new Response('not json'), /could not be read/], [async () => { throw new Error('made-up leaked'); }, /couldn't be reached/],
  ];
  for (const [answer, why] of failures) {
    await assert.rejects(readPullRequest(answer, 'made-up', REPO, 1), (error: Error) => {
      assert.ok(error instanceof LookupFailed);
      assert.match(error.message, why);
      assert.doesNotMatch(error.message, /made-up/);
      return true;
    });
  }
  await assert.rejects(readPullRequest(async () => assert.fail(), 'made-up', REPO, 1.5), LookupFailed);
});

test('a lookup that is no longer needed is stopped', { timeout: 5000 }, async () => {
  const stop = new AbortController();
  const never: Fetch = (_, { signal }) => new Promise((_resolve, reject) => {
    if (signal?.aborted) { reject(new Error('aborted')); }
    signal?.addEventListener('abort', () => reject(new Error('aborted')));
  });
  const first = readPullRequest(never, 'made-up', REPO, 1, stop.signal);
  stop.abort();
  await assert.rejects(first, LookupFailed);
  await assert.rejects(readPullRequest(never, 'made-up', REPO, 1, stop.signal), LookupFailed);

  // The answer has started, but never ends.
  const late = new AbortController();
  const stalls: Fetch = async (_, init) => new Response(new ReadableStream({ start: body => init.signal!.addEventListener('abort', () => body.error(new Error('stopped'))) }));
  const second = readPullRequest(stalls, 'made-up', REPO, 1, late.signal);
  setTimeout(() => late.abort(), 50);
  await assert.rejects(second, LookupFailed);
});

test('lines are split as Git does', () => {
  assert.deepEqual(splitLines(''), []);
  assert.deepEqual(splitLines('a\r\nb\n'), ['a', 'b']);
  assert.deepEqual(splitLines('a\n\nb'), ['a', '', 'b']);
  assert.deepEqual(splitLines('a\rb\n'), ['a\rb']);
});

test('the differing part of a line', () => {
  assert.deepEqual(differingRange('const limit = 20;', 'const limit = 10;'), [14, 16]);
  assert.deepEqual(differingRange('a b', 'a b c'), [3, 3]);
  assert.deepEqual(differingRange('aa', 'a a'), [0, 2]);
});

test('three versions line up against the base, with insertions sharing rows', async () => {
  const { git } = new TestRepo();
  const files = ['a\nb\nc\nd\n', 'a\nB\nc\nd\n', 'new\na\nb\nd\nend\n'].map(splitLines);
  const pairs: Pairs[] = await Promise.all(files.map((file, i) => (i ? matchLines(git, files[0], file) : [])));
  const { rows, hunks, changed, folds } = compare(files, 0, pairs);
  assert.deepEqual(rows.map(r => r.text), [[null, null, 'new'], ['a', 'a', 'a'], ['b', 'B', 'b'], ['c', 'c', null], ['d', 'd', 'd'], [null, null, 'end']]);
  assert.deepEqual(rows.map(r => r.line), [[0, 0, 1], [1, 1, 2], [2, 2, 3], [3, 3, 0], [4, 4, 4], [0, 0, 5]]);
  assert.deepEqual(rows[2].diff, [null, { range: [0, 1] }, null]);
  assert.deepEqual(rows[3].diff, [null, null, { range: null }]);
  assert.deepEqual(hunks, [{ row: 0, length: 1 }, { row: 2, length: 2 }, { row: 5, length: 1 }]);
  assert.deepEqual(changed, [0, 1, 3]);
  assert.deepEqual(folds, []);
});

test('every line of every version appears once and in order, for generated files and any base', async () => {
  const { git } = new TestRepo();
  const make = (seed: number): string[] => Array.from({ length: 120 }, (_, i) => `${(i * seed) % 17} ${i % (seed + 2)}`).filter((_, i) => i % (seed + 3) !== 0);
  const files = [make(1), make(2), make(3), []];
  for (let base = 0; base < files.length; base++) {
    const pairs = await Promise.all(files.map((file, i) => (i === base ? [] : matchLines(git, files[base], file))));
    const { rows } = compare(files, base, pairs);
    files.forEach((file, column) => {
      assert.deepEqual(rows.flatMap(r => (r.line[column] ? [r.text[column]] : [])), file);
      assert.deepEqual(rows.flatMap(r => (r.line[column] ? [r.line[column]] : [])), file.map((_, i) => i + 1));
      rows.forEach(r => assert.equal(r.diff[column] === null, r.text[column] === r.text[base]));
    });
  }
});

test('long unchanged runs fold, with a few lines kept around each change', () => {
  const file = Array.from({ length: 100 }, (_, i) => `line ${i}`), other = file.map((line, i) => (i === 50 ? 'changed' : line));
  const pairs = file.flatMap((_, i): Pairs => (i === 50 ? [] : [[i, i]]));
  assert.deepEqual(compare([file, other], 0, [[], pairs]).folds, [{ row: 0, length: 47 }, { row: 54, length: 46 }]);
  assert.deepEqual(compare([file, file], 0, [[], file.map((_, i): [number, number] => [i, i])]).folds, [{ row: 0, length: 100 }]);
});

test('the largest file allowed lines up quickly', async t => {
  const { git } = new TestRepo();
  const file = Array.from({ length: 20_000 }, (_, i) => `value ${(i * 7919) % 1000}`), other = file.map((line, i) => (i % 3 ? line : `${line}!`));
  const started = Date.now();
  const { rows } = compare([file, other], 0, [[], await matchLines(git, file, other)]);
  t.diagnostic(`20,000 lines in ${Date.now() - started} ms, ${rows.length} rows`);
  assert.ok(Date.now() - started < 10_000);
});
