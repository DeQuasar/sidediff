import { expect, test } from 'claude-code/testing'

import { newFilePatch } from '../hooks/cache'
import { MOVES_BRANCH } from '../hooks/edits'
import { rowOf } from '../hooks/keys'
import { nameStatus, numstat, patches } from '../hooks/parse'
import { copyName, fileRow, titleLine } from '../hooks/rows'
import { sliceDiff, windowOf } from '../hooks/slice'
import { clip, readSettings, settings, windowTop } from '../hooks/store'

const whole = (total: number): [number, number] => [0, total]

test('the list window follows the selected row and stays in range', async () => {
  expect(windowTop(0, 9, 8, 12)).toBe(2)
  expect(windowTop(5, 2, 8, 12)).toBe(2)
  expect(windowTop(10, -1, 8, 12)).toBe(4)
  expect(windowTop(3, 0, 8, 4)).toBe(0)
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
