import type { EngineInterface } from 'claude-code'

import { git } from './git'

const NODE_WATCHER = `
const fs = require('fs')
const path = require('path')
const seen = new Map()
const sig = f => {
  try {
    const s = fs.statSync(f)
    return [s.mtimeMs, s.ctimeMs, s.size, s.ino].join(':')
  } catch {
    return ''
  }
}
let text = ''
process.stdin.on('data', d => { text += d })
process.stdin.on('end', () => {
  for (const p of JSON.parse(text)) {
    try {
      const isDir = fs.statSync(p).isDirectory()
      if (!isDir) seen.set(p, sig(p))
      fs.watch(p, { recursive: isDir }, (_, f) => {
        const at = isDir && f ? path.join(p, String(f)) : p
        const now = sig(at)
        if (seen.get(at) === now) return
        if (now === '') seen.delete(at)
        else seen.set(at, now)
        process.stdout.write(at + '\\n')
      }).on('error', () => {})
    } catch {}
  }
})
setInterval(() => { if (process.ppid === 1) process.exit(0) }, 2000)
`

let watching: { root: string; tree: string; stop?: () => unknown } | undefined
let hasNode: Promise<boolean> | undefined

function parentOf(path: string): string {
  const at = path.lastIndexOf('/')

  return at === -1 ? '' : path.slice(0, at)
}

export async function watchedOf($: EngineInterface, cwd: string): Promise<string[]> {
  const found = await $.vcs.detect({ path: cwd }).catch(() => null)
  if (!found) return []
  const root = found.root
  const [tree, ignored, own, common] = await Promise.all([
    git($, root, ['ls-tree', '-r', '-t', '--name-only', '-z', 'HEAD']),
    git($, root, ['ls-files', '--others', '--ignored', '--exclude-standard', '--directory', '-z']),
    git($, root, ['rev-parse', '--absolute-git-dir']),
    git($, root, ['rev-parse', '--path-format=absolute', '--git-common-dir']),
  ])
  if (tree === null || ignored === null || own === null || common === null) return []
  const skipped = new Set<string>()
  const split = new Set([''])
  for (const entry of ignored.split('\0')) {
    if (!entry.endsWith('/')) continue
    const dir = entry.slice(0, -1)
    skipped.add(dir)
    for (let at = dir.indexOf('/'); at !== -1; at = dir.indexOf('/', at + 1))
      split.add(dir.slice(0, at))
  }
  const covered = tree
    .split('\0')
    .filter(path => path !== '' && split.has(parentOf(path)) && !split.has(path))
    .filter(path => !skipped.has(path))
    .map(path => `${root}/${path}`)
  const shared = common.trim()

  return [...covered, `${own.trim()}/HEAD`, `${shared}/refs`, `${shared}/packed-refs`]
}

export function nodeWorks($: EngineInterface): Promise<boolean> {
  hasNode ??= $.process
    .run(['node', '-e', '0'])
    .then(ran => ran.exitCode === 0)
    .catch(() => false)

  return hasNode
}

export async function watchNatively(
  $: EngineInterface,
  cwd: string,
  heard: (path: string) => void,
): Promise<void> {
  const found = await $.vcs.detect({ path: cwd }).catch(() => null)
  if (!found || !(await nodeWorks($))) return
  const tree = ((await git($, found.root, ['rev-parse', 'HEAD^{tree}'])) ?? '').split('\n')[0] ?? ''
  if (watching?.root === found.root && watching.tree === tree) return
  watching?.stop?.()
  const mine: NonNullable<typeof watching> = { root: found.root, tree }
  watching = mine
  const paths = await watchedOf($, cwd)
  if (watching !== mine) return
  if (paths.length === 0) {
    watching = undefined

    return
  }
  let rest = ''
  try {
    const child = $.process.spawn({
      argv: ['node', '-e', NODE_WATCHER],
      input: JSON.stringify(paths),
    })
    mine.stop = () => child.return?.(undefined as never)
    for await (const piece of child) {
      if (piece.stream !== 'stdout') continue
      const lines = (rest + piece.text).split('\n')
      rest = lines.pop() ?? ''
      for (const line of lines) if (line !== '') heard(line)
    }
  } catch {
    hasNode = Promise.resolve(false)
  }
  if (watching === mine) watching = undefined
}
