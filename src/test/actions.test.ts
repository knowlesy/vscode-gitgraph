import { strict as assert } from 'node:assert';
import { existsSync, readFileSync } from 'node:fs';
import * as path from 'node:path';
import { test } from 'node:test';
import * as branches from '../actions/branches';
import * as changes from '../actions/changes';
import * as commits from '../actions/commits';
import { abortOperation, continueOperation, Done, Plan, Refused, skipCommit, word } from '../actions/plan';
import * as remotes from '../actions/remotes';
import { readRefs, readStashes } from '../git/refs';
import { readOperation, readStatus } from '../git/status';
import { TestRepo } from './repo';

const act = async (plan: Promise<Plan>): Promise<Done> => (await plan).run();
const refuses = (plan: Promise<unknown>, why: RegExp): Promise<void> => assert.rejects(plan, (error: Error) => {
  assert.ok(error instanceof Refused, String(error));
  assert.match([error.message, error.detail].filter(Boolean).join('\n'), why);
  return true;
});
const read = (repo: TestRepo, file = 'file.txt'): string => readFileSync(path.join(repo.root, file), 'utf8');
/** Runs the command the user is given to put things back. */
const undo = (repo: TestRepo, done: Done): string => {
  assert.ok(done.undo);
  return done.undo.split(' && ').map(part => {
    const [program, ...args] = part.split(' ').map(arg => arg.replace(/^'|'$/g, ''));
    assert.equal(program, 'git');
    return repo.run(...args);
  }).join('\n');
};
const branch = async (repo: TestRepo): Promise<string | undefined> => (await readStatus(repo.git)).branch;

/** main: one, two. side: one, three, four, each in its own file. */
function forked(): { repo: TestRepo; one: string; two: string; three: string; four: string } {
  const repo = new TestRepo(), one = repo.commit('one');
  repo.run('checkout', '-q', '-b', 'side');
  const three = repo.commit('three', 'three.txt'), four = repo.commit('four', 'four.txt');
  repo.run('checkout', '-q', 'main');
  return { repo, one, two: repo.commit('two', 'two.txt'), three, four };
}

/** main and side both change file.txt, so joining them conflicts. */
function conflicting(): { repo: TestRepo; base: string; ours: string; theirs: string } {
  const repo = new TestRepo(), base = repo.commit('base');
  repo.run('checkout', '-q', '-b', 'side');
  const theirs = repo.commit('theirs');
  repo.run('checkout', '-q', 'main');
  return { repo, base, ours: repo.commit('ours'), theirs };
}

test('commands to undo are safe to paste, whatever a branch is called', () => {
  assert.equal(word('feature/x-1'), 'feature/x-1');
  assert.equal(word('a;rm'), "'a;rm'");
  assert.equal(word("a'$(x)"), "'a'\\''$(x)'");
});

test('create a branch, with and without checking it out', async () => {
  const { repo, one, two } = forked();
  const made = await act(branches.createBranch(repo.git, 'new', one, false));
  assert.equal(repo.hash('new'), one);
  assert.equal(await branch(repo), 'main');
  undo(repo, made);
  const checked = await act(branches.createBranch(repo.git, 'new', one, true));
  assert.equal(await branch(repo), 'new');
  undo(repo, checked);
  assert.equal(repo.hash(), two);
  await refuses(branches.createBranch(repo.git, 'side', one, false), /already a branch/);
  await refuses(branches.createBranch(repo.git, '--force', one, false), /dash/);
});

test('check out a branch, and stop when that would overwrite changes', async () => {
  const { repo } = forked();
  const done = await act(branches.checkoutBranch(repo.git, 'side'));
  assert.equal(await branch(repo), 'side');
  undo(repo, done);
  assert.equal(await branch(repo), 'main');
  await refuses(branches.checkoutBranch(repo.git, 'main'), /already checked out/);
  await refuses(branches.checkoutBranch(repo.git, 'gone'), /no branch called gone/);
  repo.write('four.txt', 'mine');
  await refuses(act(branches.checkoutBranch(repo.git, 'side')), /four\.txt/);
  assert.equal(read(repo, 'four.txt'), 'mine');
});

