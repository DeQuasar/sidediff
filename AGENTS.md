# AGENTS.md

This file provides guidance to coding agents working in this repository.

sidediff is a Claude Code plugin (a "mod": TypeScript hooks loaded by Claude Code, no build step). The repository is `sidediff`; the plugin, its pane id, its command and its `$` noun are all `changes`. The repo root is both the plugin and its marketplace.

## Commands

```sh
claude plugin test .                        # kit tests, about 2 s
claude plugin validate .
npx -y @biomejs/biome@2.6.10 check --write .  # lint and format, applying fixes
tests/typecheck.sh                          # tsc; needs tmux and a signed-in Claude Code
tests/live-smoke.sh                         # real session in tmux; sends three Haiku prompts
claude --plugin-dir .                       # run the plugin from this checkout
```

- The kit has no test filter and no `test.only`, and `claude plugin test tests` fails because it needs the folder holding `hooks/hooks.json`. Run the whole suite.
- Type-check with `tests/typecheck.sh`, not bare `tsc`. Claude Code writes `.claude-plugin/types/` (which ignores itself in git) only during an interactive session with the plugin loaded, so the script starts one in tmux, without sending a prompt, when the types are missing or from another Claude Code version. Without them `tsc` reports missing-module errors that say nothing about the code and can leave `.js` files in `hooks/` and `tests/`.
- If the script stops at the trust prompt, ask the user to run `claude` in the checkout once and accept it.
- The Biome version is pinned in `biome.json`, both workflows, the README, this file and the `check` skill; change them together.

`.claude/CLAUDE.md` imports this file. It sits in `.claude/` because `claude plugin validate` warns about a `CLAUDE.md` at a plugin root.

Use the `check` skill before a commit or PR. Releases go through `/release`; the Release workflow owns `version` in `plugin.json`.

## Architecture

`hooks/register.tsx` is the entry point: it registers the hooks and adds the `$.changes` noun, leaving the work to the other modules: `command.ts` answers `/changes`, `showcode.ts` the `show_code` tool, `edits.ts` follows Claude's edits, `shell.ts` finds other checkouts a Bash command changed, and `input.ts` registers the pane's focus, key and wheel hooks. Keep matcher values such as `TOOL` as literals in the file that calls `on`, or `claude plugin validate` reports them as `?`. The noun gets placeholders in `engine.create`, and the `changes.*` hooks answer the real calls (`api.ts`).

**State.** Two atoms hold everything the pane draws: `files` (the list) and `view` (selection, patch, worktree, query and so on). `pane.tsx` only renders them. Each module that uses an atom declares it again, because the engine refuses to load a module that reads an imported atom. The `shape` tags are shared: when `ChangesFile` or `ChangesView` in `types/index.d.ts` changes, raise `FILES_SHAPE` or `VIEW_SHAPE` in `store.ts`, so state stored by an older version is declined. Caches, focus and timers are module-level variables, not atoms.

**Refresh.** Everything funnels into `refresh()` in `refresh.ts`, which runs one load at a time and repeats if asked again meanwhile. `load()` in `load.ts` settles which worktree to show, then takes one of two paths in `list.ts`:

- `loadOne`: one known file changed. Merges that file into the list.
- `loadAll`: reloads the list and falls back from uncommitted changes to the whole branch when `base` is `auto`.

Triggers are `tool.call` after Claude's edits, the file watcher (`noticed` then `flush`, batched by `cooldown_seconds`), the `watch_seconds` poll for outside commits and branch switches, and `prompt.submit`.

Loads are asynchronous and the user can move on mid-load. After each await, code checks that its result is still wanted (`isShownStill`, `asked`, `picked`, the cache `generation`) before writing state. Keep that check in new async paths, and make it inside the `update` callback or against a module-level counter: while a hook is still running, every `read` in it returns the state as it was at one moment, so reading again after an await misses what another event wrote. `load.ts` keeps `shownRoot` for this, and `load()` writes `view` back unchanged when its first read disagrees, because `update` does get the current value.

