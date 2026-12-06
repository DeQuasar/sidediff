import { atom, read, update } from 'claude-code'
import type { EngineInterface } from 'claude-code'

import type { ChangesMatch } from '../types'
import { cache, fillCache } from './cache'
import { shownCopy } from './copies'
import { git } from './git'
import { INITIAL, same } from './store'

const view = atom({ plugin: 'changes', key: 'view' } as const, INITIAL, {
  shape: 'view-5',
})

const GREP_WAIT_MS = 150

async function grep(
  $: EngineInterface,
  root: string,
  value: string,
): Promise<ChangesMatch[]> {
  const out = await git($, root, [
    'grep', '-n', '-I', '-i', '-F', '--max-count', '3', '-e', value,
  ])
  if (out === null) return []
  const found: ChangesMatch[] = []
  for (const row of out.split('\n')) {
    const hit = /^([^:]+):(\d+):(.*)$/.exec(row)
    if (!hit) continue
    found.push({
      path: hit[1] ?? '',
      line: Number(hit[2]),
      text: (hit[3] ?? '').trim().slice(0, 120),
    })
    if (found.length >= 30) break
  }

  return found
}

export async function search($: EngineInterface, value: string): Promise<void> {
  const needle = value.toLowerCase()
  if (needle.length < 2) {
    await update($, view, v => ({
      ...v,
      query: value,
      hits: null,
      matches: [],
      listTop: 0,
    }))

    return
  }
  await update($, view, v =>
    v.query === value ? v : { ...v, query: value, listTop: 0 },
  )
  const now = await read($, view)
  if (now.isDemo) return
  const copy = await shownCopy($)
  if (!copy) return
  await fillCache($, copy, now.base)
  const hits = [...cache]
    .filter(([, text]) => text.toLowerCase().includes(needle))
    .map(([path]) => path)
  await update($, view, v =>
    v.query === value && !same(v.hits, hits) ? { ...v, hits } : v,
  )
  if (needle.length >= 3) await $.clock.sleep(GREP_WAIT_MS)
  if ((await read($, view)).query !== value) return
  const matches = needle.length >= 3 ? await grep($, copy.root, value) : []
  await update($, view, v =>
    v.query === value && !same(v.matches, matches) ? { ...v, matches } : v,
  )
}
