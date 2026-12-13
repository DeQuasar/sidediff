import type { EngineInterface } from 'claude-code'
import { atom, update } from 'claude-code'

import type { ChangesBase, ChangesCopy, ChangesFile, ChangesTotals } from '../types'
import { copyAt } from './copies'
import type { Diffed, Found } from './counts'
import { diffOf } from './diff'
import { hasProjects, projectLines } from './projects'
import { INITIAL, same, settings, VIEW_SHAPE } from './store'

const view = atom({ plugin: 'changes', key: 'view' } as const, INITIAL, VIEW_SHAPE)

const asked = new Map<string, number>()

export const entryOf = (f: Found): ChangesFile => ({
  path: f.path,
  added: f.added,
  removed: f.removed,
  isUntracked: f.isUntracked,
  isBinary: f.isBinary,
  ...(f.status ? { status: f.status } : {}),
})

export async function statOf(
  $: EngineInterface,
  copy: ChangesCopy,
): Promise<{ base: ChangesBase; diff: Diffed }> {
  const ask = { path: copy.root, vcs: copy.vcs, isStatOnly: true }
  const base: ChangesBase = settings.base === 'default' ? 'default' : 'head'
  const diff = await diffOf($, { ...ask, base }, true)
  if (settings.base === 'auto' && diff.files?.length === 0) {
    const branch = await diffOf($, { ...ask, base: 'default' }, true)
    if (branch.files && branch.files.length > 0) return { base: 'default', diff: branch }
  }

  return { base, diff }
}

export async function heardOf(
  $: EngineInterface,
  copy: ChangesCopy,
  base: ChangesBase,
  files: readonly ChangesFile[],
): Promise<ChangesFile[]> {
  try {
    const heard = await $.changes.list({ copy, base, files })

    return heard.files.map(f => ({ ...f }))
  } catch {
    return [...files]
  }
}

export function totalsOf(files: readonly ChangesFile[]): ChangesTotals {
  return {
    files: files.length,
    added: files.reduce((sum, f) => sum + f.added, 0),
    removed: files.reduce((sum, f) => sum + f.removed, 0),
  }
}

export async function tally($: EngineInterface, root: string): Promise<void> {
  const mine = (asked.get(root) ?? 0) + 1
  asked.set(root, mine)
  const copy = await copyAt($, root)
  if (copy === null) return
  const { base, diff } = await statOf($, copy)
  const totals = diff.files
    ? totalsOf(await heardOf($, copy, base, diff.files.map(entryOf)))
    : undefined
  await update($, view, v => {
    const row = v.copies.find(one => one.path === root)
    if (asked.get(root) !== mine || row === undefined || same(row.totals, totals)) return v

    return { ...v, copies: v.copies.map(one => (one === row ? { ...row, totals } : one)) }
  })
}

export async function tallyFolded($: EngineInterface, isNewOnly = false): Promise<void> {
  const v = await update($, view, now => now)
  if (!hasProjects(v)) return
  const { before, after } = projectLines(v)
  await Promise.all(
    [...before, ...after]
      .filter(({ row }) => !isNewOnly || row.totals === undefined)
      .map(({ row }) => tally($, row.path).catch(() => undefined)),
  )
}
