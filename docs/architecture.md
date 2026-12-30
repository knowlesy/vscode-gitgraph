# Architecture

G Graph runs the Git program, turns its output into plain data, and draws that data in the editor or in a webview. It has no runtime dependencies.

```mermaid
flowchart LR
  subgraph vscode [VS Code]
    editor[Editor note and hover]
    palette[Commands and menus]
    pages[Webview pages<br>media/]
  end
  subgraph ui [src/ui: the only code that uses the vscode API]
    blameView
    windows[graph, commit and<br>compare windows]
    commands[actionCommands, perform]
  end
  subgraph logic [Plain TypeScript, tested without VS Code]
    actions[src/actions<br>check, plan, run]
    graph[src/graph<br>rows and lanes]
    compare[src/compare<br>line up versions]
    git[src/git<br>run Git, parse output]
    github[src/github<br>addresses and lookup]
  end
  editor --> blameView --> git
  pages <-->|checked messages| windows
  palette --> commands --> actions --> git
  windows --> graph --> git
  windows --> compare
  windows --> github
  git --> program[(Git)]
  github -.->|only if switched on| api[(api.github.com)]
```

## The parts

| Folder | What it does |
| --- | --- |
| `src/git` | `run.ts` is the only place that starts Git. It passes arguments as a list, never through a shell, and puts a time and size limit on reads. The other files each ask one kind of question and parse the answer. |
| `src/actions` | Every action returns a plan. Making the plan checks everything and changes nothing. A plan that can lose work carries the question to ask first, and running it reports how to undo it. |
| `src/graph` | `history.ts` reads commits as Git finds them. `lanes.ts` gives each one a column and colour as it arrives, so the first rows show before the last ones are known. `filters.ts` checks filters and works out which commits they keep. |
| `src/compare` | Lines up two to four versions against a base, using the matching lines that `git diff` reports. |
| `src/github` | Reads pull request numbers from messages and addresses from remotes. `lookup.ts` is the only code that uses the network. |
| `src/ui` | Connects the rest to VS Code. `messages.ts` checks every message a page sends. |
| `media` | The pages. They hold no logic about Git, and add all content as text. `picks.js` decides which version has which letter, and the tests load it too. |

## Decisions

- **Git and repositories come from VS Code's own Git extension**, so both use the same program and agree on which repositories are open. A page or link can only name a repository that is open there.
- **That extension only looks for changes while VS Code's window is in front.** `outsideChanges.ts` watches the files and Git's own folder, so the graph also keeps up when you work in a terminal beside it.
- **The page only holds the rows in view.** The full list stays in the extension, which sends 200 rows at a time.
- **A graph is read from fixed commits, not from branch names,** so it can't change halfway through. A later change starts a new graph, and answers for the old one are dropped.
- **Git's `--follow` finds a file's earlier names but loses its merges.** The names are collected first, and a second read with all of them gives a connected history.
- **Filters on people, dates and pull requests work on the list of commits, not through Git's options.** Git reads `--author` as a pattern and `--since` as the date of committing, and the graph shows neither. A file or folder does go to Git, after a check, as a path that is taken literally.
- **A graph with commits left out has to be read to the end before it is drawn,** because the nearest kept ancestor of a commit can be anywhere below it. The list of commits is kept, so the next filter doesn't read it again.
- **The page numbers its changes to the filters,** and every one is answered with what is now in use, so the buttons can't show a filter that isn't on.
- **A folder's graph is the whole graph narrowed to the commits that changed the folder,** and a filtered file's graph is narrowed to the file's history. So it covers every branch, unlike a file's graph, which follows the file's earlier names back from what is checked out.
- **A version keeps its letter until it is removed.** The letter is its place among four, so the columns are in letter order, not in age order. After a reload the page hands back the file's address and its choices, and the file must be in an open repository.
- **A right-click menu shows its command's title,** so the menus have commands of their own, which the Command Palette leaves out.
- **The page can't name a folder.** It only asks to go up, and the extension works out where that is.
- **Selecting side by side is done by the page.** The browser would select across versions, and folded lines aren't in the page. So only one version can be selected at a time, and the text to copy comes from the comparison itself.
- **Actions on one repository run one at a time.** A question is asked from a snapshot: the checked-out commit, the merge or rebase in progress, and each changed file's contents. All of it must still match when it is answered.
- **Nothing the user could lose goes without being named** (`actions/safety.ts`). Before Git writes files, the disk itself is asked about each path, so letter case and repositories inside this one are caught. Git's own list of untracked files misses both.
- **Only `ui/show.ts` opens notifications, dialogs, progress, lists and input boxes,** because VS Code turns some text in them into links that run commands. A test fails if anything else does.
- **Not available in Restricted Mode.** A repository's settings can name programs for Git to run.
