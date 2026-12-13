import type { EngineInterface } from 'claude-code'
import { atom, read, update } from 'claude-code'

import { cache, fetchAround, patchNear } from './cache'
import { shownCopy } from './copies'
import { DEMO_PATCHES } from './demo'
import { readPlain } from './git'
import { timed } from './perf'
import {
  clip,
  FILES_SHAPE,
  INITIAL,
  isBinary,
  listRows,
  NEW_FILE_BYTES,
  PANE,
  PINNED_LINES,
  PREFETCH_FILES,
  SNIPPET_LINES,
  settings,
  VIEW_SHAPE,
  visible,
  windowTop,
} from './store'

const files = atom({ plugin: 'changes', key: 'files' } as const, [], FILES_SHAPE)
const view = atom({ plugin: 'changes', key: 'view' } as const, INITIAL, VIEW_SHAPE)

let asked = 0
let picked = 0

export async function show($: EngineInterface, path: string, isPinned: boolean): Promise<void> {
  picked += 1
  const began = Date.now()
  const now = await read($, view)
  const max = isPinned ? PINNED_LINES : settings.previewLines
  const isClipped = now.patch.includes('\n… ')
  if (
    now.selected === path &&
    now.patchPath === path &&
    now.snippet === null &&
    !(isPinned && isClipped)
  ) {
    if (isPinned && now.isFollowing) await update($, view, v => ({ ...v, isFollowing: false }))

    return
  }
  const all = await read($, files)
  const shown = visible(all, now)
  const top = windowTop(
    now.listTop,
    shown.findIndex(f => f.path === path),
    listRows(),
    shown.length,
  )
  const ready = now.isDemo ? (DEMO_PATCHES[path] ?? '') : cache.get(path)
  if (ready !== undefined) {
    await update($, view, v => ({
      ...v,
      selected: path,
      patchPath: path,
      patch: clip(ready, max),
      snippet: null,
      listTop: top,
      isFollowing: isPinned ? false : v.isFollowing,
    }))
    if (now.patchPath !== path) void $.ui.scroll({ in: PANE, to: 'start' }).catch(() => undefined)
    timed(began, true)
    if (!now.isDemo && shown.length > PREFETCH_FILES && now.copy)
      void fetchAround($, now.copy, now.base, shown, path)

    return
  }
  await update($, view, v => ({
    ...v,
    selected: path,
    snippet: null,
    listTop: top,
    isFollowing: isPinned ? false : v.isFollowing,
  }))
  if (now.patchPath !== path) void $.ui.scroll({ in: PANE, to: 'start' }).catch(() => undefined)
  const copy = await shownCopy($)
  const file = all.find(f => f.path === path)
  if (!copy || !file) return
  asked += 1
  const mine = asked
  const patch = clip(await patchNear($, copy, now.base, shown, file), max)
  timed(began, false)
  if (mine !== asked) return
  await update($, view, v => (v.selected === path ? { ...v, patchPath: path, patch } : v))
}

export async function showSnippet(
  $: EngineInterface,
  at: { path: string; line: number; endLine?: number; note?: string },
): Promise<boolean> {
  picked += 1
  const mine = picked
  const copy = await shownCopy($)
  const full = at.path.startsWith('/') || !copy ? at.path : `${copy.root}/${at.path}`
  const text = await readPlain($, full, NEW_FILE_BYTES)
  if (text === null || isBinary(text)) return false
  const lines = text.split('\n')
  const line = Math.min(Math.max(1, Math.trunc(at.line)), lines.length)
  const startLine = Math.max(1, line - 20)
  const last = Math.min(
    lines.length,
    Math.max(Math.trunc(at.endLine ?? line), line) + 60,
    startLine + SNIPPET_LINES - 1,
  )
  const path = copy && full.startsWith(`${copy.root}/`) ? full.slice(copy.root.length + 1) : at.path
  const snippet = {
    path,
    line,
    startLine,
    source: lines.slice(startLine - 1, last).join('\n'),
    note: at.note ?? '',
  }
  let isShown = false
  await update($, view, v => {
    isShown = mine === picked && (!copy || !v.copy || v.copy.root === copy.root)

    return isShown ? { ...v, isFollowing: false, snippet } : v
  })

  return isShown
}
