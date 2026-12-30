// Runs Git with an argument list, never through a shell.

import { spawn } from 'node:child_process';

const READ_LIMIT_MS = 30_000;
const MAX_BYTES = 64 * 1024 * 1024;

export class GitError extends Error {
  constructor(message: string, readonly code: number | null, readonly stderr: string) { super(message); }
}

/** The caller no longer needs the answer. */
export class Cancelled extends Error {}

export interface RunOptions {
  input?: string;
  signal?: AbortSignal;
  /** 0 means no limit. */
  timeoutMs?: number;
  /** Exit codes that aren't errors, besides 0. */
  allow?: number[];
  /** Receives output as it arrives, instead of it being returned. */
  onData?: (chunk: Buffer) => void;
}

// These would make Git act on a different repository from the one asked for.
const REDIRECTS = ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_PREFIX', 'GIT_NAMESPACE', 'GIT_OBJECT_DIRECTORY'];

function environment(extra: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_EDITOR: 'true', GIT_SEQUENCE_EDITOR: 'true', GIT_MERGE_AUTOEDIT: 'no', ...extra };
  for (const name of REDIRECTS) { delete env[name]; }
  return env;
}

// User settings that would change output this extension reads.
const PLAIN = ['-c', 'color.ui=false', '-c', 'core.quotePath=false', '-c', 'log.showSignature=false'];

export class Git {
  private queue: Promise<unknown> = Promise.resolve();

  constructor(readonly program: string, readonly root: string) {}

  /** Runs a command that only reads. Paths are taken literally. */
  async read(args: string[], options: RunOptions = {}): Promise<string> {
    return (await this.bytes(args, options)).toString('utf8');
  }

  bytes(args: string[], options: RunOptions = {}): Promise<Buffer> {
    return this.run([...PLAIN, ...args], { timeoutMs: READ_LIMIT_MS, ...options },
      { GIT_OPTIONAL_LOCKS: '0', GIT_LITERAL_PATHSPECS: '1', LC_ALL: 'C' });
  }

  /** Runs a command that changes something. It has no time limit, because stopping halfway could leave a mess. */
  async change(args: string[], options: RunOptions = {}): Promise<string> {
    // English messages, so that errors can be recognised. Hooks keep the user's own locale otherwise.
    return (await this.run(args, options, { LANGUAGE: 'en' })).toString('utf8');
  }

  /** Runs whole actions one after another, in the order they were asked for. */
  inOrder<T>(action: () => Promise<T>): Promise<T> {
    const result = this.queue.then(action);
    this.queue = result.catch(() => undefined);
    return result;
  }

  private run(args: string[], options: RunOptions, env: NodeJS.ProcessEnv): Promise<Buffer> {
    const { input, signal, timeoutMs = 0, allow = [], onData } = options;
    return new Promise((resolve, reject) => {
      if (signal?.aborted) { reject(new Cancelled()); return; }
      const ownGroup = process.platform !== 'win32';
      const child = spawn(this.program, args, {
        cwd: this.root, env: environment(env), windowsHide: true, shell: false,
        // Its own group: it can't prompt on a terminal, and stopping it also stops what it started.
        detached: ownGroup, stdio: ['pipe', 'pipe', 'pipe'],
      });
      const out: Buffer[] = [], err: Buffer[] = [];
      let size = 0, failure: Error | undefined;
      const stop = (reason: Error): void => {
        failure ??= reason;
        try { if (ownGroup && child.pid) { process.kill(-child.pid, 'SIGTERM'); } else { child.kill(); } } catch { /* already gone */ }
      };
      const cancel = (): void => stop(new Cancelled());
      signal?.addEventListener('abort', cancel, { once: true });
      const timer = timeoutMs ? setTimeout(() => stop(new GitError(`Git took longer than ${timeoutMs / 1000} seconds and was stopped.`, null, '')), timeoutMs) : undefined;
      const settle = (): void => { clearTimeout(timer); signal?.removeEventListener('abort', cancel); };

      child.stdout.on('data', (chunk: Buffer) => {
        if (failure) { return; }
        if (onData) { onData(chunk); return; }
        size += chunk.length;
        if (size > MAX_BYTES) { stop(new GitError(`Git returned more than ${MAX_BYTES / 1024 / 1024} MB, which is too much to show.`, null, '')); } else { out.push(chunk); }
      });
      child.stderr.on('data', (chunk: Buffer) => { if (err.length < 1000) { err.push(chunk); } });
      child.stdin.on('error', () => undefined); // Git may exit before reading all of it.
      child.stdin.end(input);
      child.on('error', error => { settle(); reject(new GitError(`Git couldn't be started: ${error.message}`, null, '')); });
      child.on('close', code => {
        settle();
        const stderr = Buffer.concat(err).toString('utf8');
        if (failure) { reject(failure); }
        else if (code === 0 || (code !== null && allow.includes(code))) { resolve(Buffer.concat(out)); }
        else { reject(new GitError(explain(stderr, Buffer.concat(out).toString('utf8')), code, stderr)); }
      });
    });
  }
}

/** The part of Git's output worth showing, without hints, progress or its own prefixes. */
export function explain(stderr: string, stdout = ''): string {
  const lines = (text: string): string[] => text.split(/[\r\n]+/)
    .filter(line => line.trim() && !/^(hint:|remote: *$|From |To |Auto-merging |Updating |Rebasing )/.test(line))
    .map(line => withoutLogin(line.replace(/^(fatal|error|warning): /, '')));
  const useful = lines(stderr).length ? lines(stderr) : lines(stdout);
  return useful.slice(0, 12).join('\n').slice(0, 1500) || 'Git stopped without saying why.';
}

/** Remote addresses can hold a user name and token. */
const withoutLogin = (text: string): string => text.replace(/([a-z][a-z0-9+.-]{0,20}:\/\/)[^\s/@]*@/gi, '$1');
