# G Graph

See who changed a line and why, browse the repository as a graph, and compare versions of a file side by side.

![The graph of a repository, with coloured branches and one commit's details open](images/screenshots/graph.png)

- **Blame:** a quiet note on the current line says who changed it and when, with the pull request number. Point at the line for links to the commit and its change. The hover can show the commit message too.
- **Graph:** branches, merges, tags, stashes and uncommitted changes, for the whole repository, one folder or one file. Search it, filter it, and compare any two commits.
- **File graph compare:** one file's versions, through renames, with two to four of them lined up side by side.
- **Actions:** everyday work on branches, tags, commits and stashes. Anything that can lose work asks first and says exactly what will happen.

## Use it

1. Open a folder that is in a Git repository. The note appears on the line you are on.
2. Point at the line, and choose **Details**, **Change** or **Graph**.
3. For the whole repository, click **Graph** in the status bar, or run **G Graph: Show Repository Graph** from the Command Palette.
4. For one file, right-click it or its tab, and choose **Show G Graph** or **Show G Graph Compare**.
5. For one folder, right-click it and choose **Show G Graph**.

The Command Palette has four ways into the graph. "In" means the file in the editor that is in front.

| Command | Shows the graph of |
| --- | --- |
| **G Graph: Show Repository Graph** | the whole repository |
| **G Graph: Show Folder Graph** | the folder that the file is in |
| **G Graph: Show Parent Folder Graph** | the next folder up from that one |
| **G Graph: Show File Graph** | the file |

**G Graph: Show File Graph Compare** puts versions of that file side by side. In the right-click menus, the two for a file are called **Show G Graph** and **Show G Graph Compare**.

![Pointing at a line shows its author, date and pull request, with links](images/screenshots/blame.png)

### Graph

| To | Do this |
| --- | --- |
| See a commit and its files | Click it. Click a file to see its change in VS Code's diff editor. |
| Compare two commits | Click one, then Ctrl+click (Cmd+click on a Mac) the other. This works with uncommitted changes too. |
| Do something with a commit, branch, tag or stash | Right-click it |
| Show only some commits | Choose from the filters along the top |
| Search messages, authors and hashes | Press **/**, then **Enter** for the next match |

Keys: arrows move, **Enter** shows details, **Space** marks a commit to compare with the next one you select, **P** goes to the parent, **M** opens the menu, **Escape** closes.

A ring is a merge, a diamond is a stash, and the ring with a dot is where you are.

#### Filters

Filter by branch, tag, user, date, file or folder, and pull request number. Each opens a list to search and tick, or a calendar. Two choices in one filter show the commits that fit either, and two filters show only the commits that fit both. The **×** beside a filter clears it, and **Clear All** clears them all. They are remembered for each repository.

- **Users** and **Dates** go by who wrote the commit and when. Both ends of a range are included.
- **Files** also takes a path that you type, such as a file that has been deleted. It doesn't follow renames. **Show File Graph** does.
- **Pull requests** shows commits that name the number, and what its merge brought in.
- **Labels** appears when the [lookup on GitHub](#pull-requests-and-privacy) is on.
- With that lookup on and signed in, **Pull requests** lists them as open, draft, merged and closed, from the newest 1,000. Ticking one that isn't merged needs its commits to have been fetched.
- **Labels** finds a merged request by its merge, and one that isn't merged by its last commit, which needs to have been fetched.
- One pull request ticked on its own marks its commits, and always shows them with the main branch: the remote's default, or `main` or `master`. If it was aimed at another branch, that one shows as well. Ctrl+click two commits to compare them.
- Commits that are left out are skipped by the lines, so a line can stand for more than one step. Stashes and uncommitted changes are hidden unless you only filter by branch or tag.

#### One file or folder

**Graph** in a line's hover shows the commits that changed that file, with the line's commit selected. **Show File Graph** does the same without choosing a commit. Earlier names of the file are included. The top says which file it is, **Up to** goes to the graph of the next folder up, and **Show Whole Repository** goes back.

**Show Folder Graph** shows the commits that changed anything in a folder or the folders below it, on every branch that the graph shows. The top folder of the repository gives the whole repository. A folder's earlier names are not followed, and stashes are left out. Uncommitted changes in the folder are the top row. A file's own graph follows its earlier names, and only goes back from what is checked out.

The menus on commits and branches are the same as in the whole graph, and they still act on the whole repository. The buttons that stash, discard or delete all your changes are left out of both.

Both have the same filters as the whole graph, except that a file's graph has no **Files** filter. Each list offers only what occurs in the history of that file or folder. These filters start empty and are not remembered, so they never change another graph. In a file's graph, choosing branches or tags shows the file's history on those.

### File graph compare

![Three versions of one file side by side, with the lines that differ from the base marked](images/screenshots/file-history.png)

It opens on the newest version next to the one before it. If the file has changes that aren't committed, saved or not, they are the newest version.

Click a version, or use **+** or **Space**, to add it, up to four. A click never removes one: click its letter for that. To see what one version changed, select it and press **Enter**, which starts again with the one before it as A and it as B. Press **B** to make one the base that the others are compared with. **Left** and **Right** move all of them to the older or newer version, and **N** and **P** step through the changes.

A version keeps its letter, colour and column until you remove it. One that you add takes the first free letter, whether it is older or newer than the rest. The base only changes when you make another version the base or remove it, and then the lowest letter left is the base. All this stays when the file or its commits change, and after the window is reloaded.

| You see | It means |
| --- | --- |
| **~** and a tinted line | Differs from the base. The words that differ are marked more strongly. |
| **+** and a tinted line | Not in the base |
| **−** and hatching | Not in this version |
| Dimmed text | The same as the base |

The base itself has no marks. It only has hatching where another version adds lines, so that the lines stay level.

The strip on the right is a map of all the changes. Click it to go there. Selecting and copying stay in the version you started in, and copy only its text, including any unchanged lines that are folded away in between.

### Actions

Right-click something in the graph, or type **G Graph** in the Command Palette.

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

### General

| Setting | Default | What it does |
| --- | --- | --- |
| `ggraph.dateFormat` | `relative` | `relative` for "3 months ago", `absolute` for "2026-01-31 14:05". |

### Line Blame

| Setting | Default | What it does |
| --- | --- | --- |
| `ggraph.blame.lineNote` | `true` | Shows the note on the current line. |
| `ggraph.blame.lineNoteShows` | author, date, pull request number | What the note shows. Can add the commit message. |
| `ggraph.blame.hover` | `anywhere` | Where to point for the hover: `anywhere` on a line, only at the `note`, or `off`. |
| `ggraph.blame.hoverShows` | author, date, pull request number, links | What the hover shows. Can add the commit's short hash and message. |

### Graph

| Setting | Default | What it does |
| --- | --- | --- |
| `ggraph.graph.order` | `date` | `date` for newest first, `topology` to keep each branch's commits together. |
| `ggraph.graph.shows` | everything | Remote branches, tags, stashes and uncommitted changes. |
| `ggraph.statusBar` | `true` | Shows the **Graph** button in the status bar. |

### Remotes and GitHub

| Setting | Default | What it does |
| --- | --- | --- |
| `ggraph.fetch.prune` | `false` | Fetch also removes remote branches that no longer exist on the remote. |
| `ggraph.github.lookup` | `false` | Looks up pull requests and their labels on GitHub. See below. |

## Pull requests and privacy

Pull request numbers come from commit messages such as `Add search (#12)`, with no network use. Links to them appear for remotes on `github.com`.

If you turn on `ggraph.github.lookup`, a commit's details also show the pull request's title, state, author, description and files. The graph also gets a **Labels** filter, if a remote is on `github.com`. It uses VS Code's own GitHub sign-in and asks before signing in. It sends only the repository's name, and a commit, pull request or page number, and only to `api.github.com`. Labels are matched on your computer. GitHub's permission for private repositories, `repo`, also allows writing, because GitHub offers no read-only one here. This extension only reads.

Labels and the states of pull requests are read when you open either filter, from the newest 1,000 pull requests, in at most ten requests. If GitHub asks for a pause, the filter says when it can be asked again, and nothing is sent until then.

Nothing else uses the network, apart from fetch, pull and push when you run them. There is no telemetry.

## Good to know

- It uses the Git that VS Code uses, and VS Code's own Git support must be on.
- It doesn't run in Restricted Mode, because a repository's settings can name programs for Git to run.
- Git can't ask for a password from here. Set up a credential helper or an SSH agent for remotes that need one.
- The graph shows the newest 100,000 commits, and draws up to 15 branches side by side. Any more share the last column.
- Selecting everything in a version of 20,000 changed lines can take a few seconds.
- File graph compare shows the newest 1,000 versions. Versions over 20,000 lines or 5 MB, and files that aren't text, can't be shown side by side.
- File graph compare reads text that isn't UTF-8 as Western European. When two versions have the same text but different bytes, it says it is an encoding difference.
- If an unrelated file once had the same name as this one and was merged in, it can appear in the file's versions.
- There is no blame for files over 100,000 lines. Unsaved edits to a file that isn't UTF-8 can show as not committed.
- Git overwrites whatever is in the way of the files it writes. So reset, discard, check out, merge, rebase, drop, cherry-pick, revert, pull, abort, skip, continue and bringing back a stash refuse first, and name it: an ignored or untracked file, one whose name differs only in letter case, or one in another repository inside this one. A refusal can be more careful than it needs to be.
- Discard and reset don't reach into submodules, even with `submodule.recurse` on. What is inside stays.
- Files marked `assume-unchanged` or `skip-worktree` that you have edited, and files added with `git add -N`, make these actions refuse and say why.
- If files, the checked-out commit, or the merge or rebase in progress change while a question is on screen, nothing is done.
- Leaving a checked-out commit that has commits on no branch or tag asks first.
- Undo commands bring back staged changes too. Git keeps those copies for a limited time.
- Rebase and drop refuse to run if they would flatten a merge.

## Develop

```bash
npm install
npm test
```

`npm run example` makes a small repository to try things on, in `examples/demo`. Then press **F5**. `npm run package` builds the `.vsix`. [How it works](docs/architecture.md) explains the code.

## Licence

[MIT](LICENSE)
