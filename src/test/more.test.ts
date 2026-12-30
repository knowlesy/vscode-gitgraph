import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import * as path from 'node:path';
import { test } from 'node:test';
import * as branches from '../actions/branches';
import * as changes from '../actions/changes';
import * as commits from '../actions/commits';
import { abortOperation, continueOperation, Plan, Refused, skipCommit } from '../actions/plan';
import * as remotes from '../actions/remotes';
import { readStashes } from '../git/refs';
import { TestRepo } from './repo';

const refuses = (run: Promise<unknown>, why: RegExp): Promise<void> => assert.rejects(run, (error: Error) => {
  assert.ok(error instanceof Refused, String(error));
  assert.match([error.message, error.detail].filter(Boolean).join('\n'), why);
  return true;
});
const act = async (plan: Promise<Plan>): Promise<unknown> => (await plan).run();

test('push under another name sends only what the question listed', async () => {
  const repo = new TestRepo();
  repo.commit('one');
  repo.addRemote();
  repo.run('checkout', '-q', '-b', 'feature', 'origin/main');
  repo.commit('listed');
  const plan = await remotes.push(repo.git, 'feature');
  repo.commit('not listed');
  await refuses(plan.run(), /changed while you were deciding/);
});

test('a remote branch is kept when what else holds its commits has changed', async () => {
  const repo = new TestRepo();
  repo.commit('one');
  repo.addRemote();
  repo.run('checkout', '-q', '-b', 'topic');
  repo.commit('two');
  repo.run('push', '-q', 'origin', 'topic');
  repo.run('checkout', '-q', 'main');
  const plan = await remotes.deleteRemoteBranch(repo.git, 'origin/topic');
  repo.run('branch', '-q', '-D', 'topic');
  await refuses(plan.run(), /changed while you were deciding/);
});

const SECRET = 'secret.txt';
/** A repository that ignores secret.txt. `force` commits the file all the same. */
function ignoring(): { repo: TestRepo; force(message: string): void; mine(): void; kept(): void } {
  const repo = new TestRepo();
  repo.commit('one', '.gitignore', 'secret*\n');
  return {
    repo,
    force: message => { repo.write(SECRET, `${message}\n`); repo.run('add', '-f', SECRET); repo.run('commit', '-q', '-m', message); },
    mine: () => repo.write(SECRET, 'mine\n'),
    kept: () => assert.equal(readFileSync(path.join(repo.root, SECRET), 'utf8'), 'mine\n'),
  };
}

test('merge, cherry-pick and rebase refuse to overwrite an ignored file', async () => {
  const { repo, force, mine, kept } = ignoring();
  repo.run('checkout', '-q', '-b', 'side');
  force('add secret');
  repo.run('checkout', '-q', 'main');
  repo.commit('two', 'two.txt');
  mine();
  await refuses(act(branches.merge(repo.git, 'refs/heads/side', 'side', false)), /secret\.txt/);
  await refuses(act(commits.cherryPick(repo.git, repo.hash('side'))), /secret\.txt/);
  await refuses(act(branches.rebase(repo.git, 'refs/heads/side', 'side')), /secret\.txt/);
  kept();
});

test('drop and stash apply refuse to overwrite an ignored file', async () => {
  const { repo, force, mine, kept } = ignoring();
  force('add secret');
  repo.run('rm', '-q', SECRET);
  repo.run('commit', '-q', '-m', 'remove secret');
  const removal = repo.hash();
  repo.commit('later', 'later.txt');
  mine();
  await refuses(act(branches.dropCommit(repo.git, removal)), /secret\.txt/);
  repo.write(SECRET, 'stashed\n');
  repo.run('add', '-f', SECRET);
  repo.run('stash', 'push', '-q');
  mine();
  const [{ hash }] = await readStashes(repo.git);
  await refuses(act(changes.applyStash(repo.git, hash, false)), /secret\.txt/);
  kept();
});

test('merge and pull refuse to overwrite a nested repository or an ignored file', async () => {
  const repo = new TestRepo();
  repo.commit('one');
  repo.run('checkout', '-q', '-b', 'side');
  repo.commit('tool', 'vendor/tool.txt');
  repo.run('checkout', '-q', 'main');
  repo.write('vendor/tool.txt', 'nested\n');
  repo.run('init', '-q', 'vendor');
  await refuses(act(branches.merge(repo.git, 'refs/heads/side', 'side', false)), /vendor\/tool\.txt/);
  const { repo: here, mine, kept } = ignoring();
  const other = TestRepo.clone(here.addRemote());
  other.write(SECRET, 'theirs\n');
  other.run('add', '-f', SECRET);
  other.run('commit', '-q', '-m', 'their secret');
  other.run('push', '-q');
  mine();
  await refuses(act(remotes.pull(here.git)), /secret\.txt/);
  kept();
});

test('abort and skip refuse to overwrite an ignored file', async () => {
  const { repo, force, mine, kept } = ignoring();
  force('add secret');
  repo.commit('base');
  repo.run('checkout', '-q', '-b', 'side');
  repo.run('rm', '-q', SECRET);
  repo.commit('theirs');
  repo.run('checkout', '-q', 'main');
  repo.commit('ours');
  assert.throws(() => repo.run('merge', '-q', 'side'));
  mine();
  await refuses(abortOperation(repo.git), /secret\.txt/);
  repo.run('rm', '-q', '--cached', '--ignore-unmatch', SECRET);
  kept();
  repo.run('merge', '--abort');
});

test('continue and skip refuse when a commit still to come would overwrite an ignored file', async () => {
  const { repo, force, mine, kept } = ignoring();
  repo.commit('base');
  repo.run('checkout', '-q', '-b', 'side');
  repo.commit('theirs');
  repo.run('checkout', '-q', 'main');
  repo.commit('ours');
  force('add secret');
  assert.throws(() => repo.run('rebase', '-q', 'side'));
  mine();
  await refuses(act(skipCommit(repo.git)), /secret\.txt/);
  repo.write('file.txt', 'resolved\n');
  repo.run('add', 'file.txt');
  await refuses(act(continueOperation(repo.git)), /secret\.txt/);
  kept();
});