test('check out a remote branch, making a local one only if needed', async () => {
  const { repo, four } = forked();
  repo.addRemote();
  repo.run('push', '-q', 'origin', 'side');
  repo.run('branch', '-D', 'side');
  await act(branches.checkoutRemoteBranch(repo.git, 'origin/side'));
  assert.equal(await branch(repo), 'side');
  assert.equal(repo.hash(), four);
  assert.equal((await readStatus(repo.git)).upstream, 'origin/side');
  repo.run('checkout', '-q', 'main');
  assert.match((await act(branches.checkoutRemoteBranch(repo.git, 'origin/side'))).message, /existing local branch/);
  await refuses(branches.checkoutRemoteBranch(repo.git, 'gone/side'), /no longer exists/);
});

test('rename a branch', async () => {
  const { repo, four } = forked();
  const done = await act(branches.renameBranch(repo.git, 'side', 'better'));
  assert.equal(repo.hash('better'), four);
  undo(repo, done);
  assert.equal(repo.hash('side'), four);
  await refuses(branches.renameBranch(repo.git, 'side', 'main'), /already a branch/);
});

test('delete a branch names the commits that would be lost', async () => {
  const { repo, three, four } = forked();
  const plan = await branches.deleteBranch(repo.git, 'side');
  assert.match(plan.confirm!.detail, /2 commits on it are on no other branch/);
  assert.match(plan.confirm!.detail, new RegExp(`${four.slice(0, 8)} four[^]*${three.slice(0, 8)} three`));
  const done = await plan.run();
  assert.throws(() => repo.hash('refs/heads/side'));
  undo(repo, done);
  assert.equal(repo.hash('side'), four);
  repo.run('branch', 'copy', 'side');
  assert.match((await branches.deleteBranch(repo.git, 'side')).confirm!.detail, /none are lost/);
  await refuses(branches.deleteBranch(repo.git, 'main'), /checked out/);
  const late = await branches.deleteBranch(repo.git, 'side');
  repo.run('branch', '-f', 'side', 'main');
  await refuses(late.run(), /moved while you were deciding/);
  assert.equal(repo.hash('side'), repo.hash('main'));
});

test('merge, and refuse when there is nothing to merge or work is uncommitted', async () => {
  const { repo, one, two, four } = forked();
  const done = await act(branches.merge(repo.git, 'refs/heads/side', 'side', false));
  assert.equal(repo.run('log', '-1', '--format=%s'), "Merge branch 'side'");
  assert.equal(repo.run('log', '-1', '--format=%P'), `${two} ${four}`);
  await refuses(branches.merge(repo.git, one, 'one', false), /already has everything/);
  undo(repo, done);
  assert.equal(repo.hash(), two);
  repo.write('file.txt', 'edited');
  await refuses(branches.merge(repo.git, 'refs/heads/side', 'side', false), /uncommitted changes in 1 file/);
  repo.run('checkout', '-q', '--', '.');
  repo.run('checkout', '-q', '-b', 'behind', one);
  await act(branches.merge(repo.git, 'refs/heads/side', 'side', true));
  assert.equal(repo.run('log', '-1', '--format=%P'), `${one} ${four}`);
});

