# Changelog

## 0.1.0 - 2026-12-26

First release.

- A note on the current line saying who changed it and when, with the pull request number, and a hover with links to the commit and its change.
- A graph of branches, merges, tags, stashes and uncommitted changes, with search and comparison of any two commits. A button in the status bar opens it.
- Filters for the graph: branches, tags, users, dates, files or folders, and pull request numbers.
- A graph of one file, from a line's hover or **Show G Graph** in the file's menu, and of one folder, from **Show G Graph** in the folder's menu. Each goes up a folder at a time, and has filters of its own.
- Command Palette entries for the graph of the repository, the folder, the parent folder and the file.
- The details and changed files of any commit.
- File graph compare: one file's versions through renames, with two to four side by side, from **Show G Graph Compare** in the file's menu. A version keeps its letter until it is removed, and the comparison comes back after the window is reloaded. Differences from the base are marked in the other versions, never in the base, with a map of them all, and selecting stays in one version.
- Actions for branches, tags, commits, stashes and uncommitted changes. Any that can lose work ask first.
- An optional lookup on GitHub of pull requests and their labels, off by default. With it, pull requests are listed as open, draft, merged and closed.
- One ticked pull request is shown with the main branch, and the branch it was aimed at if that is another, with its own commits marked.
- Actions refuse to overwrite files that Git doesn't track, including names that differ only in letter case and files in a repository inside this one, and leave work in submodules alone.
- Nothing is done if what a question described has changed by the time it is answered.
- Names, messages and Git's output are always shown as plain text.
- File graph compare says when only the encoding differs.
