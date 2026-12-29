/** The action wasn't started. The message says why, and what to do about it. With a `detail`, such as a list, it is shown as a dialog. */
export class Refused extends Error {
  constructor(message: string, readonly detail?: string) { super(message); }
}