test('a merge conflict is explained, blocks other actions, and can be aborted or continued', async () => {
  const { repo, ours, theirs } = conflicting();
  const stopped = await act(branches.merge(repo.git, 'refs/heads/side', 'side', false));
  assert.equal(stopped.stopped, 'merge');
  assert.match(stopped.message, /1 file has conflicts: file\.txt\. Fix/);
  await refuses(branches.checkoutBranch(repo.git, 'side'), /merge is still in progress/);
  await refuses(changes.discardChanges(repo.git), /merge is still in progress/);
  await refuses(continueOperation(repo.git), /Fix these files/);
  await refuses(skipCommit(repo.git), /no commits to skip/);
  await act(abortOperation(repo.git));
  assert.equal(repo.hash(), ours);
  assert.equal(read(repo), 'ours\n');
  await refuses(abortOperation(repo.git), /Nothing is in progress/);

  await act(branches.merge(repo.git, 'refs/heads/side', 'side', false));
  repo.write('file.txt', 'both\n');
  repo.run('add', '-A');
  await act(continueOperation(repo.git));
  assert.equal(repo.run('log', '-1', '--format=%P'), `${ours} ${theirs}`);
  assert.equal(await readOperation(repo.git), undefined);
});

test('rebase says what is replaced, refuses dirty or merged work, and can be undone', async () => {
  const { repo, two, four } = forked();
  repo.run('checkout', '-q', 'side');
  const plan = await branches.rebase(repo.git, 'refs/heads/main', 'main');
  assert.match(plan.confirm!.detail, /2 commits on side will be replaced/);
  const done = await plan.run();
  assert.equal(repo.hash('HEAD~2'), two);
  undo(repo, done);
  assert.equal(repo.hash(), four);
  repo.write('file.txt', 'edited');
  await refuses(branches.rebase(repo.git, 'refs/heads/main', 'main'), /uncommitted changes/);
  repo.run('checkout', '-q', '--', '.');
  repo.run('merge', '-q', '--no-edit', 'main');
  await refuses(branches.rebase(repo.git, 'refs/heads/main', 'main'), /already on top/);
  repo.run('checkout', '-q', 'main');
  repo.commit('later', 'later.txt');
  repo.run('checkout', '-q', 'side');
  await refuses(branches.rebase(repo.git, 'refs/heads/main', 'main'), /1 merge commit would be flattened/);
  repo.run('checkout', '-q', '--detach');
  await refuses(branches.rebase(repo.git, 'refs/heads/main', 'main'), /Check out a branch first/);
});

test('a rebase conflict: continue to the end, skip, or abort', async () => {
  const start = async (): Promise<{ repo: TestRepo; theirs: string; ours: string }> => {
    const made = conflicting();
    made.repo.run('checkout', '-q', 'side');
    assert.equal((await act(branches.rebase(made.repo.git, 'refs/heads/main', 'main'))).stopped, 'rebase');
    return made;
  };
  const a = await start();
  a.repo.write('file.txt', 'both\n');
  a.repo.run('add', '-A');
  assert.equal((await act(continueOperation(a.repo.git))).stopped, undefined);
  assert.equal(a.repo.hash('HEAD~1'), a.ours);
  assert.equal(await branch(a.repo), 'side');
  const b = await start();
  await act(skipCommit(b.repo.git));
  assert.equal(b.repo.hash(), b.ours);
  const c = await start();
  await act(abortOperation(c.repo.git));
  assert.equal(c.repo.hash(), c.theirs);
});

test('nothing happens if the repository changes while a question is open', async () => {
  const { repo, one } = forked();
  repo.run('checkout', '-q', 'side');
  const plans = [await branches.rebase(repo.git, 'refs/heads/main', 'main'), await branches.resetBranch(repo.git, one, 'hard'), await branches.dropCommit(repo.git, repo.hash())];
  const now = repo.commit('meanwhile', 'meanwhile.txt');
  for (const plan of plans) { await refuses(plan.run(), /changed while you were deciding/); }
  assert.equal(repo.hash(), now);
});

