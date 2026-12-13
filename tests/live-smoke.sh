#!/bin/bash
# Usage: tests/live-smoke.sh [plugin folder]   (needs tmux; sends three Haiku prompts)
# shellcheck disable=SC2329 # has, lacks and row are called through check
set -u
PLUGIN=$(cd "${1:-$(dirname "$0")/..}" && pwd)
WORK=$(cd "$(mktemp -d)" && pwd -P)
S=changes-smoke-$$
fails=0
trap '[ -n "${KEEP:-}" ] || { tmux kill-session -t $S 2>/dev/null; rm -rf "$WORK"; }' EXIT

mkdir -p "$WORK/repo" && cd "$WORK/repo" || exit 1
git init -q -b main
for f in a b c d e f g h i j k l; do printf 'one\ntwo\n' > $f.txt; done
git add . && git -c user.name=smoke -c user.email=smoke@example.com commit -qm init
printf 'wt/\napi/\nweb/\n' > .git/info/exclude
git init -q -b main api
echo one > api/api.txt
git -C api add . && git -C api -c user.name=smoke -c user.email=smoke@example.com commit -qm init
git init -q -b main web
git -C web -c user.name=smoke -c user.email=smoke@example.com commit -q --allow-empty -m init
git worktree add -q -b feat/x wt/x
for f in a b c d e f g h i j k l; do echo changed >> $f.txt; done
seq 1 120 | sed 's/^/line /' >> a.txt
echo changed >> wt/x/a.txt

tmux new-session -d -s $S -x 170 -y 45 -c "$WORK/repo" \
  "claude --model haiku --settings '{\"env\":{\"CLAUDE_CODE_PLUGIN_DIRS\":\"$PLUGIN\"},\"permissions\":{\"allow\":[\"Edit(/$WORK/repo/**)\",\"Bash(touch:*)\"]}}'"

screen() { tmux capture-pane -t $S -p; }
await() {
  for _ in $(seq 1 "${2:-40}"); do screen | grep -q -- "$1" && return 0; sleep 0.5; done
  return 1
}
await 'trust this folder\|Search files and changes' 60
if screen | grep -q 'trust this folder'; then
  sleep 1.5
  tmux send-keys -t $S Down
  await '❯ Yes, I trust' 10
  tmux send-keys -t $S Enter
fi
await 'Search files and changes' || { echo 'FAIL the pane never opened'; exit 1; }
X=$(screen | grep -m1 'Search files' | awk '{ print index($0, "│") }')
pane() { screen | cut -c"$X"- ; }
row() { pane | sed -n "$1p"; }
click() { tmux send-keys -t $S -l $'\e[<0;'"$((X + $1));$2"$'M'; tmux send-keys -t $S -l $'\e[<0;'"$((X + $1));$2"$'m'; sleep 1; }
wheel() { tmux send-keys -t $S -l $'\e[<'"$3;$((X + $1));$2"$'M'; sleep 0.5; }
key() { tmux send-keys -t $S "$@"; sleep 0.7; }
check() {
  if "${@:2}"; then echo "ok    $1"; else echo "FAIL  $1"; fails=$((fails + 1)); fi
}
has() { row "$1" | grep -q -- "$2"; }
lacks() { ! has "$@"; }
file_row() { pane | grep -n -m1 "$1" | cut -d: -f1; }

check 'no dropdown before a second worktree is edited' lacks 2 '▾'
tmux send-keys -t $S -l "Append the line zz with the Edit tool to $WORK/repo/wt/x/a.txt and then to $WORK/repo/b.txt. Nothing else."
tmux send-keys -t $S Enter
await 'main ▾' 120
check 'dropdown appears once two worktrees are edited' has 2 'main ▾'

click 4 2; check 'a click opens the list' has 4 'feat/x'
click 4 2; check 'a second click closes it' has 2 'main ▾'
click 4 2; key Escape; check 'Escape closes it' has 2 'main ▾'
click 4 2; click 20 "$(file_row 'c.txt')"; check 'a file click closes it' has 2 'main ▾'
click 4 2; click 5 4; sleep 2
check 'a click on a worktree switches to it' has 2 'feat/x ▾'
check 'the other worktree shows its diff' lacks 3 'refused'
key Enter; key Down; key Enter; sleep 2
check 'the keyboard picks a worktree' has 2 'main ▾'

