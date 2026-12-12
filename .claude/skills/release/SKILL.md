---
name: release
description: Publish a new version of the changes plugin through the Release workflow.
argument-hint: "[patch|minor|major]"
disable-model-invocation: true
---

Release bump requested: `$ARGUMENTS`

The workflow raises the version, commits to `main`, tags `changes--v<version>` and publishes the GitHub release. Installed copies update from it, so a release reaches users at once.

1. Run `git fetch --tags origin`, then list what would ship: `git log --oneline "$(git describe --tags --abbrev=0 --match 'changes--v*' origin/main)"..origin/main`. Stop if it is empty.
2. Check that CI passed on that exact commit: `gh run list --workflow CI --commit "$(git rev-parse origin/main)"`. Stop if it failed or is still running.
3. If no bump was given, recommend one from the commits: `major` for a breaking change to `types/index.d.ts` or a setting, `minor` for a feature, `patch` otherwise. Show the commits, the bump and the resulting version, and wait for the user's go. A bump given as the argument is the go.
4. Run `gh workflow run release.yml --ref main -f bump=<bump>`.
5. Give the user the run's link from `gh run list --workflow Release --limit 1`. Check it once; report it as released only when `gh release view changes--v<version>` finds it.
6. After it succeeds, `git pull --ff-only` on `main` to pick up the version commit.
