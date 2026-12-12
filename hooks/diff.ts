import type { EngineInterface, VcsDiffFile, VcsDiffInput, VcsDiffResult } from 'claude-code'

import { sessionCopy } from './copies'
import { forgetFilters, git, hasFilters, isFiltered } from './git'
import type { Status } from './parse'
import { nameStatus, numstat, patches } from './parse'
import { COUNTED_BYTES } from './store'

type Ask = Pick<VcsDiffInput, 'path' | 'vcs' | 'base' | 'paths' | 'isStatOnly'>
export type Found = VcsDiffFile & { status?: Status }

export type Diffed =
  | { base: string; files: readonly Found[]; unknown?: undefined }
  | { unknown: string | null; base?: undefined; files?: undefined }

const PLAIN = [
  '--no-ext-diff',
  '--no-textconv',
  '--no-renames',
  '--no-color',
  '--src-prefix=a/',
  '--dst-prefix=b/',
]

const FILTERS = 'This checkout sets git filters, so it is not diffed here.'
const READS = 16
const LOST_PATCHES = 200
const COUNTED_FILES = 2000
const BRANCH_NAME = /^(?!-)[\w./-]+$/
const refused = new Set<string>()
const mains = new Map<string, string | null>()
const diffed = new Set<string>()
const counts = new Map<string, { size: number; mtimeMs: number; added: number }>()

export function forgetRefusals(): void {
  refused.clear()
  mains.clear()
  forgetFilters()
}

async function mainline(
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
  letters: Map<string, Status> | null,
): Promise<Diffed> {
  if (!result.files) return result
  const files: Found[] = result.files.map(file => {
    const status: Status | undefined = file.isUntracked
      ? 'A'
      : file.renamedFrom !== null
        ? 'R'
        : letters?.get(file.path)

    return status === undefined ? file : { ...file, status }
  })
  const checks = files
    .map((file, index) => ({ file, index }))
    .filter(
      ({ file }) =>
        file.added === 0 &&
        !(file.isUntracked && file.isBinary) &&
        (file.isUntracked || file.status === undefined),
    )
  for (let at = 0; at < checks.length; at += READS)
    await Promise.all(
      checks.slice(at, at + READS).map(async ({ file, index }) => {
        const full = `${cwd}/${file.path}`
        if (!file.isUntracked) {
          if (await isGone($, full)) files[index] = { ...file, status: 'D' }

          return
        }
        const added = await lineCount($, full)
        if (added !== null) files[index] = { ...file, added }
      }),
    )

  return { ...result, files }
}

async function withPatches(
  $: EngineInterface,
  ask: Ask,
  result: VcsDiffResult,
): Promise<VcsDiffResult> {
  if (ask.isStatOnly || ask.vcs !== 'git' || !result.files) return result
  const lost = result.files
    .filter(f => f.patch === undefined && !f.isBinary && !f.isUntracked && f.added + f.removed > 0)
    .slice(0, LOST_PATCHES)
  if (lost.length === 0 || (await isFiltered($, ask.path))) return result
  const from = ask.base === 'default' ? (await mainline($, ask.path))?.from : 'HEAD'
  if (!from) return result
  const text = await git($, ask.path, [
    'diff-index',
    '-p',
    ...PLAIN,
    from,
    '--',
    ...lost.map(f => f.path),
  ]).catch(() => null)
  const found = patches(text ?? '')
  if (found.size === 0) return result

  return {
    ...result,
    files: result.files.map(f => {
      const patch = f.patch === undefined ? found.get(f.path) : undefined

      return patch === undefined ? f : { ...f, patch }
    }),
  }
}

async function diffOfAny($: EngineInterface, ask: Ask): Promise<VcsDiffResult> {
  if (!refused.has(ask.path)) {
    const core = await $.vcs
      .diff(ask)
      .catch((error: unknown): VcsDiffResult => ({ unknown: String(error) }))
    if (core.files) return await withPatches($, ask, core)
    if (ask.vcs !== 'git') return core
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

export async function diffOf($: EngineInterface, ask: Ask, isListed = false): Promise<Diffed> {
  const early = isListed && diffed.has(ask.path) ? statuses($, ask).catch(() => null) : null
  const result = await diffOfAny($, ask)
  if (!result.files) {
    diffed.delete(ask.path)

    return counted($, ask.path, result, null)
  }
  diffed.add(ask.path)
  const letters = isListed ? await (early ?? statuses($, ask).catch(() => null)) : null

  return counted($, ask.path, result, letters)
}

export async function diffOne($: EngineInterface, ask: Ask): Promise<Diffed> {
  if (ask.vcs !== 'git' || ask.base !== 'head' || (await isFiltered($, ask.path)))
    return diffOf($, ask, true)
  const [result, letters] = await Promise.all([
    linked($, ask).catch((): VcsDiffResult => ({ unknown: 'Git did not answer' })),
    statuses($, ask).catch(() => null),
  ])
  if (!result.files) return diffOf($, ask, true)

  return counted($, ask.path, result, letters)
}
