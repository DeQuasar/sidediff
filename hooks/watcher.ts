import type { EngineInterface } from 'claude-code'

import { git } from './git'

let watching: { key: string; stop?: () => unknown } | undefined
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

async function scriptOf($: EngineInterface): Promise<string | undefined> {
  const root = (await $.process.hookEnv().catch(() => undefined))?.CLAUDE_PLUGIN_ROOT

  return root ? `${root}/hooks/watch.cjs` : undefined
}

export function nodeWorks($: EngineInterface): Promise<boolean> {
  hasNode ??= scriptOf($)
    .then(async script => {
      if (script === undefined) return false
      const ran = await $.process.run(['node', script, '--probe'])

      return ran.exitCode === 0
    })
    .catch(() => false)

  return hasNode
}

export async function watchNatively(
  $: EngineInterface,
  roots: readonly string[],
  heard: (path: string) => void,
): Promise<void> {
  if (roots.length === 0 || !(await nodeWorks($))) return
  const trees = await Promise.all(
    roots.map(root => git($, root, ['rev-parse', 'HEAD^{tree}']).catch(() => null)),
  )
  const key = JSON.stringify(roots.map((root, at) => [root, trees[at]?.trim()]).sort())
  if (watching?.key === key) return
  watching?.stop?.()
  const mine: NonNullable<typeof watching> = { key }
  watching = mine
  const listed = await Promise.all(roots.map(root => watchedOf($, root).catch(() => [])))
  const paths = [...new Set(listed.flat())]
  if (watching !== mine) return
  if (paths.length === 0) {
    watching = undefined

    return
  }
  let rest = ''
  try {
    const script = await scriptOf($)
    if (script === undefined) throw new Error('no plugin root')
    const child = $.process.spawn({
      argv: ['node', script],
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
