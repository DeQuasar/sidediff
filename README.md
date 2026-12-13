# sidediff

A Claude Code plugin that keeps a live diff beside the chat. As Claude edits
files, the pane lists what changed, shows the diff of the file it just touched,
and follows it from one worktree to the next.

![The Changes pane beside a Claude Code session: Claude documents the Gleam port of Laravel's service container, which replaces the deleted Illuminate Container class, and the pane lists the branch's changed files with that file's diff](docs/screenshot.png)

The plugin is named `changes`, so its command is `/changes`.

## Install

At the prompt of a terminal session:

```
/plugin install changes --marketplace DeQuasar/sidediff
```

Answer `y` to add the marketplace, then pick a scope. From a shell (Claude
Code 2.1.292 or later):

```
claude plugin install changes --marketplace DeQuasar/sidediff
```

On older versions, add the marketplace first:

```
/plugin marketplace add DeQuasar/sidediff
/plugin install changes@sidediff
```

In the desktop app, where `/plugin` does not run: click + next to the prompt
box, then Plugins, Add marketplace with `DeQuasar/sidediff`, then Add plugin.

## What it does

- **Follows Claude.** Each edit refreshes the list and shows that file's diff.
- **Follows worktrees.** When Claude or one of its agents edits a file in
  another worktree, the pane switches to it. A dropdown on the branch name
  lists the worktrees this session has edited.
- **Holds several projects.** Edit files in more than one repository and each
  gets a line with its branch and totals. One is open at a time.
- **Searches.** One box filters by file name, searches inside the diffs, and
  finds matches in the rest of the open repository.
- **Works by mouse or keyboard.** Click, scroll, Tab and arrows all do what
  you would expect.
- **Extends.** Other plugins can filter the list, badge files and add buttons
  through a `$.changes` API.

## Using it

The pane opens when a session starts. To open it only when you ask, turn off
`open_at_start` in `/config`. Either way, `/changes` opens it and puts the
keyboard in its search box.

### Mouse

| Action | Result |
| --- | --- |
| Click a file | Shows its diff, pins it, and gives the pane the keyboard |
| Wheel over the file list | Scrolls the list |
| Wheel anywhere else | Scrolls the diff |
| Click the branch name | Opens the worktree list; click it again to close |
| Click a worktree | Switches the pane to it |
| Click a project | Opens it and folds the one that was open |

### Keyboard

Give the pane the keyboard with a click, `/changes` or ctrl+x tab.

| Key | Result |
| --- | --- |
| Tab, Shift+Tab | Move between the branch, the search box, the file list and the code |
| ↑ ↓ in the file list | Move between files, and projects when there are several, wrapping at the ends |
| ↑ ↓ on the code | Scroll the diff |
| ↓ on the branch | Opens the worktree list |
| Enter on a file | Pins it and shows up to 3000 lines |
| Enter on a worktree or a project | Switches to it |
| Esc | Closes the worktree list, or hands the keyboard back to the prompt |

### Following and pinning

The pane follows the file Claude last edited. Picking a file, a worktree or a
project yourself pins it, shown as `pinned` in the header, until your next prompt.

### Worktrees

The branch name becomes a dropdown once the session has edited files in more
than one worktree. It lists the session's own worktree and the ones it edited,
not every worktree of the repository. A worktree changed only through shell
commands does not appear.

When the session moves to another worktree the pane goes with it, and when the
worktree it shows is removed it returns to the session's own.

### Projects

When Claude edits files in a second repository, the pane lists both:

```
2 projects · uncommitted
▾ sidediff · main          3 files +36 -9
  ▸ M hooks/pane.tsx               +30 -8
    M hooks/rows.ts                 +4 -1
    A hooks/projects.ts             +2 -0
› api · feat/login         2 files +12 -0
```

The open project shows its files in the usual scrolling list, and every other
one takes a single line. An edit in a folded project opens it, unless you
pinned another. A worktree of a listed project gets its own line. Past five
lines, the least recently edited fold into `+2 more`. Search covers the open
project only.

This also works when the session starts in a plain folder that holds several
repositories: the pane lists nothing until Claude edits a file in one of them.

A shell command counts too. When Claude runs one that names a path in a
repository or worktree the pane does not list yet, and a file there was written
or a commit made while it ran, the pane adds it as a folded line. Only reading
it does not. See [Known limits](#known-limits) for what this misses.

`/clear` starts the list over with the session's own checkout. Other projects
and worktrees return when Claude changes them again.

### Changes made outside Claude

Files changed outside Claude, such as a save in your editor or another
session's edits, show within about a tenth of a second. The plugin runs a small
Node watcher for this, and falls back to Claude Code's file watcher (about a
second and a half) when Node 20 or later isn't installed.

The watcher covers the session's own checkout, and every listed project when
there are several (with Node only). It watches only paths git tracks outside
ignored folders, so `node_modules`, build output and nested worktrees
cost nothing. It picks up the new set of tracked files after a commit or a
checkout. A new untracked file directly in the repository's top folder shows
at the next refresh.

While the pane is open it also checks every few seconds (`watch_seconds`)
whether the branch or commit changed outside Claude, such as a `git switch` in
another terminal.

### Commands

| Command | Result |
| --- | --- |
| `/changes` | Opens the pane and focuses search |
| `/changes demo` | Shows sample data |
| `/changes perf` | Prints refresh and file-switch timings |
| `/changes debug` | Shows live redraw numbers in the header |

## Settings

Set these in `/config`, under the plugin's name.

| Setting | Default | Meaning |
| --- | --- | --- |
| `list_rows` | 8 | Files the list shows at once (3 to 30); fewer when several projects share a short pane |
| `preview_lines` | 400 | Diff lines shown before a file is pinned (50 to 3000) |
| `open_at_start` | true | Open the pane when a session starts; when off, `/changes` opens it |
| `follow_edits` | true | Switch worktree or project when Claude edits a file in another one |
| `watch_seconds` | 5 | How often the open pane checks whether the branch, commit or session folder changed outside Claude; 0 turns it off |
| `cooldown_seconds` | 0.25 | The least time between refreshes caused by files changing outside Claude; a change during the gap shows when it ends (0 to 30, decimals allowed) |
| `list_ends` | `wrap` | What ↑↓ do at the ends of the file list: `wrap` to the other end, `stop`, or `leave` to move on to the search box or the code |
| `base` | `auto` | `auto`: uncommitted changes, or the whole branch when there are none. `head`: always uncommitted. `default`: always the whole branch |

## Extending it

The plugin adds a `$.changes` noun. Another plugin lists `changes` under
`dependencies` in its `plugin.json`, which also gives it the types, and then
calls the noun or hooks its events.

| Call | What it does |
| --- | --- |
| `$.changes.files()` | The shown working copy, the base and the changed files |
| `$.changes.selection()` | The selected file and whether it is pinned |
| `$.changes.open({ path, line?, endLine?, note? })` | Shows a file's diff, or a snippet when `line` is given |
| `$.changes.refresh()` | Reloads the list now |

| Event to hook | When it runs | What a hook can do |
| --- | --- | --- |
| `changes.list` | Every time the list is loaded, and when a folded project is counted (`copy` says which) | Filter or reorder `files`, or set a `badge` (up to 8 characters) on one |
| `changes.actions` | After each load | Add `{ id, label, hotkey? }` buttons under the header (six at most) |
| `changes.act` | When one of those buttons is pressed | Do the work for its own `id` |

A plugin that hides lock files and adds a button:

```ts
import type { Register } from 'claude-code'

export const register: Register = on => {
  on('changes.list', (_, e, next) =>
    next({ ...e, files: e.files.filter(f => !f.path.endsWith('.lock')) }),
  )

  on('changes.actions', async (_, e, next) => {
    const beneath = await next(e)

    return 'value' in beneath && beneath.value
      ? { value: [...beneath.value, { id: 'copy-path', label: 'Copy path' }] }
      : beneath
  })

  on('changes.act', async ($, e, next) => {
    if (e.id !== 'copy-path') return next(e)
    await $.ui.toast(e.selected ?? 'No file selected')

    return { value: { isHandled: true } }
  })
}
```

Two things work with no dependency on this noun. A `ui.render` hook on
`{ component: 'Pane', requestId: 'changes', plugin: 'changes' }` can wrap or
replace the pane's drawing. A `vcs.diff` or `vcs.list` hook feeds the pane from
a version control system other than Git.

The plugin also registers a `show_code` tool, which lets Claude put a file and
line range in the pane while it explains something.

## What it needs

- Claude Code 2.1.275 or later, in a terminal
- Git
- Node 20 or later, optional, for refreshes within a tenth of a second when files change
  outside Claude

## What it reads, runs, writes and sends

### Reads

- It asks Claude Code for diffs and worktrees.
- After a shell command that can write, it looks for paths in the command's text,
  asks Claude Code which repositories they belong to, and checks the changed
  files there for a timestamp, and the last commit for a date, within the
  command's run. It reads the `HOME` variable to resolve `~`.
- Otherwise it reads nothing outside the repositories the session works in. The
  one exception is `show_code`: it reads whichever file Claude names,
  inside the repository or not, and shows part of it in the pane. The text
  goes to the pane only and is not returned to Claude.

### Runs

Two programs, both by name with arguments the plugin builds itself, never
through a shell:

- **`git`**, read-only, in the repositories the session works in and those a
  shell command names:
  - `diff-index` for file statuses, the diff of a file Claude just edited,
    patches Claude Code leaves out, and worktrees it declines to diff, such as
    a linked worktree other than the session's own. It runs with fsmonitor,
    hooks, external diff tools, textconv and lazy fetches switched off, and
    does not look for uncommitted edits inside submodules, whose git settings
    could run commands.
  - `ls-files` for untracked files, and, with `ls-tree` and two `rev-parse`
    calls, for the list of tracked paths the watcher covers.
  - `rev-parse`, `branch --show-current`, `symbolic-ref` and `merge-base` to
    name the branch, its commit and the default branch.
  - `rev-list --timestamp` for the date of the last commit in a repository a
    shell command names.
  - `config --get-regexp` to check whether a checkout sets `filter.*`
    commands, in which case the plugin leaves its diff to Claude Code.
  - `grep` for the repository search.
- **`node`**, when Node 20 or later is installed, running the plugin's own
  `hooks/watch.cjs`. It runs once with `--probe` to check the Node version, and
  then as one process per session that watches the tracked files of the
  session's checkout and of any other projects the pane lists.
  The watcher reads file timestamps and sizes, not contents, prints the paths
  that changed, and exits with the session.

### Writes

- `/changes debug` writes timings to `perf.log` in the plugin's data folder.
  Nothing else is written to disk: no file in your repositories, no settings
  file and no instructions file.
- It keeps the file list and what the pane shows in the session's memory,
  which ends with the session. It stores nothing across sessions.

### Sends

- It makes no network calls.

### Hooks

It only watches. It blocks or rewrites no edit, prompt, command or tool call,
and never sends a message to the session.

| Hook | What it does |
| --- | --- |
| `engine.create` | Adds the `$.changes` noun, with placeholders the plugin then fills in |
| `session.start` | Registers `/changes` and `show_code`, and opens the pane unless `open_at_start` is off |
| `classic.SessionStart` | Adds the tracked paths to Claude Code's `watchPaths`, only when Node isn't available; keeps every path other hooks add; after `/clear`, also starts the project list over |
| `classic.FileChanged` | Notes the changed file and refreshes the pane |
| `tool.call` | After a file edit, refreshes the pane and shows that file; after a shell command, also looks for other repositories it changed; the call's result passes through unchanged |
| `prompt.submit` | Lifts a pin when you send your next prompt |
| `command.run`, `tool.run` | Answer `/changes` and `show_code` |
| `ui.render`, `ui.key`, `ui.scroll`, `ui.focus` | Draw the pane and handle its keys, wheel and focus, on the plugin's own pane only |
| `changes.files`, `changes.selection`, `changes.open`, `changes.refresh` | Answer the `$.changes` calls listed under [Extending it](#extending-it) |

The plugin calls `$.changes.list`, `$.changes.actions` and `$.changes.act`
through `$` on purpose, so that other plugins' hooks on those events run.

## Known limits

- The pane is written for the terminal. Its tests pass on the desktop app's
  surface too, but it has not been tried in the desktop app.
- A worktree or project changed only through shell commands is listed when the
  command names it by a path starting with `/`, `~`, `$HOME` or `..`. One reached
  only through another variable or a script is missed, as are background
  commands and commands that only delete files. Another program writing to a
  named repository while the command runs can list it by mistake.
- A worktree the plugin diffs with `git diff` itself shows a rename as a delete
  plus an add, and lists at most 200 untracked files. A checkout whose own git
  config sets `filter.*` commands is not diffed that way at all.

## Developing

```sh
claude plugin validate .
npx -y @biomejs/biome@2.6.10 check .
tests/typecheck.sh
claude plugin test .
```

Biome lints and formats the TypeScript and JSON with the rules in
`biome.json`; `npx -y @biomejs/biome@2.6.10 check --write .` applies its fixes.

`tests/typecheck.sh` runs `tsc`. The types it needs are written by Claude Code
during an interactive session, so when they are missing or from another Claude
Code version the script starts a session in tmux to get them. It needs tmux and a
signed-in Claude Code that trusts the folder, and sends no prompt.

`claude plugin test .` runs the kit tests in `tests/*.test.ts`, those for the
pane on both the terminal and the desktop surface. The kit cannot press keys, so
`tests/live-smoke.sh` covers the rest: it starts a real session in tmux, in a
throwaway repository, and drives it with mouse clicks, wheel ticks, keys and
changes made outside Claude. It needs tmux, sends three Haiku prompts per run, and
lets that session edit files in the throwaway repository without asking.

To run the plugin from a checkout, point `CLAUDE_CODE_PLUGIN_DIRS` at the folder
or start Claude Code with `claude --plugin-dir <folder>`.

CI runs Biome, ShellCheck on `tests/*.sh`, actionlint on the workflows,
`claude plugin validate .` and `claude plugin test .` on every pull request and
push to `main`. The type check needs a signed-in Claude Code, so it runs locally
only.

## Releasing

Run the **Release** workflow from the Actions tab and pick `patch`, `minor` or
`major`. It runs the checks, raises `version` in `.claude-plugin/plugin.json`,
commits that to `main`, tags it `changes--v<version>` with `claude plugin tag`
and publishes a GitHub release with generated notes. Installed copies update
when the version changes.

## License

MIT. See [LICENSE](LICENSE).
