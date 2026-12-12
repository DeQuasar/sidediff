import type { EngineInterface, VcsDiffResult } from 'claude-code'

import { isTouched, sessionCopy } from './copies'
import type { Diffed } from './counts'
import { counted } from './counts'
import { forgetFilters, git, hasFilters, isFiltered } from './git'
import type { Ask } from './gitdiff'
import { forgetMains, linked, mainline, PLAIN, statuses } from './gitdiff'
import { patches } from './parse'

const FILTERS = 'This checkout sets git filters, so it is not diffed here.'
const LOST_PATCHES = 200
const refused = new Set<string>()
const diffed = new Set<string>()

export function forgetRefusals(): void {
  refused.clear()
  forgetMains()
  forgetFilters()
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
    if (!isRefused && home?.root === ask.path) return core
    if (!isRefused || !isTouched(ask.path)) {
      if (home === null) return core
      const ours = await $.vcs.list({ path: home.root }).catch(() => [])
      if (!ours.some(copy => copy.path === ask.path)) return core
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
