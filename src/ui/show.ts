// The only way to notifications, dialogs, progress, lists and input boxes. Names, paths, messages and Git's output come
// from repositories and remotes, and VS Code turns [text](command:...) in them into a link that runs that command.
// Everything goes through here and comes out as plain text. A test refuses calls made anywhere else.

import * as vscode from 'vscode';
import { plain } from '../text';

/** Buttons are shown as plain text, and the answer is given back as it was passed in. */
async function answered(show: (shown: string[]) => Thenable<string | undefined>, buttons: string[]): Promise<string | undefined> {
  const shown = buttons.map(plain), chosen = await show(shown);
  return chosen === undefined ? undefined : buttons[shown.indexOf(chosen)];
}

export const info = (message: string, ...buttons: string[]): Promise<string | undefined> =>
  answered(shown => vscode.window.showInformationMessage(plain(message), ...shown), buttons);

export const warn = (message: string, ...buttons: string[]): Promise<string | undefined> =>
  answered(shown => vscode.window.showWarningMessage(plain(message), ...shown), buttons);

export const error = (message: string): void => { void vscode.window.showErrorMessage(plain(message)); };

/** Says that something failed, with what Git or VS Code said about it. */
export const failed = (problem: unknown): void => error(`Git couldn't do that: ${problem instanceof Error ? problem.message : String(problem)}`);

/** A warning that waits for an answer. */
export const dialog = (message: string, detail: string | undefined, ...buttons: string[]): Promise<string | undefined> =>
  answered(shown => vscode.window.showWarningMessage(plain(message), { modal: true, detail: detail === undefined ? undefined : plain(detail) }, ...shown), buttons);

export const progress = <T>(options: vscode.ProgressOptions, task: (progress: unknown, token: vscode.CancellationToken) => Thenable<T>): Thenable<T> =>
  vscode.window.withProgress({ ...options, title: options.title === undefined ? undefined : plain(options.title) }, task);

export const status = (message: string, ms: number): void => { vscode.window.setStatusBarMessage(plain(message), ms); };

const text = (value: string | undefined): string | undefined => (value === undefined ? undefined : plain(value));

/** Each item is shown as plain text, and what comes back is the item that was passed in. */
async function choose<T extends vscode.QuickPickItem>(items: T[], options: vscode.QuickPickOptions): Promise<T | T[] | undefined> {
  const shown = items.map(item => ({ ...item, label: plain(item.label), description: text(item.description), detail: text(item.detail), from: item }));
  const chosen: unknown = await vscode.window.showQuickPick(shown, { ...options, title: text(options.title), placeHolder: text(options.placeHolder) });
  type Shown = typeof shown[number];
  return chosen === undefined ? undefined : Array.isArray(chosen) ? (chosen as Shown[]).map(item => item.from) : (chosen as Shown).from;
}

export const pick = <T extends vscode.QuickPickItem>(items: T[], options: vscode.QuickPickOptions): Promise<T | undefined> =>
  choose(items, options) as Promise<T | undefined>;

export const pickMany = <T extends vscode.QuickPickItem>(items: T[], options: vscode.QuickPickOptions): Promise<T[] | undefined> =>
  choose(items, { ...options, canPickMany: true }) as Promise<T[] | undefined>;

export const input = (options: vscode.InputBoxOptions): Thenable<string | undefined> => {
  const { validateInput } = options;
  return vscode.window.showInputBox({
    ...options, title: text(options.title), prompt: text(options.prompt),
    ...(validateInput && { validateInput: async (value: string) => { const problem = await validateInput(value); return typeof problem === 'string' ? plain(problem) : problem; } }),
  });
};
