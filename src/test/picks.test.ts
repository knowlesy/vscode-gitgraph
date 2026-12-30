import { strict as assert } from 'node:assert';
import * as path from 'node:path';
import { test } from 'node:test';

interface State { slots: (string | null)[]; base: string | null }
interface Version { hash: string; parents: string[] }
interface Picks {
  start(hashes: string[]): State;
  add(state: State, hash: string): State | null;
  remove(state: State, hash: string): State;
  step(state: State, versions: Version[], by: number): State | null;
  refresh(state: State, versions: Version[], opening: boolean): State & { fresh: boolean };
}
// The page's own file, which is not compiled.
const picks = require(path.join(__dirname, '..', '..', 'media', 'picks.js')) as Picks;

/** Newest first, each the child of the next. */
const list = (...hashes: string[]): Version[] => hashes.map((hash, i) => ({ hash, parents: hashes.slice(i + 1, i + 2) }));
/** One character for each letter, with `-` where the letter is free. */
const at = (slots: string, base: string): State => ({ slots: [0, 1, 2, 3].map(i => (slots[i] && slots[i] !== '-' ? slots[i] : null)), base });
const add = (state: State, hash: string): State => picks.add(state, hash)!;

test('an added version takes the first free letter, older, newer or between, whichever is the base', () => {
  // v is the oldest and z the newest. A is w and B is y.
  for (const base of ['w', 'y']) {
    for (const third of ['v', 'x', 'z']) {
      assert.deepEqual(add(at('wy', base), third), { slots: ['w', 'y', third, null], base }, `${third} with base ${base}`);
    }
    assert.deepEqual(add(add(at('wy', base), 'z'), 'v'), { slots: ['w', 'y', 'z', 'v'], base });
  }
});

test('a version that has a letter keeps it when picked again, and the base stays', () => {
  for (const hash of ['w', 'y']) { assert.deepEqual(picks.add(at('wy', 'y'), hash), at('wy', 'y')); }
  assert.deepEqual(picks.add(at('wyzv', 'y'), 'z'), at('wyzv', 'y'));
});

test('removing leaves the other letters alone, and the next one added takes the free letter', () => {
  const abc = at('wyz', 'w');
  assert.deepEqual(picks.remove(abc, 'y'), at('w-z', 'w'));
  assert.deepEqual(add(picks.remove(abc, 'y'), 'x'), at('wxz', 'w'));
  // Removing the base makes the lowest letter left the base, and adding again does not move it back.
  assert.deepEqual(picks.remove(abc, 'w'), at('-yz', 'y'));
  assert.deepEqual(add(picks.remove(abc, 'w'), 'v'), at('vyz', 'y'));
  // The same with B as the base: remove B, then A.
  assert.deepEqual(picks.remove(at('wyz', 'y'), 'y'), at('w-z', 'w'));
  assert.deepEqual(add(picks.remove(at('wyz', 'y'), 'y'), 'x'), at('wxz', 'w'));
  assert.deepEqual(picks.remove(at('wyz', 'y'), 'w'), at('-yz', 'y'));
  assert.deepEqual(add(picks.remove(at('wyz', 'y'), 'w'), 'x'), at('xyz', 'y'));
});

test('a fifth version is refused and nothing moves', () => {
  const full = at('wyzv', 'y');
  assert.equal(picks.add(full, 'x'), null);
  assert.deepEqual(full, at('wyzv', 'y'));
});

test('older and newer move every version and keep its letter', () => {
  const versions = list('z', 'y', 'x', 'w', 'v');
  assert.deepEqual(picks.step(at('y-w', 'w'), versions, 1), at('x-v', 'v'));
  assert.deepEqual(picks.step(at('y-w', 'y'), versions, -1), at('z-x', 'z'));
  assert.equal(picks.step(at('y-v', 'y'), versions, 1), null);
  assert.equal(picks.step(at('z-w', 'z'), versions, -1), null);
});

test('a changed list leaves letters and base with their versions', () => {
  const N = 'working-tree';
  const same = (state: State): State & { fresh: boolean } => ({ ...state, fresh: false });
  // A new commit arrives, also while nothing has been chosen yet.
  for (const opening of [true, false]) { assert.deepEqual(picks.refresh(at('wy', 'y'), list('z', 'y', 'x', 'w'), opening), same(at('wy', 'y'))); }
  assert.deepEqual(picks.refresh(at('-y-w', 'w'), list('n', N, 'y', 'w'), false), same(at('-y-w', 'w')));
  // The uncommitted edit is committed: the new commit takes its letter, and stays the base if it was.
  const chosen = { slots: ['y', N, 'w', null], base: N };
  assert.deepEqual(picks.refresh(chosen, list('z', 'y', 'x', 'w'), false), same(at('yzw', 'z')));
  // The edit is undone, so the file is as in y, which has a letter already.
  assert.deepEqual(picks.refresh(chosen, list('y', 'x', 'w'), false), same(at('y-w', 'y')));
  // Only one would be left, so the version before it joins at the free letter.
  assert.deepEqual(picks.refresh({ slots: ['y', N, null, null], base: 'y' }, list('y', 'x', 'w'), true), same(at('yx', 'y')));
  // A commit that was rewritten is gone, and only its letter is freed.
  assert.deepEqual(picks.refresh(at('xyz', 'x'), list('z', 'y', 'w'), false), same(at('-yz', 'y')));
  // Nothing chosen is left, or ever was.
  assert.deepEqual(picks.refresh(at('wy', 'y'), list('b', 'a'), false), { ...at('ab', 'a'), fresh: true });
  assert.deepEqual(picks.refresh(at('', ''), list(N, 'y', 'x'), true), { ...picks.start(['y', N]), fresh: true });
  // A new file with one version gets its second once there is one, but not after the user left just one.
  assert.deepEqual(picks.refresh(at('y', 'y'), list(N, 'y'), true), same({ slots: ['y', N, null, null], base: 'y' }));
  assert.deepEqual(picks.refresh(at('-y', 'y'), list('z', 'y'), false), same(at('-y', 'y')));
});
