import { expect, test } from 'claude-code/testing'

import { newFilePatch } from '../hooks/cache'
import { patches } from '../hooks/parse'
import { sliceDiff, windowOf } from '../hooks/slice'
import { clip, windowTop } from '../hooks/store'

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
