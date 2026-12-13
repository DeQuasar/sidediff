import type { EngineInterface } from 'claude-code'

import type { ChangesBase, ChangesCopy, ChangesFile } from '../types'
import { diffOf } from './diff'
import { readPlain } from './git'
import {
  CACHED_PATCHES,
  clip,
  isBinary,
  NEW_FILE_BYTES,
  PINNED_LINES,
  PREFETCH_AROUND,
  PREFETCH_FILES,
} from './store'

let generation = 0
let cacheKey = ''
let isCacheFull = false
export const cache = new Map<string, string>()
const inflight = new Map<string, Promise<void>>()
let failedUntil = 0
const FAILED_MS = 5000

const keyOf = (copy: ChangesCopy, base: ChangesBase): string => `${copy.root}\n${base}`

export function remember(path: string, patch: string): void {
  cache.delete(path)
  cache.set(path, patch)
  for (const old of cache.keys()) {
    if (cache.size <= CACHED_PATCHES) break
    cache.delete(old)
  }
}

export function useCache(copy: ChangesCopy, base: ChangesBase): void {
  const key = keyOf(copy, base)
  if (key === cacheKey) return
  cache.clear()
  inflight.clear()
  cacheKey = key
  isCacheFull = false
  generation += 1
}

export function dropCache(): void {
  cache.clear()
  inflight.clear()
  isCacheFull = false
  generation += 1
}

export async function newFileText($: EngineInterface, root: string, path: string): Promise<string> {
  return newFilePatch(await readPlain($, `${root}/${path}`, NEW_FILE_BYTES))
}

export function newFilePatch(text: string | null): string {
  if (text === null) return 'Not shown: the file is a link, unreadable or over 2 MB.'
  if (text === '' || isBinary(text)) return ''
  const lines = text.replace(/\n$/, '').split('\n')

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
  if (file.isUntracked) {
    const text = await newFileText($, copy.root, file.path)
    if (mine === generation) remember(file.path, text)

    return text
  }
  const one = await diffOf($, {
    path: copy.root,
    vcs: copy.vcs,
    base,
    paths: [file.path],
  })
  const patch = one.files?.[0]?.patch ?? ''
  if (mine === generation) remember(file.path, patch)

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
  for (const file of full.files ?? []) if (file.patch) remember(file.path, file.patch)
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
  if (selected !== null) void fetchAround($, copy, base, list, selected)
}

export function fetchAround(
  $: EngineInterface,
  copy: ChangesCopy,
  base: ChangesBase,
  list: readonly ChangesFile[],
  path: string,
): Promise<void> {
  if (keyOf(copy, base) !== cacheKey || Date.now() < failedUntil) return Promise.resolve()
  const at = list.findIndex(f => f.path === path)
  if (at === -1) return Promise.resolve()
  const near = list
    .slice(Math.max(0, at - PREFETCH_AROUND), at + PREFETCH_AROUND + 1)
    .filter(f => !f.isBinary && !cache.has(f.path) && !inflight.has(f.path))
  if (near.length === 0) return Promise.resolve()
  const mine = generation
  const tracked = near.filter(f => !f.isUntracked)
  const job = (async () => {
    const [diff, loose] = await Promise.all([
      tracked.length === 0
        ? null
        : diffOf($, { path: copy.root, vcs: copy.vcs, base, paths: tracked.map(f => f.path) }),
      Promise.all(
        near
          .filter(f => f.isUntracked)
          .map(async f => [f.path, await newFileText($, copy.root, f.path)] as const),
      ),
    ])
    if (mine !== generation) return
    if (diff?.files) {
      const found = new Map(diff.files.map(f => [f.path, f.patch ?? '']))
      for (const f of tracked) remember(f.path, found.get(f.path) ?? '')
    } else if (diff) failedUntil = Date.now() + FAILED_MS
    for (const [name, text] of loose) remember(name, text)
  })().catch(() => undefined)
  for (const f of near) inflight.set(f.path, job)
  void job.then(() => {
    for (const f of near) if (inflight.get(f.path) === job) inflight.delete(f.path)
  })

  return job
}

export async function patchNear(
  $: EngineInterface,
  copy: ChangesCopy,
  base: ChangesBase,
  list: readonly ChangesFile[],
  file: ChangesFile,
): Promise<string> {
  useCache(copy, base)
  if (!cache.has(file.path))
    await (inflight.get(file.path) ?? fetchAround($, copy, base, list, file.path))

  return cache.get(file.path) ?? (await patchOf($, copy, base, file))
}
