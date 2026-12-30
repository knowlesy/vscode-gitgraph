// Throwaway repositories for tests. They can only reach other folders, never the network.

import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { Git } from '../git/run';

const made: string[] = [];
process.on('exit', () => made.forEach(folder => rmSync(folder, { recursive: true, force: true })));

Object.assign(process.env, {
  GIT_CONFIG_GLOBAL: path.join(tmpdir(), 'no-such-config'), GIT_CONFIG_NOSYSTEM: '1', GIT_ALLOW_PROTOCOL: 'file',
  GIT_AUTHOR_NAME: 'Ada Marsh', GIT_AUTHOR_EMAIL: 'ada@example.com', GIT_COMMITTER_NAME: 'Ada Marsh', GIT_COMMITTER_EMAIL: 'ada@example.com',
});

export class TestRepo {
  readonly git: Git;
  private clock = 1_700_000_000;

  constructor(readonly root = folder()) {
    this.git = new Git('git', root);
    this.run('init', '-q', '-b', 'main');
  }

  run(...args: string[]): string {
    return execFileSync('git', args, { cwd: this.root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: this.env() }).trim();
  }

  write(file: string, text: string | Buffer): void {
    const full = path.join(this.root, file);
    mkdirSync(path.dirname(full), { recursive: true });
    writeFileSync(full, text);
  }

  /** Writes a file and commits it. Returns the hash. Each commit is a minute after the last. */
  commit(message: string, file = 'file.txt', text = `${message}\n`): string {
    this.clock += 60;
    this.write(file, text);
    this.run('add', '-A');
    this.run('commit', '-q', '-m', message);
    return this.hash();
  }

  hash(name = 'HEAD'): string { return this.run('rev-parse', name); }

  /** Adds a bare repository next to this one as `origin`, and pushes the current branch to it. */
  addRemote(): string {
    const bare = folder();
    execFileSync('git', ['init', '-q', '--bare', '-b', 'main', bare]);
    this.run('remote', 'add', 'origin', bare);
    this.run('push', '-q', '-u', 'origin', 'HEAD');
    this.run('remote', 'set-head', 'origin', '-a');
    return bare;
  }

  /** A second clone of the same remote, to act as another person. */
  static clone(bare: string): TestRepo {
    const root = folder();
    execFileSync('git', ['clone', '-q', bare, root], { stdio: 'ignore' });
    return new TestRepo(root);
  }

  private env(): NodeJS.ProcessEnv {
    const date = `${this.clock} +0000`;
    return { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date };
  }
}

export function folder(): string {
  const created = realpathSync(mkdtempSync(path.join(tmpdir(), 'sgg-test-')));
  made.push(created);
  return created;
}
