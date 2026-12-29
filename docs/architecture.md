# Architecture

Simple Git Graph runs the Git program, turns its output into plain data, and draws that data in the editor or in a webview. It has no runtime dependencies.

```mermaid
flowchart LR
  subgraph vscode [VS Code]
    editor[Editor note and hover]
    palette[Commands and menus]
    pages[Webview pages<br>media/]
  end
  subgraph ui [src/ui: the only code that uses the vscode API]
    blameView
    windows[graph, commit and<br>history windows]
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
| `src/graph` | `history.ts` reads commits as Git finds them. `lanes.ts` gives each one a column and colour as it arrives, so the first rows show before the last ones are known. |
| `src/compare` | Lines up two to four versions against a base, using the matching lines that `git diff` reports. |
| `src/github` | Reads pull request numbers from messages and addresses from remotes. `lookup.ts` is the only code that uses the network. |
| `src/ui` | Connects the rest to VS Code. `messages.ts` checks every message a page sends. |
| `media` | The pages. They hold no logic about Git, and add all content as text. |

## Decisions

- **Git and repositories come from VS Code's own Git extension**, so both use the same program and agree on which repositories are open. A page or link can only name a repository that is open there.
- **That extension only looks for changes while VS Code's window is in front.** `outsideChanges.ts` watches the files and Git's own folder, so the graph also keeps up when you work in a terminal beside it.
- **The page only holds the rows in view.** The full list stays in the extension, which sends 200 rows at a time.
- **A graph is read from fixed commits, not from branch names,** so it can't change halfway through. A later change starts a new graph, and answers for the old one are dropped.
- **Git's `--follow` finds a file's earlier names but loses its merges.** The names are collected first, and a second read with all of them gives a connected history.
- **Actions on one repository run one at a time,** and check again after a question that nothing moved while it was on screen.
- **Not available in Restricted Mode.** A repository's settings can name programs for Git to run.
