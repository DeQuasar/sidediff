import type { EngineInterface, VcsDiffInput, VcsDiffResult } from 'claude-code'

import { git, hasFilters } from './git'
import type { Status } from './parse'
import { nameStatus, numstat, patches } from './parse'

export type Ask = Pick<VcsDiffInput, 'path' | 'vcs' | 'base' | 'paths' | 'isStatOnly'>

export const PLAIN = [
  '--no-ext-diff',
  '--no-textconv',
  '--no-renames',
  '--no-color',
  '--src-prefix=a/',
  '--dst-prefix=b/',
]

const BRANCH_NAME = /^(?!-)[\w./-]+$/
const mains = new Map<string, string | null>()

export function forgetMains(): void {
  mains.clear()
}

export async function mainline(
  $: EngineInterface,
  cwd: string,
): Promise<{ label: string; from: string; name: string } | null> {
  const remote = (
    await git($, cwd, ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD'])
  )?.trim()
  for (const name of [remote, 'main', 'master']) {
    if (!name || !BRANCH_NAME.test(name)) continue
    const from = (await git($, cwd, ['merge-base', 'HEAD', name]))?.trim()
    if (from) return { label: name.replace(/^origin\//, ''), from, name }
  }

  return null
}

async function mainName($: EngineInterface, cwd: string): Promise<string | null> {
  if (!mains.has(cwd)) mains.set(cwd, (await mainline($, cwd))?.name ?? null)

  return mains.get(cwd) ?? null
}

export async function statuses($: EngineInterface, ask: Ask): Promise<Map<string, Status> | null> {
  if (ask.vcs !== 'git' || (await hasFilters($, ask.path))) return null
  const main = ask.base === 'default' ? await mainName($, ask.path) : 'HEAD'
  if (main === null) return null
  const from = ask.base === 'default' ? ['--merge-base', main] : [main]
  const only = ask.paths && ask.paths.length > 0 ? ask.paths : []
  const text = await git($, ask.path, [
    'diff-index',
    '--no-ext-diff',
    '--no-textconv',
    '--no-renames',
    '--name-status',
    '-z',
    ...from,
    '--',
    ...only,
  ])

  return text === null ? null : nameStatus(text)
}

export async function linked($: EngineInterface, ask: Ask): Promise<VcsDiffResult> {
  const cwd = ask.path
  let from = 'HEAD'
  let label = 'HEAD'
  if (ask.base === 'default') {
    const found = await mainline($, cwd)
    if (!found) return { unknown: 'no default branch to compare with' }
    from = found.from
    label = found.label
  }
  const only = ask.paths && ask.paths.length > 0 ? ['--', ...ask.paths] : []
  const [stat, listed, text] = await Promise.all([
    git($, cwd, ['diff-index', ...PLAIN, '--numstat', '-z', from, ...only]),
    git($, cwd, ['ls-files', '--others', '--exclude-standard', '-z', ...only]),
    ask.isStatOnly ? null : git($, cwd, ['diff-index', '-p', ...PLAIN, from, ...only]),
  ])
  if (stat === null) return { unknown: 'Git did not answer' }
  const files = numstat(stat)
  const loose = (listed ?? '').split('\0').filter(Boolean).slice(0, 200)
  files.push(
    ...loose.map(path => ({
      path,
      added: 0,
      removed: 0,
      isUntracked: true,
      isBinary: false,
      renamedFrom: null,
    })),
  )
  files.sort((a, b) => a.path.localeCompare(b.path))
  if (ask.isStatOnly) return { base: label, files }
  const found = patches(text ?? '')

  return {
    base: label,
    files: files.map(file => {
      const patch = found.get(file.path)

      return patch === undefined ? file : { ...file, patch }
    }),
  }
}
