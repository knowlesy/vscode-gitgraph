import { strict as assert } from 'node:assert';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import * as path from 'node:path';
import { test } from 'node:test';
import * as branches from '../actions/branches';
import * as changes from '../actions/changes';
import * as commits from '../actions/commits';
import { abortOperation, Done, Plan, Refused, skipCommit } from '../actions/plan';
import { commandLink, plain } from '../text';
import { folder, TestRepo } from './repo';

const act = async (plan: Promise<Plan>): Promise<Done> => (await plan).run();
const refuses = (run: Promise<unknown>, why: RegExp): Promise<void> => assert.rejects(run, (error: Error) => {
  assert.ok(error instanceof Refused, String(error));
  assert.match([error.message, error.detail].filter(Boolean).join('\n'), why);
  return true;
});
const read = (repo: TestRepo, file: string): string => readFileSync(path.join(repo.root, file), 'utf8');
const undo = (repo: TestRepo, done: Done): void => {
  assert.ok(done.undo);
  for (const part of done.undo.split(' && ')) { repo.run(...part.split(' ').slice(1)); }
};

test('1: a reset refuses an ignored file whose name differs only in letter case', async () => {
  const repo = new TestRepo(), a = repo.commit('a', 'Keys.env', 'EXAMPLE=1\n');
  repo.run('rm', '-q', 'Keys.env');
  repo.commit('b', '.gitignore', 'keys.env\n');
  repo.write('keys.env', 'mine\n');
  if (!existsSync(path.join(repo.root, 'KEYS.ENV'))) { return; } // Only a disk that ignores case has this fault.
  await refuses(act(branches.resetBranch(repo.git, a, 'hard')), /keys\.env/);
  assert.equal(read(repo, 'keys.env'), 'mine\n');
});

test('2: a reset refuses work inside a nested repository', async () => {
  const repo = new TestRepo(), a = repo.commit('a', 'vendor/tool.txt', 'committed\n');
  repo.run('rm', '-q', '-r', 'vendor');
  repo.commit('b');
  repo.write('vendor/tool.txt', 'nested\n');
  repo.run('init', '-q', 'vendor');
  await refuses(act(branches.resetBranch(repo.git, a, 'hard')), /vendor\/tool\.txt/);
  assert.equal(read(repo, 'vendor/tool.txt'), 'nested\n');
});

test('4: discard leaves work inside a submodule, and says so', async () => {
  const inner = new TestRepo(folder());
  inner.commit('v1', 's', 'sub v1\n');
  const repo = new TestRepo();
  repo.commit('one');
  repo.run('-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', inner.root, 'sub');
  repo.run('commit', '-q', '-m', 'sub');
  repo.run('config', 'submodule.recurse', 'true');
  repo.write('sub/s', 'unsaved work\n');
  await refuses(act(changes.discardChanges(repo.git)), /submodule/);
  repo.write('file.txt', 'edit\n');
  const plan = await changes.discardChanges(repo.git);
  assert.match(plan.confirm!.detail, /stays[\s\S]*sub/);
  const done = await plan.run();
  assert.match(done.message, /1 file\./);
  assert.equal(read(repo, 'sub/s'), 'unsaved work\n');
});

test('7: the undo of discard and of resets brings back what was staged', async () => {
  for (const later of ['WORK AFTER\n', 'one\n']) {
    for (const what of ['discard', 'hard', 'mixed'] as const) {
      const repo = new TestRepo(), head = repo.commit('one', 'f', 'one\n');
      repo.write('f', 'STAGED\n');
      repo.run('add', 'f');
      repo.write('f', later);
      const done = await act(what === 'discard' ? changes.discardChanges(repo.git) : branches.resetBranch(repo.git, head, what));
      undo(repo, done);
      assert.equal(repo.run('show', ':f'), 'STAGED', `${what} ${JSON.stringify(later)}`);
      assert.equal(read(repo, 'f'), later);
    }
  }
});

test('5, 6, 13: nothing is done when what the question described has changed', async () => {
  const repo = new TestRepo(), base = repo.commit('base');
  for (const name of ['x', 'y']) { repo.run('checkout', '-q', '-b', name, base); repo.commit(name); }
  repo.run('checkout', '-q', 'main');
  repo.commit('ours');
  const join = (name: string): void => { assert.throws(() => repo.run('merge', '-q', name)); };
  join('x');
  const abort = await abortOperation(repo.git);
  repo.run('merge', '--abort');
  join('y');
  repo.write('file.txt', 'my fix\n');
  await refuses(abort.run(), /in progress/);
  assert.equal(read(repo, 'file.txt'), 'my fix\n');
  repo.run('merge', '--abort');

  repo.write('file.txt', 'first\n');
  const discard = await changes.discardChanges(repo.git);
  repo.write('file.txt', 'second\n');
  await refuses(discard.run(), /file\.txt/);
  assert.equal(read(repo, 'file.txt'), 'second\n');

  repo.run('checkout', '-q', 'file.txt');
  repo.commit('t1', 'file.txt', 'one\n');
  repo.commit('t2', 'file.txt', 'two\n');
  assert.throws(() => repo.run('rebase', '-q', '--onto', 'x', 'HEAD~2'));
  const skip = await skipCommit(repo.git);
  repo.write('file.txt', 'resolved\n');
  repo.run('add', 'file.txt');
  assert.throws(() => repo.run('-c', 'core.editor=true', 'rebase', '--continue'));
  await refuses(skip.run(), /changed/);
});

