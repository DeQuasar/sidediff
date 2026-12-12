import type { EngineInterface } from 'claude-code'
import { atom, read, update } from 'claude-code'

import type { ChangesBase, ChangesCopy, ChangesFile, ChangesView } from '../types'
import { loadBranch } from './branch'
import { cache, dropCache, newFileText, patchOf, prefetch, remember, useCache } from './cache'
import { forget, isAlive, isTouched, sessionCopy, untouch } from './copies'
import type { Found } from './diff'
import { diffOf, diffOne } from './diff'
import { record } from './perf'
import { search } from './search'
import {
  clip,
  FILES_SHAPE,
  INITIAL,
  PINNED_LINES,
  same,
  settings,
  VIEW_SHAPE,
  visible,
  windowTop,
} from './store'

const files = atom({ plugin: 'changes', key: 'files' } as const, [], FILES_SHAPE)
const view = atom({ plugin: 'changes', key: 'view' } as const, INITIAL, VIEW_SHAPE)

let touchedPath: string | undefined
let lastHome: string | undefined
let shownRoot: string | undefined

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

export async function adopt(
  $: EngineInterface,
  copy: ChangesCopy,
  isCopyPinned: boolean,
): Promise<void> {
  shownRoot = copy.root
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

export async function load($: EngineInterface, why: string): Promise<void> {
  const t0 = Date.now()
  let now = await read($, view)
  if (shownRoot !== undefined && now.copy?.root !== shownRoot) now = await update($, view, v => v)
  if (now.copy !== null && !(await isAlive($, now.copy.root))) {
    const dead = now.copy.root
    shownRoot = undefined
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
  shownRoot ??= root
  const isShownStill = async (): Promise<boolean> =>
    shownRoot === root && (await read($, view)).copy?.root === root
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
