// How one file, as it is now, differs from the last commit.

import { Git } from './run';

/** `new` and `deleted` are compared with the last commit. `unsaved` means the difference is in the editor. */
export type Now = 'new' | 'deleted' | 'unsaved' | 'changed';

/** `unsaved` is the text in the editor, if it has edits that aren't saved. Gives undefined when nothing really differs. */
export async function readNow(git: Git, path: string, file: { onDisk: boolean; unsaved?: string }, signal?: AbortSignal): Promise<Now | undefined> {
  const head = (await git.read(['rev-parse', '--verify', '--quiet', 'HEAD'], { signal, allow: [1] })).trim();
  const committed = head ? /^\d+ blob ([0-9a-f]+)\t/.exec(await git.read(['ls-tree', '-z', '--full-tree', head, '--', path], { signal }))?.[1] : undefined;
  if (!file.onDisk && file.unsaved === undefined) { return committed ? 'deleted' : undefined; }
  if (!committed) { return 'new'; }
  // Git's own filters are applied, so line endings that it would convert don't count.
  if (file.unsaved !== undefined) {
    return (await git.read(['hash-object', '--stdin', '--path', path], { signal, input: file.unsaved })).trim() === committed ? undefined : 'unsaved';
  }
  if (!await git.read(['diff', '--name-only', '-z', '--no-ext-diff', '--no-textconv', head, '--', path], { signal })) { return undefined; }
  // That also reports a file whose permissions changed, or that was only removed from the index.
  return (await git.read(['hash-object', '--', path], { signal })).trim() === committed ? undefined : 'changed';
}
