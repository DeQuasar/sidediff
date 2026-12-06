import type { EngineInterface } from 'claude-code'

import type { ChangesBase, ChangesCopy, ChangesFile } from '../types'
import { diffOf, readPlain } from './git'
import { NEW_FILE_BYTES, PINNED_LINES, PREFETCH_FILES, clip } from './store'

let generation = 0
let cacheKey = ''
let isCacheFull = false
export const cache = new Map<string, string>()

export function useCache(copy: ChangesCopy, base: ChangesBase): void {
  const key = `${copy.root}\n${base}`
  if (key === cacheKey) return
  cache.clear()
  cacheKey = key
  isCacheFull = false
  generation += 1
}

export function dropCache(): void {
  cache.clear()
  isCacheFull = false
  generation += 1
}

export async function newFileText(
  $: EngineInterface,
  root: string,
  path: string,
): Promise<string> {
  const text = await readPlain($, `${root}/${path}`, NEW_FILE_BYTES)
  if (text === null) return ''
  const lines = text.split('\n')

  return clip(
    [`@@ -0,0 +1,${lines.length} @@`, ...lines.map(line => `+${line}`)].join('\n'),
    PINNED_LINES,
  )
}

export async function patchOf(
  $: EngineInterface,
  copy: ChangesCopy,
  base: ChangesBase,
  file: ChangesFile,
): Promise<string> {
  useCache(copy, base)
  const hit = cache.get(file.path)
  if (hit !== undefined) return hit
  if (file.isBinary) return ''
  const mine = generation
  const one = await diffOf($, {
    path: copy.root,
    vcs: copy.vcs,
    base,
    paths: [file.path],
  })
  const patch =
    one.files?.[0]?.patch ||
    (file.isUntracked ? await newFileText($, copy.root, file.path) : '')
  if (mine === generation) cache.set(file.path, patch)

  return patch
}

export async function fillCache(
  $: EngineInterface,
  copy: ChangesCopy,
  base: ChangesBase,
): Promise<void> {
  useCache(copy, base)
  if (isCacheFull) return
  const mine = generation
  const full = await diffOf($, { path: copy.root, vcs: copy.vcs, base })
  if (mine !== generation) return
  for (const file of full.files ?? [])
    if (file.patch) cache.set(file.path, file.patch)
  isCacheFull = true
}

export function prefetch(
  $: EngineInterface,
  copy: ChangesCopy,
  base: ChangesBase,
  list: readonly ChangesFile[],
  selected: string | null,
): void {
  if (list.length <= PREFETCH_FILES) {
    void fillCache($, copy, base).catch(() => undefined)

    return
  }
  const at = list.findIndex(f => f.path === selected)
  for (const file of [list[at + 1], list[at - 1]])
    if (file) void patchOf($, copy, base, file).catch(() => undefined)
}