test('8, 9: commits that only the checked-out commit holds are named before they are left', async () => {
  const repo = new TestRepo();
  repo.commit('one');
  repo.run('checkout', '-q', '-b', 'topic');
  repo.commit('only here', 'o.txt');
  repo.run('checkout', '-q', '--detach');
  assert.match((await branches.deleteBranch(repo.git, 'topic')).confirm!.detail, /on no other branch or tag[\s\S]*only here[\s\S]*checked out/);
  repo.run('branch', '-q', '-D', 'topic');
  for (const plan of [branches.checkoutBranch(repo.git, 'main'), branches.resetBranch(repo.git, repo.hash('main'), 'mixed'), commits.checkoutCommit(repo.git, repo.hash('main'))]) {
    assert.match((await plan).confirm!.detail, /only here/);
  }
});

test('15, 16: git add -N and hidden edits are refused in plain words', async () => {
  const repo = new TestRepo(), head = repo.commit('one', 'cfg', 'a\n');
  repo.write('new', 'x\n');
  repo.run('add', '-N', 'new');
  await refuses(changes.discardChanges(repo.git), /git add -N/);
  repo.run('reset', '-q', 'new');
  for (const flag of ['assume-unchanged', 'skip-worktree']) {
    repo.run('update-index', `--${flag}`, 'cfg');
    repo.write('cfg', 'mine\n');
    await refuses(branches.resetBranch(repo.git, head, 'hard'), /edited/);
    assert.equal(read(repo, 'cfg'), 'mine\n');
    repo.run('update-index', `--no-${flag}`, 'cfg');
    repo.run('checkout', '-q', 'cfg');
  }
});

test('1, 2: the other actions that write files refuse too, and a change of letter case alone is allowed', async () => {
  const repo = new TestRepo(), a = repo.commit('a', 'Keys.env', 'EXAMPLE=1\n');
  repo.run('rm', '-q', 'Keys.env');
  repo.commit('b', '.gitignore', 'Keys.env\nkeys.env\n');
  repo.run('branch', 'old', a);
  repo.write('Keys.env', 'mine\n');
  for (const plan of [() => branches.checkoutBranch(repo.git, 'old'), () => commits.checkoutCommit(repo.git, a), () => commits.revertCommit(repo.git, repo.hash())]) {
    await refuses(plan(), /Keys\.env/);
  }
  const renamed = new TestRepo(), before = renamed.commit('a', 'Name.txt', 'x\n');
  renamed.run('mv', 'Name.txt', 'name.txt');
  renamed.commit('b');
  await act(branches.resetBranch(renamed.git, before, 'hard'));
  assert.equal(read(renamed, 'Name.txt'), 'x\n');
});

test('3: text from a repository is shown with no link or icon in it', () => {
  const link = plain('Revert "[Click to fix](command:workbench.action.quickOpen) $(flame)"');
  assert.doesNotMatch(link, /\]\(|\$\(/);
  assert.equal(link.replace(/\u2060/g, ''), 'Revert "[Click to fix](command:workbench.action.quickOpen) $(flame)"');
});

test('3: nothing but ui/show.ts opens a notification, progress, list or input box', () => {
  const source = path.join(__dirname, '..', '..', 'src');
  const files = readdirSync(source, { recursive: true, encoding: 'utf8' }).filter(file => file.endsWith('.ts') && !/[\\/]show\.ts$/.test(file));
  const found = files.filter(file => /window\s*\.\s*(show\w*(Message|QuickPick|InputBox)|withProgress|setStatusBarMessage|createQuickPick|createInputBox)\b/.test(readFileSync(path.join(source, file), 'utf8')));
  assert.deepEqual(found, []);
});

test('12: a hover link holds a file name with brackets', () => {
  const link = commandLink('Details', 'ggraph.openCommit', { file: '1) plan (.txt' });
  assert.equal(link.slice(link.indexOf('(')).match(/[()]/g)!.length, 2);
});
