// Runs an action: asks first if it can lose work, then reports what happened and how to undo it.

import * as vscode from 'vscode';
import { Done, Plan, Refused } from '../actions/plan';
import { Cancelled, Git } from '../git/run';
import * as show from './show';

const COPY_UNDO = 'Copy Undo Command';

async function agreed({ confirm }: Plan): Promise<boolean> {
  if (!confirm) { return true; }
  // The first button is the one Enter presses, so it is always the safe one. Marking it with `isCloseAffordance`
  // would drop the extra Cancel button, but VS Code would then make the other one the first.
  return await show.dialog(confirm.question, confirm.detail, confirm.keep, confirm.go) === confirm.go;
}

/** `remote` is what to call the wait for a remote. It can be cancelled. */
export async function perform<D extends Done>(git: Git, prepare: (signal: AbortSignal) => Promise<Plan<D>>, remote?: string): Promise<D | undefined> {
  const stop = new AbortController();
  try {
    const done = await git.inOrder(async () => {
      const plan = await prepare(stop.signal);
      if (!await agreed(plan)) { return undefined; }
      const location = remote ? vscode.ProgressLocation.Notification : vscode.ProgressLocation.Window;
      return show.progress({ location, title: remote ?? 'Running Git', cancellable: Boolean(remote) }, (_, token) => {
        token.onCancellationRequested(() => stop.abort());
        return plan.run();
      });
    });
    if (done) { void report(done); }
    return done;
  } catch (error) {
    if (error instanceof Cancelled) { void show.info('Stopped. Fetch to see what the remote has now.'); }
    else if (error instanceof Refused) { void (error.detail ? show.dialog(error.message, error.detail) : show.warn(error.message)); }
    else { show.failed(error); }
    return undefined;
  }
}

async function report({ message, undo, stopped }: Done): Promise<void> {
  if (stopped) {
    const choices = ['Continue', ...(stopped === 'merge' ? [] : ['Skip']), 'Abort'];
    const answer = await show.warn(message, ...choices);
    const command = { Continue: 'continueOperation', Skip: 'skipCommit', Abort: 'abortOperation' }[answer ?? ''];
    if (command) { await vscode.commands.executeCommand(`ggraph.${command}`); }
    return;
  }
  const answer = await show.info(message, ...(undo ? [COPY_UNDO] : []));
  if (answer === COPY_UNDO && undo) { await vscode.env.clipboard.writeText(undo); }
}