at=$(file_row 'c.txt'); click 20 "$at"
check 'a file click selects it' has "$at" '▸'
key Down; check 'Down moves to the next file' has "$((at + 1))" '▸'
key Up; key Up; check 'Up moves back' has "$((at - 1))" '▸'
tmux send-keys -t $S -N 24 Down; sleep 4
check 'a held Down stays in the list and wraps (24 presses, 12 files)' eval 'pane | grep -q "▸ M b.txt"'
check 'the diff follows the held key' eval 'pane | grep -q "^│ b.txt"'
key Up; key Up
check 'Up from the first file wraps to the last' eval 'pane | grep -q "▸ M l.txt"'
check 'arrows scroll the list past its window' has "$((at - 2))" '↑'
key Down
check 'Down from the last file wraps to the first' eval 'pane | grep -q "▸ M a.txt"'
key Up
wheel 20 "$at" 64; wheel 20 "$at" 64; wheel 20 "$at" 64; wheel 20 "$at" 64
check 'the wheel scrolls the list back up' has "$((at - 2))" 'a.txt'
click 20 "$(file_row 'a.txt')"; sleep 1
check 'the long diff starts at its top' eval 'pane | grep -q " 1  one"'
key Tab; key Down; key Down; key Down
check 'Tab reaches the code and arrows scroll it' eval '! pane | grep -q " 1  one"'
key Tab; key Down
check 'Tab reaches the branch and Down opens its list' has 4 'feat/x'
key Escape; key Tab; tmux send-keys -t $S -l 'b.t'; sleep 1.5
check 'Tab reaches search and typing filters the list' has 3 '1 of 12'
key Tab
check 'Tab enters the list' eval 'pane | grep -q "▸ M b.txt"'
key BTab; tmux send-keys -t $S -l 'q'; sleep 1.5
check 'Shift+Tab goes back to search' has 3 '0 of 12'
tmux send-keys -t $S -N 6 BSpace; sleep 1
key Escape; tmux send-keys -t $S -l 'zz'; sleep 0.7
check 'Escape hands the keyboard back to the prompt' eval 'screen | grep -q "❯.zz"'

git -C "$WORK/repo" switch -q -c feat/outside
await 'feat/outside ▾' 40
check 'a branch switched outside Claude shows without a prompt' has 2 'feat/outside ▾'
git -C "$WORK/repo" -c user.name=smoke -c user.email=smoke@example.com commit -qam outside
await 'whole branch' 40
check 'a commit made outside Claude shows without a prompt' has 3 'whole branch'
printf 'made outside\n' > "$WORK/repo/m.txt"
await 'm.txt' 40
check 'a file created outside Claude shows without a prompt' eval 'pane | grep -q "m.txt"'
git -C "$WORK/repo" add m.txt
git -C "$WORK/repo" -c user.name=smoke -c user.email=smoke@example.com commit -qm m
sleep 7
echo 'edited outside' >> "$WORK/repo/m.txt"
await 'edited outside' 20
check 'a file the watcher started without is watched after a commit adds it' eval 'pane | grep -q "edited outside"'
top=$(tmux display -p -t $S '#{pane_pid}')
watchers=$(pgrep -lP "$top" | grep -c ' node$')
check 'one watcher runs after restarts' test "$watchers" -eq 1
click 4 2; click 5 4; sleep 2
check 'the pane is on the other worktree again' has 2 'feat/x ▾'
git -C "$WORK/repo" worktree remove --force wt/x
await 'feat/outside' 40
check 'a worktree removed outside Claude hands the pane back' has 2 'feat/outside'
check 'the removed worktree leaves the header' lacks 2 'feat/x'

for f in a b c d e f g h i j k l; do echo again >> "$WORK/repo/$f.txt"; done
await '13 files' 20
key Escape; key C-u
tmux send-keys -t $S -l "Append the line zz with the Edit tool to $WORK/repo/api/api.txt, one edit only. The earlier edits are done: change no other file."
tmux send-keys -t $S Enter
await '▾ api · main' 120
sleep 2
check 'an edit in a second project opens it' eval 'pane | grep -q "▾ api · main .*1 file +1 -0"'
check 'the first project folds to one line' eval 'pane | grep -q "› repo · feat/outside   *13 files +13 -0"'
check 'the header counts the projects' has 2 '2 projects'
click 20 "$(file_row 'M api.txt')"; key Up; key Up; key Enter; sleep 2
check 'Up reaches the folded project and Enter opens it' eval 'pane | grep -q "▾ repo"'
at=$(file_row '▾ repo')
wheel 20 "$((at + 3))" 65; wheel 20 "$((at + 3))" 65
check 'the wheel scrolls the open project' has "$((at + 1))" '↑'
echo outside >> "$WORK/repo/api/api.txt"
await '› api · main .*1 file +2 -0' 20
check 'an edit made outside Claude recounts a folded project' eval 'pane | grep -q "› api .*1 file +2 -0"'
key Up; key Enter; sleep 2
check 'Up wraps to the last project' eval 'pane | grep -q "▾ api"'
click 20 "$(file_row '› repo')"; sleep 2
check 'a click opens a folded project' eval 'pane | grep -q "▾ repo"'
check 'one watcher covers both projects' test "$(pgrep -lP "$top" | grep -c ' node$')" -eq 1

key Escape; key C-u
tmux send-keys -t $S -l "Run exactly this one Bash command and nothing else: touch $WORK/repo/web/shell.txt"
tmux send-keys -t $S Enter
await '› web · main .*1 file' 120
check 'a project changed only by a shell command is listed, folded' eval 'pane | grep -q "› web · main .*1 file"'
check 'the header counts it' eval 'pane | grep -q "3 projects"'

key Escape; key C-u
tmux send-keys -t $S -l '/clear'; sleep 1
tmux send-keys -t $S Enter; sleep 5
check '/clear leaves only the own checkout' eval '! pane | grep -q "projects\|› web\|api · main"'
check 'its files are still shown' eval 'pane | grep -q "M a.txt"'

echo
[ $fails -eq 0 ] && echo 'live smoke: all passed' || echo "live smoke: $fails failed"
exit $fails
