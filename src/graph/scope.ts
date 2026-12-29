// Folders inside a repository, written as Git writes paths. The repository's own folder is ''.

import * as path from 'node:path';

/** Where `to` is inside `from`: '' for the folder itself, undefined for anywhere outside it. */
export function within(from: string, to: string): string | undefined {
  const result = path.relative(from, to);
  return result !== '..' && !result.startsWith(`..${path.sep}`) && !path.isAbsolute(result) ? result.split(path.sep).join('/') : undefined;
}

/** The next folder up. '' is the repository's own folder, which has none. */
export const parentFolder = (folder: string): string => folder.slice(0, Math.max(0, folder.lastIndexOf('/')));

/** Whether a path is in a folder or a folder below it. The folder's own path counts, as Git reports a submodule that way. */
export const inFolder = (folder: string, file: string): boolean => file === folder || file.startsWith(`${folder}/`);
