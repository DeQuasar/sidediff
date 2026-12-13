---
name: check
description: Gate for sidediff changes. Use before a commit or PR, or when asked to check, lint, type-check or smoke-test the plugin.
---

Run from the repository root. The gate passes when every step that applies exits 0; report any step you skipped and why.

1. **Biome:** `npx -y @biomejs/biome@2.6.10 check --write .`, then read what it changed.
2. **Validate:** `claude plugin validate .`
3. **Kit tests:** `claude plugin test .`
4. **Types:** `tests/typecheck.sh`. It needs tmux and a signed-in Claude Code, and sends no prompt. If it stops at the trust prompt, ask the user to run `claude` here once and accept. If it cannot run, report the type check as unverified; CI does not run it either.
5. **Scripts and workflows:** if `tests/*.sh` changed, run `shellcheck tests/*.sh`; if `.github/workflows/` changed, run `actionlint`. When the tool is not installed, say CI will cover it.
6. **Live smoke:** if the change touches keys, focus, mouse, scrolling, layout, worktree switching or the watcher, run `tests/live-smoke.sh` in the background. It needs tmux, takes minutes and sends three Haiku prompts. It clicks fixed rows, so a moved header or list needs its coordinates updated. `KEEP=1` leaves the tmux session and its throwaway repository for inspection.
7. **Docs:** check the diff against "Keep in step" in `AGENTS.md`.
