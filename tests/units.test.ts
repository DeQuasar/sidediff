import { expect, test } from 'claude-code/testing'

import { newFilePatch } from '../hooks/cache'
import { MOVES_BRANCH } from '../hooks/edits'
import { fitCode, fitLine } from '../hooks/fit'
import { ROW_KEY, rowOf } from '../hooks/keys'
import { nameStatus, numstat, patches } from '../hooks/parse'
import { ownerOf, projectLines, projectNames } from '../hooks/projects'
import { copyName, fileRow, projectRow, titleLine } from '../hooks/rows'
import { pathsIn } from '../hooks/shell'
import { sliceDiff, windowOf } from '../hooks/slice'
import { clip, INITIAL, readSettings, settings, windowTop } from '../hooks/store'

const whole = (total: number): [number, number] => [0, total]

test('the list window follows the selected row and stays in range', async () => {
  expect(windowTop(0, 9, 8, 12)).toBe(2)
  expect(windowTop(5, 2, 8, 12)).toBe(2)
  expect(windowTop(10, -1, 8, 12)).toBe(4)
  expect(windowTop(3, 0, 8, 4)).toBe(0)
})

test('the paths a shell command names are found and made absolute', async () => {
  const named = (command: string) => pathsIn(command, '/work/web', '/home/me')

  expect(named('cd ~/api && sed -i s/a/b/ x.ts')).toEqual(['/home/me/api'])
  expect(named('git -C "$HOME/my api" commit')).toEqual(['/home/me/my api'])
  expect(named('touch ../api/new.ts')).toEqual(['/work/web/../api/new.ts'])
  expect(named('S=/work/api; echo x >$S/a.ts')).toEqual(['/work/api'])
  expect(named('rm /work/api/src/*.ts 2>/dev/null')).toEqual(['/work/api/src'])
  expect(named('mv /work/api/{a,b}.ts /work/old/')).toEqual(['/work/api', '/work/old'])
  expect(named("python3 - <<'E'\nopen('/work/api/a.ts', 'w')\nE")).toEqual(['/work/api/a.ts'])
  expect(named('curl https://example.com/a && ls src/b')).toEqual([])
  expect(pathsIn('cd ~/api', '/work/web', undefined)).toEqual([])
})

test('a long text is clipped with a count of what is left', async () => {
  expect(clip('a\nb', 2)).toBe('a\nb')
  expect(clip('a\nb\nc', 2)).toMatch(/^a\nb\n… 1 more lines/)
})

test('the drawn window moves in strides and keeps rows either side', async () => {
  expect(windowOf(0, 30, 1000)).toEqual([0, 530])
  expect(windowOf(450, 30, 1000)).toEqual([200, 730])
  expect(windowOf(990, 30, 1000)).toEqual([700, 1000])
})

test('a whole diff slices to itself', async () => {
  const patch = '@@ -1,3 +1,4 @@ ctx\n a\n+b\n c\n d'

  expect(sliceDiff(patch, whole)).toEqual({ source: patch, above: 0, below: 0, tail: '' })
})

test('a slice cut mid-hunk gets a header that counts its own lines', async () => {
  const cut = sliceDiff('@@ -1,3 +1,4 @@ ctx\n a\n+b\n c\n d', () => [2, 4])

  expect(cut).toEqual({ source: '@@ -2,1 +2,2 @@ ctx\n+b\n c', above: 2, below: 1, tail: '' })
})

test('a clipped diff keeps its last line apart, and text with no hunk is no diff', async () => {
  expect(sliceDiff('@@ -1 +1 @@\n-a\n+b\n… 5 more lines (x)', whole)?.tail).toBe(
    '… 5 more lines (x)',
  )
  expect(sliceDiff('plain text', whole)).toBeNull()
})

