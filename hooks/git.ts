import type { EngineInterface, VcsDiffFile, VcsDiffInput, VcsDiffResult } from 'claude-code'

import { sessionCopy } from './copies'
import { COUNTED_BYTES } from './store'

type Ask = Pick<VcsDiffInput, 'path' | 'vcs' | 'base' | 'paths' | 'isStatOnly'>
export type Found = VcsDiffFile & { isDeleted?: boolean }
export type Diffed =
  | { base: string; files: readonly Found[]; unknown?: undefined }
  | { unknown: string | null; base?: undefined; files?: undefined }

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
const FILTERS = 'This checkout sets git filters, so it is not diffed here.'
const READS = 16
const COUNTED_FILES = 2000
const refused = new Set<string>()

export function forgetRefusals(): void {
  refused.clear()
}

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

const ESCAPES: Record<string, string> = { n: '\n', t: '\t', r: '\r', a: '\x07', b: '\b', f: '\f', v: '\v' }

function named(line: string | undefined): string | undefined {
  if (line === undefined) return undefined
  const quoted = /^"[ab]\/(.*)"$/.exec(line)?.[1]
  if (quoted !== undefined)
    return quoted.replace(/\\([0-7]{3}|.)/g, (_, code: string) =>
      code.length === 3 ? String.fromCharCode(parseInt(code, 8)) : (ESCAPES[code] ?? code),
    )

  return /^[ab]\/(.*?)\t?$/.exec(line)?.[1]
}

export function patches(text: string): Map<string, string> {
  const out = new Map<string, string>()
  for (const part of text.split(/^diff --git /m).slice(1)) {
    const at = part.search(/^@@ /m)
    if (at === -1) continue
    const head = part.slice(0, at)
    const path =
      named(/^\+\+\+ (.*)$/m.exec(head)?.[1]) ?? named(/^--- (.*)$/m.exec(head)?.[1])
    if (path !== undefined) out.set(path, part.slice(at).trimEnd())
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
  const stat = await git($, cwd, ['diff', ...PLAIN, '--numstat', '-z', from, ...only])
  if (stat === null) return { unknown: 'Git did not answer' }
  const files: VcsDiffFile[] = []
  for (const line of stat.split('\0')) {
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
  const loose = (
    (await git($, cwd, ['ls-files', '--others', '--exclude-standard', '-z', ...only])) ?? ''
  )
    .split('\0')
    .filter(Boolean)
    .slice(0, 200)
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

const counts = new Map<string, { size: number; mtimeMs: number; added: number }>()

async function lineCount($: EngineInterface, path: string): Promise<number | null> {
  try {
    const at = await $.fs.stat(path)
    if (at.kind !== 'file' || at.isLink || at.size > COUNTED_BYTES) return null
    const known = counts.get(path)
    if (known && known.size === at.size && known.mtimeMs === at.mtimeMs) return known.added
    const text = await $.fs.read(path)
    const added = text === '' ? 0 : text.replace(/\n$/, '').split('\n').length
    if (counts.size >= COUNTED_FILES) counts.clear()
    counts.set(path, { size: at.size, mtimeMs: at.mtimeMs, added })

    return added
  } catch {
    return null
  }
}

async function isGone($: EngineInterface, path: string): Promise<boolean> {
  return $.fs.stat(path).then(
    () => false,
    (error: unknown) => /ENOENT/.test(String(error)),
  )
}

async function counted(
  $: EngineInterface,
  cwd: string,
  result: VcsDiffResult,
): Promise<Diffed> {
  if (!result.files) return result
  const files: Found[] = [...result.files]
  const checks = files
    .map((file, index) => ({ file, index }))
    .filter(({ file }) => file.added === 0 && !(file.isUntracked && file.isBinary))
  for (let at = 0; at < checks.length; at += READS)
    await Promise.all(
      checks.slice(at, at + READS).map(async ({ file, index }) => {
        const full = `${cwd}/${file.path}`
        if (!file.isUntracked) {
          if (await isGone($, full)) files[index] = { ...file, isDeleted: true }

          return
        }
        const added = await lineCount($, full)
        if (added !== null) files[index] = { ...file, added }
      }),
    )

  return { ...result, files }
}

export async function diffOf($: EngineInterface, ask: Ask): Promise<Diffed> {
  const found = await diffOfAny($, ask)
  const isListing = ask.isStatOnly === true || (ask.paths?.length ?? 0) > 0

  return isListing ? counted($, ask.path, found) : found
}

async function diffOfAny($: EngineInterface, ask: Ask): Promise<VcsDiffResult> {
  if (!refused.has(ask.path)) {
    const core = await $.vcs
      .diff(ask)
      .catch((error: unknown): VcsDiffResult => ({ unknown: String(error) }))
    if (core.files || ask.vcs !== 'git') return core
    const isRefused = /layout, settings or git was refused/.test(core.unknown ?? '')
    const home = await sessionCopy($)
    if (home === null || (!isRefused && home.root === ask.path)) return core
    try {
      const ours = await $.vcs.list({ path: home.root })
      if (!ours.some(copy => copy.path === ask.path)) return core
    } catch {
      return core
    }
    if (isRefused) refused.add(ask.path)
  }
  try {
    if (await hasFilters($, ask.path)) return { unknown: FILTERS }

    return await linked($, ask)
  } catch {
    refused.delete(ask.path)

    return { unknown: 'Git did not answer' }
  }
}
