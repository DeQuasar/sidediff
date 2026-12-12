import type { EngineInterface, Timer } from 'claude-code'
import { atom, read, update } from 'claude-code'

import type { ChangesBase, ChangesCopy, ChangesFile, ChangesView } from '../types'
import { loadActions, loadBranch, syncBranch } from './branch'
import {
  cache,
  dropCache,
  fetchAround,
  newFileText,
  patchNear,
  patchOf,
  prefetch,
  remember,
  useCache,
} from './cache'
import { forget, isAlive, isTouched, sessionCopy, shownCopy, untouch } from './copies'
import { DEMO_PATCHES } from './demo'
import type { Found } from './git'
import { diffOf, diffOne, git, readPlain } from './git'
import { record, skip, timed } from './perf'
import { search } from './search'
import {
  clip,
  FILES_SHAPE,
  INITIAL,
  NEW_FILE_BYTES,
  PANE,
  PINNED_LINES,
  PREFETCH_FILES,
  SNIPPET_LINES,
  same,
  settings,
  VIEW_SHAPE,
  visible,
  windowTop,
} from './store'
import { watchNatively } from './watcher'

const files = atom({ plugin: 'changes', key: 'files' } as const, [], FILES_SHAPE)
const view = atom({ plugin: 'changes', key: 'view' } as const, INITIAL, VIEW_SHAPE)

let isBusy = false
let isStale = false
let touchedPath: string | undefined
let asked = 0
let lastHome: string | undefined
let watching: Timer | undefined
let seen: { cwd: string; root: string; head: string } | undefined
const pending = new Set<string>()
let isBranchy = false
let flushing: Timer | undefined
let coolUntil = 0

export function touch(path: string): void {
  touchedPath = path
}

const entryOf = (f: Found): ChangesFile => ({
  path: f.path,
  added: f.added,
  removed: f.removed,
  isUntracked: f.isUntracked,
  isBinary: f.isBinary,
  ...(f.status ? { status: f.status } : {}),
})

async function isOpen($: EngineInterface): Promise<boolean> {
  const panes = await $.ui.panes()

  return panes.some(pane => pane.id === PANE && pane.isShown)
}

export async function show($: EngineInterface, path: string, isPinned: boolean): Promise<void> {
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
    settings.listRows,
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
  const copy = await shownCopy($)
  const full = at.path.startsWith('/') || !copy ? at.path : `${copy.root}/${at.path}`
  const text = await readPlain($, full, NEW_FILE_BYTES)
  if (text === null) return false
  const lines = text.split('\n')
  const line = Math.min(Math.max(1, Math.trunc(at.line)), lines.length)
  const startLine = Math.max(1, line - 20)
  const last = Math.min(
    lines.length,
    Math.max(Math.trunc(at.endLine ?? line), line) + 60,
    startLine + SNIPPET_LINES - 1,
  )
  const path = copy && full.startsWith(`${copy.root}/`) ? full.slice(copy.root.length + 1) : at.path
  await update($, view, v => ({
    ...v,
    isFollowing: false,
    snippet: {
      path,
      line,
      startLine,
      source: lines.slice(startLine - 1, last).join('\n'),
      note: at.note ?? '',
    },
  }))

  return true
}

async function publish(
  $: EngineInterface,
  copy: ChangesCopy,
  base: ChangesBase,
  list: readonly ChangesFile[],
): Promise<ChangesFile[]> {
  let out: ChangesFile[] = [...list]
  try {
    const heard = await $.changes.list({ copy, base, files: list })
    out = heard.files.map(f => ({ ...f }))
  } catch {
    out = [...list]
  }
  if (!same(out, await read($, files))) await update($, files, () => out)

  return out
}

async function adopt($: EngineInterface, copy: ChangesCopy, isCopyPinned: boolean): Promise<void> {
  dropCache()
  await update($, view, v => ({
    ...v,
    copy,
    isCopyPinned,
    branch: copy.branch,
    baseLabel: '',
    selected: null,
    patchPath: null,
    patch: '',
    snippet: null,
    listTop: 0,
    hits: null,
    matches: [],
    note: null,
  }))
}

async function searchAgain($: EngineInterface): Promise<void> {
  const { query } = await read($, view)
  if (query.length >= 2) void search($, query)
}

type Loading = {
  copy: ChangesCopy
  now: ChangesView
  why: string
  t0: number
  t1: number
  isShownStill: () => Promise<boolean>
}