test('git patches are keyed by path for spaced, quoted and deleted files', async () => {
  const found = patches(
    [
      'diff --git a/my file.txt b/my file.txt',
      'index 1..2 100644',
      '--- a/my file.txt\t',
      '+++ b/my file.txt\t',
      '@@ -1 +1,2 @@',
      ' a',
      '+b',
      'diff --git "a/q\\"x\\ty.txt" "b/q\\"x\\ty.txt"',
      '--- "a/q\\"x\\ty.txt"',
      '+++ "b/q\\"x\\ty.txt"',
      '@@ -1 +1 @@',
      '-a',
      '+b',
      'diff --git a/gone.txt b/gone.txt',
      'deleted file mode 100644',
      '--- a/gone.txt',
      '+++ /dev/null',
      '@@ -1 +0,0 @@',
      '-+++ b/decoy.txt',
      '',
    ].join('\n'),
  )

  expect([...found.keys()]).toEqual(['my file.txt', 'q"x\ty.txt', 'gone.txt'])
  expect(found.get('my file.txt')).toBe('@@ -1 +1,2 @@\n a\n+b')
})

test('a new file patch counts its lines without the final newline', async () => {
  expect(newFilePatch('a\nb\n')).toBe('@@ -0,0 +1,2 @@\n+a\n+b')
  expect(newFilePatch('a\nb')).toBe('@@ -0,0 +1,2 @@\n+a\n+b')
  expect(newFilePatch('')).toBe('')
  expect(newFilePatch(null)).toMatch(/^Not shown/)
})

test('a hunk that ends on a blank context line keeps it', async () => {
  const text = 'diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -1,2 +1,3 @@\n a\n+b\n \n'
  expect(patches(text).get('x')).toBe('@@ -1,2 +1,3 @@\n a\n+b\n ')
})

test('numstat reads counts, binary files and paths that hold a tab', async () => {
  const plain = { isUntracked: false, isBinary: false, renamedFrom: null }

  expect(numstat('3\t1\ta.ts\0-\t-\tb.png\x000\t2\tc\td.ts\0')).toEqual([
    { ...plain, path: 'a.ts', added: 3, removed: 1 },
    { ...plain, path: 'b.png', added: 0, removed: 0, isBinary: true },
    { ...plain, path: 'c\td.ts', added: 0, removed: 2 },
  ])
  expect(numstat('')).toEqual([])
})

test('name-status keeps the letters the list can show', async () => {
  expect([...nameStatus('A\0a.ts\0M\0b.ts\0D\0c.ts\0T\0d.ts\0U\0e.ts\0')]).toEqual([
    ['a.ts', 'A'],
    ['b.ts', 'M'],
    ['c.ts', 'D'],
    ['d.ts', 'T'],
  ])
})

test('settings are rounded, kept in range and fall back to their defaults', async () => {
  const defaults = { ...settings }
  try {
    readSettings({ list_rows: 99, preview_lines: 1, watch_seconds: 2.6, cooldown_seconds: 0.5 })
    expect(settings).toEqual({
      ...defaults,
      listRows: 30,
      previewLines: 50,
      watchSeconds: 3,
      cooldownMs: 500,
    })
    readSettings({ base: 'nope', list_ends: 'stop', open_at_start: false, follow_edits: false })
    expect(settings).toEqual({
      ...defaults,
      listEnds: 'stop',
      isOpenAtStart: false,
      isFollowingEdits: false,
    })
  } finally {
    readSettings({})
  }
  expect(settings).toEqual(defaults)
})

test('a row key names its list and index, and other keys name no row', async () => {
  expect(rowOf('file12')).toEqual({ kind: 'file', index: 12 })
  expect(rowOf('hit0')).toEqual({ kind: 'hit', index: 0 })
  for (const key of ['search', 'copy1', 'file', undefined]) expect(rowOf(key)).toBeNull()
})

test('a file row fills its width and shortens a long path from the left', async () => {
  const one = { path: 'a.ts', added: 2, removed: 1, isUntracked: false, isBinary: false }

  expect(fileRow(one, true, 20)).toBe('▸ M a.ts       +2 -1')
  expect(fileRow({ ...one, path: 'src/deep/file.ts' }, false, 20)).toBe('  M …p/file.ts +2 -1')
  expect(fileRow({ ...one, isUntracked: true, isBinary: true }, false, 20)).toMatch(
    /^ {2}A .*binary$/,
  )
  expect(fileRow({ ...one, status: 'D', badge: 'reviewed-by' }, false, 30)).toMatch(
    /^ {2}D .* reviewed \+2 -1$/,
  )
})