test('reset: soft and mixed keep the changes, hard names them and can bring them back', async () => {
  const { repo, three, four } = forked();
  repo.run('checkout', '-q', 'side');
  const soft = await act(branches.resetBranch(repo.git, three, 'soft'));
  assert.deepEqual((await readStatus(repo.git)).files.map(f => f.staged), ['A']);
  undo(repo, soft);
  undo(repo, await act(branches.resetBranch(repo.git, three, 'mixed')));
  assert.equal(repo.hash(), four);
  repo.write('three.txt', 'unsaved work');
  repo.write('note.txt', 'untracked');
  const plan = await branches.resetBranch(repo.git, three, 'hard');
  assert.match(plan.confirm!.detail, /1 commit will leave side:\n• \w{8} four[^]*1 file will be discarded:\n• three\.txt/);
  const done = await plan.run();
  assert.equal(read(repo, 'three.txt'), 'three\n');
  assert.equal(read(repo, 'note.txt'), 'untracked');
  undo(repo, done);
  assert.equal(repo.hash(), four);
  assert.equal(read(repo, 'three.txt'), 'unsaved work');
});

test('a hard reset never overwrites a file Git does not track', async () => {
  const { repo, two, one } = forked();
  repo.run('reset', '-q', '--hard', one);
  repo.write('two.txt', 'only copy');
  await refuses(branches.resetBranch(repo.git, two, 'hard'), /^This would overwrite 1 file that Git doesn't track\.\n• two\.txt\n\nMove or commit it first/);
  repo.run('reset', '-q', '--hard', two);
  repo.run('rm', '-q', '--cached', 'two.txt');
  repo.write('two.txt', 'only copy');
  await refuses(changes.discardChanges(repo.git), /^This would overwrite 1 file[^]*• two\.txt\n/);
  assert.equal(read(repo, 'two.txt'), 'only copy');
});

test('hard reset and discard never overwrite ignored files, or what is in the way of a file or folder', async () => {
  const repo = new TestRepo();
  const old = repo.commit('settings', 'local.env', 'old\n');
  repo.run('rm', '-q', '--cached', 'local.env');
  repo.commit('ignore it', '.gitignore', 'local.env\n');
  repo.write('local.env', 'mine\n');
  await refuses(branches.resetBranch(repo.git, old, 'hard'), /^This would overwrite 1 file[^]*• local\.env\n/);
  assert.equal(read(repo, 'local.env'), 'mine\n');

  const other = new TestRepo();
  other.commit('one', 'secret.txt', 'old\n');
  other.write('secret.txt', 'mine\n');
  other.write('.gitignore', 'secret.txt\n');
  other.run('rm', '-q', '--cached', '-f', 'secret.txt');
  await refuses(changes.discardChanges(other.git), /secret\.txt/);
  assert.equal(read(other, 'secret.txt'), 'mine\n');

  const shapes = new TestRepo();
  const file = shapes.commit('a file', 'thing', 'x\n');
  shapes.run('rm', '-q', 'thing');
  const folder = shapes.commit('a folder', 'place/x', 'x\n');
  shapes.run('rm', '-q', '-r', 'place');
  shapes.commit('neither', 'last.txt');
  shapes.write('thing/mine', 'mine\n');
  await refuses(branches.resetBranch(shapes.git, file, 'hard'), /thing\/mine/);
  shapes.write('place', 'mine\n');
  await refuses(branches.resetBranch(shapes.git, folder, 'hard'), /place/);
  // A file that appears while the question is on screen is safe too.
  shapes.run('clean', '-fdq');
  const plan = await branches.resetBranch(shapes.git, file, 'hard');
  shapes.write('thing', 'mine\n');
  await refuses(plan.run(), /thing/);
  assert.equal(read(shapes, 'thing'), 'mine\n');
  // A tracked file that becomes a folder is an ordinary change, and is not refused.
  const plain = new TestRepo();
  const first = plain.commit('a folder', 'both/x', 'x\n');
  plain.run('rm', '-q', '-r', 'both');
  plain.commit('a file', 'both', 'x\n');
  await act(branches.resetBranch(plain.git, first, 'hard'));
  assert.equal(read(plain, 'both/x'), 'x\n');
});

test('drop a commit from the middle, the top, and where it cannot be dropped', async () => {
  const { repo, one, two, three, four } = forked();
  repo.run('checkout', '-q', 'side');
  const plan = await branches.dropCommit(repo.git, three);
  assert.match(plan.confirm!.detail, /three[^]*1 commit after it/);
  const done = await plan.run();
  assert.ok(!existsSync(path.join(repo.root, 'three.txt')) && existsSync(path.join(repo.root, 'four.txt')));
  assert.equal(repo.hash('HEAD~1'), one);
  assert.equal(await branch(repo), 'side');
  undo(repo, done);
  await act(branches.dropCommit(repo.git, four));
  assert.equal(repo.hash(), three);
  assert.equal(await branch(repo), 'side');
  await refuses(branches.dropCommit(repo.git, two), /isn't on side/);
  await refuses(branches.dropCommit(repo.git, one), /first commit/);
  repo.run('merge', '-q', '--no-edit', 'main');
  await refuses(branches.dropCommit(repo.git, three), /flattened/);
});

test('discard uncommitted changes, staged and not, and bring them back', async () => {
  const { repo } = forked();
  await refuses(changes.discardChanges(repo.git), /no uncommitted changes/);
  repo.write('file.txt', 'edited');
  repo.write('added.txt', 'staged');
  repo.run('add', 'added.txt');
  const plan = await changes.discardChanges(repo.git);
  assert.match(plan.confirm!.detail, /added\.txt\n• file\.txt/);
  const done = await plan.run();
  assert.equal((await readStatus(repo.git)).files.length, 0);
  undo(repo, done);
  assert.equal(read(repo), 'edited');
  assert.equal(read(repo, 'added.txt'), 'staged');
});

test('clean deletes exactly the files that were listed', async () => {
  const repo = new TestRepo();
  repo.commit('one', '.gitignore', 'ignored.txt\n');
  for (const file of ['a.txt', '*.txt', 'dir/b c.txt', 'keep.txt', 'ignored.txt']) { repo.write(file, 'x'); }
  new TestRepo(path.join(repo.root, 'dir'));
  assert.deepEqual((await changes.untrackedFiles(repo.git)).sort(), ['*.txt', 'a.txt', 'keep.txt']);
  const plan = await changes.clean(repo.git, ['*.txt', '.gitignore', 'ignored.txt', '../x']);
  assert.match(plan.confirm!.question, /1 untracked file /);
  repo.write('late.txt', 'x');
  await plan.run();
  assert.deepEqual((await changes.untrackedFiles(repo.git)).sort(), ['a.txt', 'keep.txt', 'late.txt']);
  assert.ok(existsSync(path.join(repo.root, 'ignored.txt')) && existsSync(path.join(repo.root, 'dir/b c.txt')));
  await refuses(changes.clean(repo.git, []), /no untracked files/);
});

test('stash, apply, pop and drop, by hash even when the numbers move', async () => {
  const { repo } = forked();
  await refuses(changes.stash(repo.git, '', true), /nothing to stash/);
  repo.write('file.txt', 'first');
  repo.write('new.txt', 'new');
  await act(changes.stash(repo.git, '--odd "message"', true));
  assert.ok(!existsSync(path.join(repo.root, 'new.txt')));
  const [{ hash }] = await readStashes(repo.git);
  repo.write('file.txt', 'second');
  await refuses(changes.applyStash(repo.git, hash, false), /uncommitted changes/);
  await act(changes.stash(repo.git, '', false));
  await act(changes.applyStash(repo.git, hash, false));
  assert.equal(read(repo), 'first');
  assert.equal((await readStashes(repo.git)).length, 2);
  repo.run('reset', '-q', '--hard');
  repo.run('clean', '-qfd');
  const plan = await changes.dropStash(repo.git, hash);
  assert.match(plan.confirm!.detail, /--odd "message"/);
  const dropped = await plan.run();
  assert.deepEqual((await readStashes(repo.git)).map(s => s.hash === hash), [false]);
  undo(repo, dropped);
  await act(changes.applyStash(repo.git, hash, true));
  assert.equal(read(repo), 'first');
  assert.equal((await readStashes(repo.git)).length, 1);
  await refuses(changes.dropStash(repo.git, hash), /no longer exists/);
});

test('a stash that conflicts is kept', async () => {
  const { repo } = forked();
  repo.write('file.txt', 'stashed\n');
  await act(changes.stash(repo.git, 'mine', false));
  repo.commit('changed since');
  const [{ hash }] = await readStashes(repo.git);
  const done = await act(changes.applyStash(repo.git, hash, true));
  assert.match(done.message, /conflicts to fix by hand: file\.txt\. The stash was kept/);
  assert.equal((await readStashes(repo.git)).length, 1);
  // An undo that resets would also throw away whatever is uncommitted by the time it is run.
  assert.equal(done.undo, undefined);
});

test('check out a commit, cherry-pick and revert', async () => {
  const { repo, one, two, three } = forked();
  undo(repo, await act(commits.checkoutCommit(repo.git, one)));
  assert.equal(await branch(repo), 'main');
  undo(repo, await act(commits.cherryPick(repo.git, three)));
  assert.equal(repo.hash(), two);
  await act(commits.cherryPick(repo.git, three));
  assert.equal(read(repo, 'three.txt'), 'three\n');
  await refuses(commits.cherryPick(repo.git, one), /already on main/);
  await refuses(commits.revertCommit(repo.git, three), /isn't on main/);
  const empty = await act(commits.cherryPick(repo.git, three));
  assert.equal(empty.stopped, 'cherry-pick');
  assert.match(empty.message, /already present. Skip it/);
  await act(skipCommit(repo.git));
  assert.equal(await readOperation(repo.git), undefined);
  await act(commits.revertCommit(repo.git, two));
  assert.ok(!existsSync(path.join(repo.root, 'two.txt')));
});

test('cherry-pick and revert of a merge need to know which parent', async () => {
  const { repo, one, two } = forked();
  repo.run('merge', '-q', '--no-edit', 'side');
  const merge = repo.hash();
  await refuses(commits.revertCommit(repo.git, merge), /choose which parent/);
  await act(commits.revertCommit(repo.git, merge, 1));
  assert.ok(existsSync(path.join(repo.root, 'two.txt')) && !existsSync(path.join(repo.root, 'three.txt')));
  repo.run('checkout', '-q', '-b', 'elsewhere', one);
  await refuses(commits.cherryPick(repo.git, merge, 3), /choose which parent/);
  await act(commits.cherryPick(repo.git, merge, 2));
  assert.ok(existsSync(path.join(repo.root, 'two.txt')) && !existsSync(path.join(repo.root, 'three.txt')));
  assert.notEqual(repo.hash(), two);
});

test('cherry-pick and revert conflicts can be aborted', async () => {
  const { repo, base, ours, theirs } = conflicting();
  assert.equal((await act(commits.cherryPick(repo.git, theirs))).stopped, 'cherry-pick');
  await act(abortOperation(repo.git));
  assert.equal(repo.hash(), ours);
  const last = repo.commit('last');
  assert.equal((await act(commits.revertCommit(repo.git, ours))).stopped, 'revert');
  await act(abortOperation(repo.git));
  assert.equal(repo.hash(), last);
  assert.ok(base);
});

test('tags: add both kinds, delete, undo, and push', async () => {
  const { repo, one } = forked();
  repo.addRemote();
  repo.run('config', 'tag.gpgSign', 'true');
  await act(commits.addTag(repo.git, 'light', one, ''));
  repo.run('config', 'tag.gpgSign', 'false');
  await act(commits.addTag(repo.git, 'noted', one, '-m tricky'));
  assert.equal(repo.run('cat-file', '-t', 'light'), 'commit');
  assert.equal(repo.run('cat-file', '-t', 'noted'), 'tag');
  await refuses(commits.addTag(repo.git, 'light', one, ''), /already a tag/);
  await refuses(commits.addTag(repo.git, 'a b', one, ''), /spaces/);
  const object = repo.hash('noted');
  undo(repo, await act(commits.deleteTag(repo.git, 'noted')));
  assert.equal(repo.hash('noted'), object);
  await act(remotes.pushTag(repo.git, 'noted', 'origin'));
  assert.match(repo.run('ls-remote', '--tags', 'origin'), /noted/);
  repo.run('tag', '-f', 'noted', 'main');
  await refuses(act(remotes.pushTag(repo.git, 'noted', 'origin')), /different tag/);
  await refuses(commits.deleteTag(repo.git, 'gone'), /no tag called gone/);
  await refuses(remotes.pushTag(repo.git, 'gone', 'origin'), /no tag called gone/);
});

test('push: first time, again, refused when behind, and with no remote', async () => {
  const { repo, four } = forked();
  await refuses(remotes.push(repo.git, 'main'), /no remotes/);
  await refuses(remotes.fetchAll(repo.git, false), /no remotes/);
  const bare = repo.addRemote();
  await act(remotes.push(repo.git, 'side', 'origin'));
  assert.equal(repo.hash('origin/side'), four);
  assert.deepEqual(await remotes.upstreamOf(repo.git, 'side'), { remote: 'origin', branch: 'side', name: 'origin/side' });
  const other = TestRepo.clone(bare);
  other.commit('from someone else', 'other.txt');
  other.run('push', '-q');
  repo.commit('mine', 'mine.txt');
  await refuses(act(remotes.push(repo.git, 'main')), /commits on main that you don't have[^]*Pull first/);
  repo.run('tag', 'side', 'main');
  repo.run('checkout', '-q', 'side');
  repo.commit('more', 'more.txt');
  await act(remotes.push(repo.git, 'side'));
  assert.equal(repo.run('ls-remote', 'origin', 'refs/heads/side').split('\t')[0], repo.hash('refs/heads/side'));
});

test('push asks before a branch goes to a remote branch of another name', async () => {
  const { repo, two } = forked();
  repo.addRemote();
  repo.run('checkout', '-q', '-b', 'feature', 'origin/main'); // Git makes origin/main its upstream.
  const mine = repo.commit('mine', 'mine.txt');
  const plan = await remotes.push(repo.git, 'feature');
  assert.match(plan.confirm!.question, /^Push feature to main on origin\?$/);
  assert.match(plan.confirm!.detail, /1 commit will be added to main:\n• \w{8} mine[^]*git push -u origin feature/);
  assert.equal(repo.run('ls-remote', 'origin', 'refs/heads/main').split('\t')[0], two);
  await plan.run();
  assert.equal(repo.run('ls-remote', 'origin', 'refs/heads/main').split('\t')[0], mine);
  assert.equal((await remotes.push(repo.git, 'main')).confirm, undefined);
  repo.run('update-ref', '-d', 'refs/remotes/origin/main'); // As after a fetch that prunes a deleted branch.
  assert.match((await remotes.push(repo.git, 'feature')).confirm!.detail, /main isn't known here, so it may be created/);
});

test('pull: up to date, forward, and both sides changed', async () => {
  const repo = new TestRepo();
  repo.commit('one');
  await refuses(remotes.pull(repo.git), /doesn't follow a remote branch/);
  const other = TestRepo.clone(repo.addRemote());
  assert.match((await act(remotes.pull(repo.git))).message, /already has everything/);
  const theirs = other.commit('theirs', 'theirs.txt');
  other.run('push', '-q');
  assert.match((await act(remotes.pull(repo.git))).message, /Pulled 1 commit/);
  assert.equal(repo.hash(), theirs);
  other.commit('more', 'theirs.txt');
  other.run('push', '-q');
  const mine = repo.commit('mine', 'mine.txt');
  const { diverged } = await (await remotes.pull(repo.git)).run();
  assert.deepEqual(diverged, { ahead: 1, behind: 1, upstream: 'origin/main' });
  assert.equal(repo.hash(), mine);
  await act(remotes.pullMerge(repo.git, 'origin/main'));
  assert.ok(existsSync(path.join(repo.root, 'mine.txt')) && read(repo, 'theirs.txt') === 'more\n');
});

test('force push: only with a lease, never to the default branch, never over unseen work', async () => {
  const { repo, three, four } = forked();
  const bare = repo.addRemote();
  repo.run('push', '-q', '-u', 'origin', 'side');
  await refuses(remotes.forcePush(repo.git, 'main'), /default branch/);
  await refuses(remotes.forcePush(repo.git, 'side'), /ordinary push is enough/);
  repo.run('branch', '-f', 'side', three);
  const plan = await remotes.forcePush(repo.git, 'side');
  assert.match(plan.confirm!.detail, /1 commit will be removed from origin\/side:\n• \w{8} four/);
  const done = await plan.run();
  const remote = (): string => repo.run('ls-remote', 'origin', 'refs/heads/side').split('\t')[0];
  assert.equal(remote(), three);
  undo(repo, done);
  assert.equal(remote(), four);
  repo.run('fetch', '-q');

  const other = TestRepo.clone(bare);
  other.run('checkout', '-q', 'side');
  const unseen = other.commit('unseen', 'unseen.txt');
  other.run('push', '-q');
  await refuses(act(remotes.forcePush(repo.git, 'side')), /pushed to origin\/side since/);
  repo.run('fetch', '-q');
  assert.equal(remote(), unseen);
  await refuses(plan.run(), /pushed to origin\/side since/);
  assert.equal(remote(), unseen);

  repo.run('remote', 'set-head', 'origin', '--delete');
  await refuses(remotes.forcePush(repo.git, 'side'), /doesn't record which branch/);
  const refs = await readRefs(repo.git);
  assert.equal(remotes.isDefaultBranch(refs, 'origin', 'master'), true);
  refs.defaults.set('origin', 'develop');
  assert.equal(remotes.isDefaultBranch(refs, 'origin', 'develop'), true);
  assert.equal(remotes.isDefaultBranch(refs, 'origin', 'side'), false);
});

test('delete a remote branch, but not the default one or one that has moved', async () => {
  const { repo, four } = forked();
  const bare = repo.addRemote();
  repo.run('push', '-q', '-u', 'origin', 'side');
  await refuses(remotes.deleteRemoteBranch(repo.git, 'origin/main'), /default branch/);
  repo.run('branch', '-D', 'side');
  const plan = await remotes.deleteRemoteBranch(repo.git, 'origin/side');
  assert.match(plan.confirm!.detail, /2 commits on it are on no other branch/);
  const other = TestRepo.clone(bare);
  other.run('checkout', '-q', 'side');
  other.commit('unseen', 'unseen.txt');
  other.run('push', '-q');
  await refuses(plan.run(), /it was kept/);
  repo.run('fetch', '-q');
  const done = await act(remotes.deleteRemoteBranch(repo.git, 'origin/side'));
  assert.equal(repo.run('ls-remote', 'origin', 'refs/heads/side'), '');
  undo(repo, done);
  assert.notEqual(repo.run('ls-remote', 'origin', 'refs/heads/side'), '');
  assert.ok(four);
});

test('fetch with and without removing branches that are gone', async () => {
  const { repo } = forked();
  const bare = repo.addRemote(), other = TestRepo.clone(bare);
  other.run('push', '-q', 'origin', 'HEAD:refs/heads/extra');
  await act(remotes.fetchAll(repo.git, false));
  assert.ok(repo.hash('origin/extra'));
  other.run('push', '-q', 'origin', ':refs/heads/extra');
  await act(remotes.fetchAll(repo.git, false));
  assert.ok(repo.hash('origin/extra'));
  await act(remotes.fetchAll(repo.git, true));
  assert.throws(() => repo.hash('origin/extra'));
});