async function loadOne(
  $: EngineInterface,
  { copy, now, why, t0, t1, isShownStill }: Loading,
  rel: string,
): Promise<boolean> {
  useCache(copy, 'head')
  const one = await diffOne($, { path: copy.root, vcs: copy.vcs, base: 'head', paths: [rel] })
  const hit = one.files?.find(f => f.path === rel)
  if (!(await isShownStill())) return true
  if (one.files && (hit || now.selected !== rel)) {
    const t2 = Date.now()
    const before = await read($, files)
    const entry = hit ? entryOf(hit) : null
    const merged = !entry
      ? before.filter(f => f.path !== rel)
      : before.some(f => f.path === rel)
        ? before.map(f => (f.path === rel ? entry : f))
        : [...before, entry].sort((a, b) => a.path.localeCompare(b.path))
    if (merged.length === 0 && settings.base === 'auto') return false
    const fresh = !hit
      ? undefined
      : hit.patch || (hit.isUntracked ? await newFileText($, copy.root, rel) : '')
    if (fresh === undefined) cache.delete(rel)
    else remember(rel, fresh)
    const t3 = Date.now()
    const list = await publish($, copy, 'head', merged)
    const isShown =
      fresh !== undefined &&
      list.some(f => f.path === rel) &&
      (now.isFollowing || now.selected === rel)
    const max = !now.isFollowing && now.selected === rel ? PINNED_LINES : settings.previewLines
    const patch = isShown ? clip(fresh, max) : now.patch
    if (isShown && (patch !== now.patch || now.selected !== rel)) {
      const shown = visible(list, now)
      await update($, view, v => ({
        ...v,
        selected: rel,
        patchPath: rel,
        patch,
        listTop: windowTop(
          v.listTop,
          shown.findIndex(f => f.path === rel),
          settings.listRows,
          shown.length,
        ),
      }))
    }
    const t4 = Date.now()
    record($, {
      why: `${why} (one file)`,
      detect: t1 - t0,
      stat: t2 - t1,
      patch: t3 - t2,
      write: t4 - t3,
      total: t4 - t0,
      files: list.length,
      lines: isShown && patch !== '' ? patch.split('\n').length : 0,
    })
    await searchAgain($)

    return true
  }

  return false
}

async function loadAll(
  $: EngineInterface,
  { copy, now, why, t0, t1, isShownStill }: Loading,
  rel: string | undefined,
): Promise<void> {
  let base: ChangesBase = settings.base === 'default' ? 'default' : 'head'
  let diff = await diffOf(
    $,
    {
      path: copy.root,
      vcs: copy.vcs,
      base,
      isStatOnly: true,
    },
    true,
  )
  if (settings.base === 'auto' && diff.files?.length === 0) {
    const branch = await diffOf(
      $,
      {
        path: copy.root,
        vcs: copy.vcs,
        base: 'default',
        isStatOnly: true,
      },
      true,
    )
    if (branch.files && branch.files.length > 0) {
      diff = branch
      base = 'default'
    }
  }
  const t2 = Date.now()
  if (!(await isShownStill())) return
  if (!diff.files) {
    await update($, view, v => ({
      ...v,
      note: diff.unknown ?? 'No diff available here.',
    }))

    return
  }
  dropCache()
  const list = await publish($, copy, base, diff.files.map(entryOf))
  let selected = now.selected
  if (now.isFollowing && rel !== undefined && list.some(f => f.path === rel)) selected = rel
  const chosen = list.find(f => f.path === selected) ?? list[0]
  const max =
    !now.isFollowing && chosen?.path === now.selected ? PINNED_LINES : settings.previewLines
  const patch = chosen ? clip(await patchOf($, copy, base, chosen), max) : ''
  const t3 = Date.now()
  if (!(await isShownStill())) return
  const shown = visible(list, now)
  const next = {
    base,
    baseLabel: diff.base,
    selected: chosen?.path ?? null,
    patchPath: chosen?.path ?? null,
    patch,
    note: null,
    listTop: windowTop(
      now.listTop,
      shown.findIndex(f => f.path === chosen?.path),
      settings.listRows,
      shown.length,
    ),
  }
  if ((Object.keys(next) as (keyof typeof next)[]).some(key => next[key] !== now[key]))
    await update(
      $,
      view,
      (v): ChangesView =>
        v.selected === now.selected && v.patchPath === now.patchPath
          ? { ...v, ...next }
          : { ...v, base, baseLabel: diff.base, note: null },
    )
  const t4 = Date.now()
  record($, {
    why,
    detect: t1 - t0,
    stat: t2 - t1,
    patch: t3 - t2,
    write: t4 - t3,
    total: t4 - t0,
    files: list.length,
    lines: patch === '' ? 0 : patch.split('\n').length,
  })
  prefetch($, copy, base, list, chosen?.path ?? null)
  await searchAgain($)
}

