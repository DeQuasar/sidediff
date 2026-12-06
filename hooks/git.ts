import type { EngineInterface, VcsDiffFile, VcsDiffInput, VcsDiffResult } from 'claude-code'

import { sessionCopy } from './copies'

type Ask = Pick<VcsDiffInput, 'path' | 'vcs' | 'base' | 'paths' | 'isStatOnly'>

const SAFE = [
  '-c',
  'core.fsmonitor=false',
  '-c',
  'core.hooksPath=/dev/null',
  '-c',
  'core.quotePath=false',
]
const PLAIN = ['--no-ext-diff', '--no-textconv', '--no-renames', '--no-color']
const ENV = { GIT_NO_LAZY_FETCH: '1' }

export const GH_ENV = {
  ...ENV,
  GIT_CONFIG_COUNT: '2',
  GIT_CONFIG_KEY_0: 'core.fsmonitor',
  GIT_CONFIG_VALUE_0: 'false',
  GIT_CONFIG_KEY_1: 'core.hooksPath',
  GIT_CONFIG_VALUE_1: '/dev/null',
}

export async function git(
  $: EngineInterface,
  cwd: string,
  args: readonly string[],
): Promise<string | null> {
  const ran = await $.process.run(['git', ...SAFE, ...args], { cwd, env: ENV })

  return ran.exitCode === 0 ? ran.stdout : null
}

async function mainline(
  $: EngineInterface,
  cwd: string,
): Promise<{ label: string; from: string } | null> {
  const remote = (
    await git($, cwd, ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD'])
  )?.trim()
  for (const name of [remote, 'main', 'master']) {
    if (!name) continue
    const from = (await git($, cwd, ['merge-base', 'HEAD', name]))?.trim()
    if (from) return { label: name.replace(/^origin\//, ''), from }
  }

  return null
}

async function hasFilters($: EngineInterface, cwd: string): Promise<boolean> {
  const ask = async (...args: string[]): Promise<number> =>
    (
      await $.process.run(['git', ...SAFE, 'config', ...args], {
        cwd,
        env: ENV,
      })
    ).exitCode
  const filters = ['--includes', '--get-regexp', '^filter\\.']
  if ((await ask('--local', ...filters)) !== 1) return true
  if ((await ask('--local', '--includes', '--get', 'extensions.worktreeConfig')) === 1)
    return false

  return (await ask('--worktree', ...filters)) !== 1
}

function patches(text: string): Map<string, string> {
  const out = new Map<string, string>()
  for (const part of text.split(/^diff --git /m).slice(1)) {
    const path = /^\+\+\+ b\/(.*)$/m.exec(part)?.[1] ?? /^--- a\/(.*)$/m.exec(part)?.[1]
    const at = part.search(/^@@ /m)
    if (path !== undefined && at !== -1) out.set(path, part.slice(at).trimEnd())
  }

  return out
}

async function linked($: EngineInterface, ask: Ask): Promise<VcsDiffResult> {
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
  const stat = await git($, cwd, ['diff', ...PLAIN, '--numstat', from, ...only])
  if (stat === null) return { unknown: 'Git did not answer' }
  const files: VcsDiffFile[] = []
  for (const line of stat.split('\n')) {
    const [added, removed, ...rest] = line.split('\t')
    const path = rest.join('\t')
    if (added === undefined || removed === undefined || path === '') continue
    files.push({
      path,
      added: Number(added) || 0,
      removed: Number(removed) || 0,
      isUntracked: false,
      isBinary: added === '-',
      renamedFrom: null,
    })
  }
  const loose = await git($, cwd, [
    'ls-files',
    '--others',
    '--exclude-standard',
    ...only,
  ])
  for (const path of (loose ?? '').split('\n').filter(Boolean).slice(0, 200)) {
    let added = 0
    try {
      added = (await $.fs.read(`${cwd}/${path}`)).replace(/\n$/, '').split('\n').length
    } catch {
      added = 0
    }
    files.push({
      path,
      added,
      removed: 0,
      isUntracked: true,
      isBinary: false,
      renamedFrom: null,
    })
  }
  files.sort((a, b) => a.path.localeCompare(b.path))
  if (ask.isStatOnly) return { base: label, files }
  const text = await git($, cwd, ['diff', ...PLAIN, from, ...only])
  const found = patches(text ?? '')

  return {
    base: label,
    files: files.map(file => {
      const patch = found.get(file.path)

      return patch === undefined ? file : { ...file, patch }
    }),
  }
}

export async function diffOf($: EngineInterface, ask: Ask): Promise<VcsDiffResult> {
  const core = await $.vcs.diff(ask)
  if (core.files || ask.vcs !== 'git') return core
  const isRefused = /layout, settings or git was refused/.test(core.unknown ?? '')
  const home = await sessionCopy($)
  if (home === null || (!isRefused && home.root === ask.path)) return core
  try {
    const ours = await $.vcs.list({ path: home.root })
    if (!ours.some(copy => copy.path === ask.path)) return core
    if (await hasFilters($, ask.path))
      return { unknown: 'This checkout sets git filters, so it is not diffed here.' }

    return await linked($, ask)
  } catch {
    return core
  }
}