**Projects.** `view.copies` holds a row per checkout the session edited, across repositories; `mainRoot` says which project a row belongs to. With one project the pane draws the worktree dropdown (`hasCopyList`), with two or more the folding lines (`hasProjects` in `projects.ts`), never both. Only the open checkout is loaded into `files`. `tallies.ts` counts the folded ones and drops a count when a newer one for the same root has started; `loadAll` takes its base and filtering from the same functions, so open and folded totals agree. A repository can sit inside another, so match a path to its checkout with `ownerOf`, not `startsWith`. `/clear` fires `classic.SessionStart` with source `clear`, never `session.start`; `startOver` in `load.ts` then empties the list, and `loadCopies` drops a listing that began before it.

**Shell commands.** `shell.ts` lists a checkout a Bash command changed. It checks only after the command, never before, so Claude does not wait: it takes the paths in the command's text and looks in each unlisted checkout for a changed file or a commit dated within the command's run. The commit date comes from `rev-list`, because `git log` can run the configured GPG program. Claude Code's own `bashEditDiff` result never names files outside the session's repository.

**Showing.** `show.ts` puts one file's diff or a code snippet in the pane. Imports go one way, `refresh.ts` to `load.ts` to `list.ts`; none of these, nor `show.ts`, imports `refresh.ts`.

**Diffs.** `diff.ts` asks `$.vcs.diff` first and runs git itself (`gitdiff.ts`) only for the fast one-file read, for patches the engine left out, and for linked worktrees the engine refuses. `counts.ts` adds line counts and statuses, and `parse.ts` turns git's output into data. The plugin's own git calls must stay read-only and unable to run repository code; `git.ts` holds what keeps them so:

- Go through `git()`, which applies `SAFE` and `ENV`.
- Use `diff-index`; plain `git diff` rewrites the index even with `GIT_OPTIONAL_LOCKS=0`.
- Check `hasFilters` / `isFiltered` before any diff, since `filter.*` config can run commands.
- Pass `PLAIN` to every `diff-index`. Its `--ignore-submodules=dirty` keeps git from running `git status` inside submodules, whose own `filter.*` config `hasFilters` does not see.
- Read file contents through `readPlain`, which refuses links, devices and large files.

**Drawn text.** The engine refuses a whole pane when any text in it holds a control character other than tab, newline or carriage return. Pass anything that comes from a file, a path or Claude through `plain()` in `store.ts` before drawing it. Claude Code does not mark untracked files as binary, so `counts.ts` does, by a NUL in the first 8,000 bytes as git does.

**Watching.** `watcher.ts` spawns `watch.cjs` under Node, or returns `watchPaths` from `classic.SessionStart` when Node is missing. Both cover only tracked paths, because Claude Code's watcher costs memory per file, ignored files included, and whole checkouts cost gigabytes. The Node process also covers the other listed projects (about 2 MB for a 7,000-file repository); `watchPaths` covers only the session's own checkout. `watch.cjs` stays a separate file: the plugin directory's checklist flags inline `node -e`.

**Other plugins.** `$.changes.list`, `actions` and `act` are called through `$` so other plugins' hooks run. `types/index.d.ts` is the public contract they compile against.

## Tests

- `pane`, `files`, `watching`, `worktrees` and `projects` (`tests/*.test.ts`) run each test on the `terminal` and `desktop` surfaces. `engine(on)` in `tests/engine.ts` fakes the engine, and file names drive it: `new*` is untracked, `gone*` deleted, `lost*` has no patch, `*.png` is binary. Any path under `/work/<name>` or `/old/<name>` is a repository of its own.
- `tests/units.test.ts` covers the pure functions, including git output parsing (`parse.ts`), settings and row text (`rows.ts`).
- The kit cannot press keys. Keyboard, mouse and real file-watching behaviour is covered only by `tests/live-smoke.sh`, which can drop held-key checks on a loaded machine.

## Keep in step

- A setting lives in four places: `userConfig` in `plugin.json`, `settings` in `store.ts`, its parsing in `readSettings` there, and the README's Settings table.
- The README section "What it reads, runs, writes and sends" is the plugin's privacy policy (`privacyPolicyUrl` links to its heading). Update it whenever a hook, a git subcommand, a spawned program or a write changes.