async function load($: EngineInterface, why: string): Promise<void> {
  const t0 = Date.now()
  let now = await read($, view)
  if (now.copy !== null && !(await isAlive($, now.copy.root))) {
    const dead = now.copy.root
    untouch(dead)
    forget()
    dropCache()
    await update($, view, v => ({
      ...v,
      copy: null,
      isCopyPinned: false,
      selected: null,
      copies: v.copies.filter(row => row.path !== dead),
    }))
    now = await read($, view)
  }
  const session = await sessionCopy($)
  const hasMoved = session !== null && lastHome !== undefined && session.root !== lastHome
  if (session !== null) lastHome = session.root
  const home = now.isCopyPinned && now.copy ? null : session
  let copy = now.copy
  if (
    !copy ||
    (home !== null &&
      !now.isCopyPinned &&
      copy.root !== home.root &&
      (hasMoved || !isTouched(copy.root)))
  )
    copy = home ?? copy
  const t1 = Date.now()
  if (!copy) {
    await update($, files, () => [])
    await update($, view, v => ({
      ...v,
      note: 'This folder is not in a repository.',
      branch: '',
      copies: [],
      selected: null,
      patch: '',
      patchPath: null,
    }))

    return
  }
  if (copy.root !== now.copy?.root) {
    await adopt($, copy, false)
    now = await read($, view)
    void loadBranch($)
  }
  const root = copy.root
  const isShownStill = async (): Promise<boolean> => (await read($, view)).copy?.root === root
  const rel =
    touchedPath?.startsWith(`${copy.root}/`) === true
      ? touchedPath.slice(copy.root.length + 1)
      : undefined
  touchedPath = undefined
  const at = { copy, now, why, t0, t1, isShownStill }
  const isOneFile =
    rel !== undefined &&
    settings.base !== 'default' &&
    now.base === 'head' &&
    now.note === null &&
    now.baseLabel !== ''
  if (isOneFile && (await loadOne($, at, rel))) return
  await loadAll($, at, rel)
}

async function poll($: EngineInterface): Promise<void> {
  if (isBusy || !(await isOpen($))) return
  const v = await read($, view)
  if (v.isDemo) return
  const root = v.copy?.root ?? ''
  const head =
    root === ''
      ? ''
      : ((await git($, root, ['rev-parse', 'HEAD', '--abbrev-ref', 'HEAD']).catch(() => null)) ??
        '')
  const cwd = await $.session.cwd()
  const before = seen
  seen = { cwd, root, head }
  if (before === undefined) return
  const isOutside = before.root === root ? before.head !== head : head === ''
  if (before.cwd !== cwd || isOutside) await refresh($, false, 'watch')
}

function isBranchFile(path: string): boolean {
  return /\/HEAD$|\/packed-refs$|\/refs\//.test(path)
}

export async function noticed($: EngineInterface, path: string): Promise<void> {
  const v = await read($, view)
  const root = v.copy?.root
  if (root === undefined || v.isDemo) return
  const at = path.indexOf('/.git/')
  if (at !== -1) {
    if (!isBranchFile(path.slice(at))) return
    isBranchy = true
  } else if (path.startsWith(`${root}/`)) pending.add(path)
  else return
  if (flushing === undefined) arm($, Math.max(0, coolUntil - (await $.clock.now())))
}

function arm($: EngineInterface, ms: number): void {
  flushing = $.clock.after(ms, () => void flush($).catch(() => undefined))
}

async function flush($: EngineInterface): Promise<void> {
  const now = await $.clock.now()
  if (now < coolUntil) {
    arm($, coolUntil - now)

    return
  }
  flushing = undefined
  const paths = [...pending]
  const isBranch = isBranchy
  pending.clear()
  isBranchy = false
  if (paths.length === 0 && !isBranch) return
  coolUntil = now + settings.cooldownMs
  if (paths.length === 1 && !isBranch && paths[0] !== undefined) touch(paths[0])
  await refresh($, false, 'file')
  if (isBranch) void loadBranch($)
}

export function watch($: EngineInterface, isRestart = false): void {
  if (watching !== undefined && !isRestart) return
  watching?.cancel()
  watching = undefined
  seen = undefined
  if (settings.watchSeconds <= 0) return
  try {
    watching = $.clock.every(
      settings.watchSeconds * 1000,
      () => void poll($).catch(() => undefined),
    )
    void poll($).catch(() => undefined)
  } catch {
    watching = undefined
  }
}

export async function refresh($: EngineInterface, isForced = false, why = 'pane'): Promise<void> {
  if (isBusy) {
    isStale = true

    return
  }
  isBusy = true
  try {
    if ((await read($, view)).isDemo) return
    if (!isForced && !(await isOpen($))) {
      skip()

      return
    }
    do {
      isStale = false
      await load($, why)
    } while (isStale)
    void loadActions($)
    void syncBranch($)
    watch($)
    void sessionCopy($)
      .then(home => home && watchNatively($, home.root, path => void noticed($, path)))
      .catch(() => undefined)
  } catch (error) {
    await update($, view, v => ({ ...v, note: String(error) }))
  } finally {
    isBusy = false
  }
}

export async function switchCopy(
  $: EngineInterface,
  copy: ChangesCopy,
  isCopyPinned: boolean,
): Promise<void> {
  await adopt($, copy, isCopyPinned)
  void loadBranch($)
  await refresh($, isCopyPinned, 'copy')
}
