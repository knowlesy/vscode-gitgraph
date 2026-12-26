# Simple Git Graph

See who changed a line and why, browse the repository as a graph, and compare versions of a file side by side.

![The graph of a repository, with coloured branches and one commit's details open](images/screenshots/graph.png)

- **Blame:** a quiet note on the current line says who changed it, when and why. Point at the line for the commit and pull request.
- **Graph:** branches, merges, tags, stashes and uncommitted changes. Search it, filter it, and compare any two commits.
- **File history:** one file's versions, through renames, with two to four of them lined up side by side.
- **Actions:** everyday work on branches, tags, commits and stashes. Anything that can lose work asks first and says exactly what will happen.

## Use it

1. Open a folder that is in a Git repository. The note appears on the line you are on.
2. Point at the line, and choose **Details**, **Change** or **Graph**.
3. For the whole repository, run **Simple Git Graph: Show Graph** from the Command Palette, or click the graph icon at the top of Source Control.
4. For one file, right-click it and choose **Show File History**.

![Pointing at a line shows its author, commit and pull request, with links](images/screenshots/blame.png)

### Graph

| To | Do this |
| --- | --- |
| See a commit and its files | Click it. Click a file to see its change in VS Code's diff editor. |
| Compare two commits | Click one, then Ctrl+click (Cmd+click on a Mac) the other. This works with uncommitted changes too. |
| Do something with a commit, branch, tag or stash | Right-click it |
| Show only some branches | **All branches**, at the top left |
| Search messages, authors and hashes | Press **/**, then **Enter** for the next match |

Keys: arrows move, **Enter** shows details, **Space** marks a commit to compare with the next one you select, **P** goes to the parent, **M** opens the menu, **Escape** closes.

A ring is a merge, a diamond is a stash, and the ring with a dot is where you are.

### File history

![Three versions of one file side by side, with the lines that differ from the base marked](images/screenshots/file-history.png)

Click a version to see what it changed. Add up to four with **+** or **Space**, and press **B** to make one the base that the others are compared with. **Left** and **Right** move all of them to the older or newer version, and **N** and **P** step through the changes. Unsaved edits are the newest version.

| You see | It means |
| --- | --- |
| **~** and marked words | Differs from the base |
| **+** and a tinted line | Not in the base |
| **−** and hatching | In the base, but not here |

### Actions

Right-click something in the graph, or type **Simple Git Graph** in the Command Palette.

| On | You can |
| --- | --- |
| Branches | Create, check out, rename, delete, merge, rebase, reset, fetch, pull, push, force push with lease |
| Tags | Add, delete, push |
| Commits | Check out, cherry-pick, revert, drop, merge |
| Uncommitted changes | Stash, apply, pop, drop, discard, delete untracked files |

- Deleting, discarding, dropping, rebasing and force pushing ask first. The safe choice is always the default.
- Afterwards, **Copy Undo Command** gives you a command that puts things back, where that is possible. Deleting untracked files can't be undone.
- If a merge, rebase, cherry-pick or revert stops on a conflict, you can continue, skip or abort it from the message or the graph.
- Push goes to the branch that yours follows, and asks first if that has another name. It doesn't use Git's `remote.pushDefault` or `pushRemote` settings.
- Force push is refused for the default branch, and if someone has pushed since you last fetched.

## Settings

| Setting | Default | What it does |
| --- | --- | --- |
| `simpleGitGraph.blame.lineNote` | `true` | Shows the note on the current line. |
| `simpleGitGraph.blame.lineNoteShows` | author, date, message | What the note shows. Can add the pull request number. |
| `simpleGitGraph.blame.hover` | `anywhere` | Where to point for the hover: `anywhere` on a line, only at the `note`, or `off`. |
| `simpleGitGraph.blame.hoverShows` | everything | What the hover shows. |
| `simpleGitGraph.dateFormat` | `relative` | `relative` for "3 months ago", `absolute` for "2026-01-31 14:05". |
| `simpleGitGraph.graph.order` | `date` | `date` for newest first, `topology` to keep each branch's commits together. |
| `simpleGitGraph.graph.shows` | everything | Remote branches, tags, stashes and uncommitted changes. |
| `simpleGitGraph.fetch.prune` | `false` | Fetch also removes remote branches that no longer exist on the remote. |
| `simpleGitGraph.github.lookup` | `false` | Looks up pull requests on GitHub. See below. |

## Pull requests and privacy

Pull request numbers come from commit messages such as `Add search (#12)`, with no network use. Links to them appear for remotes on `github.com`.

If you turn on `simpleGitGraph.github.lookup`, a commit's details also show the pull request's title, state, author, description and files. It uses VS Code's own GitHub sign-in and asks before signing in. It sends only the repository's name and the commit or pull request number, and only to `api.github.com`. GitHub's permission for private repositories, `repo`, also allows writing, because GitHub offers no read-only one here. This extension only reads.

Nothing else uses the network, apart from fetch, pull and push when you run them. There is no telemetry.

## Good to know

- It uses the Git that VS Code uses, and VS Code's own Git support must be on.
- It doesn't run in Restricted Mode, because a repository's settings can name programs for Git to run.
- Git can't ask for a password from here. Set up a credential helper or an SSH agent for remotes that need one.
- The graph shows the newest 100,000 commits, and draws up to 15 branches side by side. Any more share the last column.
- File history shows the newest 1,000 versions. Versions over 20,000 lines or 5 MB, and files that aren't text, can't be shown side by side.
- If an unrelated file once had the same name as this one and was merged in, it can appear in the history.
- There is no blame for files over 100,000 lines. Unsaved edits to a file that isn't UTF-8 can show as not committed.
- Checking out, merging and rebasing overwrite ignored files that are in the way, as Git does by default. Reset and discard refuse instead.
- Rebase and drop refuse to run if they would flatten a merge.

## Develop

```bash
npm install
npm test
```

`npm run example` makes a small repository to try things on, in `examples/demo`. Then press **F5**. `npm run package` builds the `.vsix`. [How it works](docs/architecture.md) explains the code.

## Licence

[MIT](LICENSE)
