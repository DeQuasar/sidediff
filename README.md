# Changes

Usage: `/changes [perf|debug|demo]`

A pane beside the chat that follows the files Claude changes. It lists the
changed files of the working copy Claude is editing, shows the selected file's
diff, searches file names, diffs and the rest of the repository, and links the
branch's open pull request.

## Install

At the prompt of a terminal session:

```
/plugin install changes --marketplace DeQuasar/sidediff
```

Answer `y` to add the marketplace, then pick a scope. From a shell:

```
claude plugin install changes --marketplace DeQuasar/sidediff
```

In the desktop app, where `/plugin` does not run: click + next to the prompt
box, then Plugins, Add marketplace with `DeQuasar/sidediff`, then Add plugin.

## Using it

- The pane opens when a session starts. `/changes` opens it and gives it the
  keyboard.
- Click the pane or press ctrl+x tab to give it the keyboard. Enter on a file
  pins it and shows up to 3000 lines.
- The mouse wheel over the file list scrolls the list. Anywhere else it
  scrolls the diff.
- Once this session has edited files in more than one worktree, the branch
  name is a dropdown of the session's own worktree and those it edited. Click
  it (or press Enter on it) to open the list, click it again or press Esc to
  close it, and click a worktree to switch. The pane follows the worktree
  Claude last edited a file in. Picking one keeps it there until your next
  prompt.
- Clicking a file gives the pane the keyboard. Tab and Shift+Tab move between
  the branch, the search box, the file list and the code. ↑↓ work inside the
  one you are in: they move between files (wrapping at the ends), scroll the
  code, and Down on the branch opens its list. Esc hands the keys back to the
  prompt.
- The engine does not diff a linked worktree other than the session's own, so
  for those the mod runs `git diff` itself.
- `/changes perf` prints refresh and file-switch timings. `/changes debug`
  shows live redraw numbers. `/changes demo` shows sample data.

## Settings

Set these in `/config`, under the plugin's name.

| Setting | Default | Meaning |
| --- | --- | --- |
| `list_rows` | 8 | Files the list shows at once (3 to 30) |
| `preview_lines` | 400 | Diff lines shown before a file is pinned (50 to 3000) |
| `open_at_start` | true | Open the pane when a session starts |
| `follow_edits` | true | Switch worktree when Claude edits a file in another one |
| `list_ends` | wrap | What ↑↓ do at the ends of the file list: `wrap` to the other end, `stop`, or `leave` to move on to the search box or the code |
| `base` | `auto` | `auto`: uncommitted changes, or the whole branch when there are none. `head`: always uncommitted. `default`: always the whole branch |

## Extending it

Changes adds a `$.changes` noun. Another mod lists `changes` under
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
| `changes.list` | Every time the list is loaded | Filter or reorder `files`, or set a `badge` (up to 8 characters) on one |
| `changes.actions` | After each load | Add `{ id, label, hotkey? }` buttons under the header (six at most) |
| `changes.act` | When one of those buttons is pressed | Do the work for its own `id` |

A mod that hides lock files and adds a button:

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

## Developing

```sh
claude plugin validate .
claude plugin test .
```

## Tests

- `claude plugin test .` runs the kit tests.
- `tests/live-smoke.sh` drives a real session in tmux with mouse clicks, wheel
  ticks and keys, in a throwaway repository. It sends one Haiku prompt.
