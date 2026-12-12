import type { EngineInterface } from 'claude-code'

const SAFE = [
  '-c',
  'core.fsmonitor=false',
  '-c',
  'core.hooksPath=/dev/null',
  '-c',
  'core.quotePath=false',
]

const ENV = { GIT_NO_LAZY_FETCH: '1', GIT_OPTIONAL_LOCKS: '0' }
const filtered = new Map<string, boolean>()

export function forgetFilters(): void {
  filtered.clear()
}

export async function git(
  $: EngineInterface,
  cwd: string,
  args: readonly string[],
): Promise<string | null> {
  const ran = await $.process.run(['git', ...SAFE, ...args], { cwd, env: ENV })

  return ran.exitCode === 0 && !ran.isStdoutTruncated ? ran.stdout : null
}

export async function hasFilters($: EngineInterface, cwd: string): Promise<boolean> {
  const ask = (scope: string, keys: string) =>
    $.process.run(
      ['git', ...SAFE, 'config', scope, '--includes', '--name-only', '--get-regexp', keys],
      { cwd, env: ENV },
    )
  const local = await ask('--local', '^(filter\\..*|extensions\\.worktreeconfig)$')
  if (local.exitCode === 1) return false
  if (local.exitCode !== 0 || /^filter\./m.test(local.stdout)) return true

  return (await ask('--worktree', '^filter\\.')).exitCode !== 1
}

export async function isFiltered($: EngineInterface, cwd: string): Promise<boolean> {
  const known = filtered.get(cwd)
  if (known !== undefined) return known
  const is = await hasFilters($, cwd).catch(() => true)
  filtered.set(cwd, is)

  return is
}

export async function readPlain(
  $: EngineInterface,
  path: string,
  max: number,
): Promise<string | null> {
  try {
    const at = await $.fs.stat(path)
    if (at.kind !== 'file' || at.isLink || at.size > max) return null

    return await $.fs.read(path)
  } catch {
    return null
  }
}
