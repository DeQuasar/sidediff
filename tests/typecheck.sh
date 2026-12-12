#!/bin/bash
# Usage: tests/typecheck.sh   (needs tmux and a signed-in Claude Code; sends no prompt)
set -eu
cd "$(dirname "$0")/.."
TYPES=.claude-plugin/types
STAMP=$TYPES/.version
VERSION=$(claude --version)

if [ ! -f $TYPES/tsconfig.json ] || [ "$(cat $STAMP 2>/dev/null)" != "$VERSION" ]; then
  S=changes-types-$$
  trap 'tmux kill-session -t $S 2>/dev/null || true' EXIT
  rm -rf "$TYPES"
  tmux new-session -d -s $S -x 170 -y 45 -c "$PWD" 'claude --plugin-dir .'
  for _ in $(seq 1 60); do
    [ -f $TYPES/tsconfig.json ] && [ -f $TYPES/claude-code/index.d.ts ] && break
    if tmux capture-pane -t $S -p 2>/dev/null | grep -q 'trust this folder'; then
      echo "Claude Code does not trust this folder yet. Run 'claude' here once, accept, then rerun." >&2
      exit 1
    fi
    sleep 0.5
  done
  if [ ! -f $TYPES/tsconfig.json ] || [ ! -f $TYPES/claude-code/index.d.ts ]; then
    echo 'Claude Code wrote no types. Its screen:' >&2
    tmux capture-pane -t $S -p >&2 || true
    exit 1
  fi
  sleep 1
  echo "$VERSION" > $STAMP
fi

npx -y -p typescript tsc -p . --noEmit