test('a title keeps its counts at the right edge, and a worktree is named by branch or folder', async () => {
  expect(titleLine('a.ts', '+1 -0', 14)).toBe('a.ts     +1 -0')
  expect(titleLine('src/long.ts', '+1 -0', 14)).toBe('…long.ts +1 -0')
  expect(copyName({ path: '/r/x', branch: 'feat', isTouched: true })).toBe('feat •')
  expect(copyName({ path: '/r/x', branch: '', isTouched: false })).toBe('x')
})

test('only git commands that can move the branch are noticed', async () => {
  expect(MOVES_BRANCH.test('cd x && git -C y switch main')).toBe(true)
  expect(MOVES_BRANCH.test('git status; echo commit')).toBe(false)
})

test('a project line fits its width and counts its files', async () => {
  const totals = { files: 2, added: 12, removed: 0 }

  expect(projectRow('›', 'api · main', totals, 40)).toBe('› api · main              2 files +12 -0')
  expect(projectRow('›', 'a-very-long-project-name · main', totals, 30)).toHaveLength(30)
  expect(projectRow('›', 'api', { files: 1, added: 1, removed: 0 }, 30)).toMatch(/1 file \+1 -0$/)
  expect(projectRow('›', 'api', { files: 0, added: 0, removed: 0 }, 30)).toMatch(/no changes$/)
})

test('projects with the same folder name show their parent too', async () => {
  const row = (path: string, mainRoot = path) => ({ path, mainRoot, branch: '', isTouched: true })
  const names = projectNames([row('/work/api'), row('/old/api'), row('/wt/x', '/work/web')])

  expect([...names.values()]).toEqual(['work/api', 'old/api', 'web'])
})

test('the open project is never folded away', async () => {
  const copies = [1, 2, 3, 4, 5, 6, 7].map(n => ({ path: `/p${n}`, branch: '', isTouched: true }))
  const v = { ...INITIAL, copies, copy: { root: '/p1', vcs: 'git', branch: '' } }
  const lines = projectLines(v, root => Number(root.slice(2)))

  expect(lines.open?.row.path).toBe('/p1')
  expect(lines.after.map(({ row }) => row.path)).toEqual(['/p4', '/p5', '/p6', '/p7'])
  expect(lines.hidden).toBe(2)
})

test('a project line is a row the arrows know', async () => {
  expect(rowOf('project1')).toBeNull()
  expect(ROW_KEY.test('project1')).toBe(true)
  expect(ROW_KEY.test('more')).toBe(true)
})

test('a file in a repository inside another belongs to the inner one', async () => {
  const rows = ['/r', '/r/api', '/other'].map(path => ({ path, branch: '', isTouched: true }))

  expect(ownerOf(rows, '/r/api/a.ts')).toBe('/r/api')
  expect(ownerOf(rows, '/r/apis/a.ts')).toBe('/r')
  expect(ownerOf(rows, '/elsewhere/a.ts')).toBeUndefined()
})

test('code lines are cut at the border, with no ellipsis, by the cells the terminal draws', async () => {
  expect(fitLine('short', 10)).toBe('short')
  expect(fitLine('abcdefghijkl', 10)).toBe('abcdefghij')
  expect(fitLine('漢字漢字漢字', 7)).toBe('漢字漢')
  expect(fitLine('a❤️❤️❤️❤️', 6)).toBe('a❤️❤️')
  expect(fitLine('👨‍👩‍👧👨‍👩‍👧👨‍👩‍👧', 5)).toBe('👨‍👩‍👧👨‍👩‍👧')
  expect(fitLine('🇯🇵🇯🇵🇯🇵', 5)).toBe('🇯🇵🇯🇵')
  expect(fitLine('é→✓ fits', 8)).toBe('é→✓ fits')
  expect(fitLine('\t\tx', 4)).toBe('\t\t')

  const diff = fitCode('@@ -98,3 +98,4 @@ f\n ok\n+🚀🚀🚀🚀🚀', 12)
  expect(diff.split('\n')).toEqual(['@@ -98,3 +98,4 @@ f', ' ok', '+🚀🚀🚀'])
  expect(fitCode('🚀🚀🚀🚀', 9, 9)).toBe('🚀🚀🚀')
  expect(fitCode('🚀🚀🚀🚀', 9, 10)).toBe('🚀🚀')
})
