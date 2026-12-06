import { atom, read, update } from 'claude-code'
import type { EngineInterface } from 'claude-code'

import type {
  ChangesAction,
  ChangesBase,
  ChangesCopy,
  ChangesFile,
  ChangesMatch,
  ChangesView,
} from '../types'
import { isTouched, loadCopies, sessionCopy } from './copies'
import { DEMO_PATCHES } from './demo'
import { GH_ENV, diffOf, git, readPlain } from './git'
import { INITIAL, NEW_FILE_BYTES, PANE, PINNED_LINES, PREFETCH_FILES, SNIPPET_LINES, clip, same, settings, windowTop } from './store'

const files = atom({ plugin: 'changes', key: 'files' } as const, [], {
  shape: 'files-2',
})
const view = atom({ plugin: 'changes', key: 'view' } as const, INITIAL, {
  shape: 'view-5',
})

type Run = {
  why: string
  detect: number
  stat: number
  patch: number
  write: number
  total: number
  files: number
  lines: number
}

let isBusy = false
let isStale = false
let touchedPath: string | undefined
let isVerbose = false
let skipped = 0
let generation = 0
let cacheKey = ''
let isCacheFull = false
let asked = 0
const GREP_WAIT_MS = 150
const cache = new Map<string, string>()
const runs: Run[] = []
const shows: { ms: number; isCached: boolean }[] = []

function timed(began: number, isCached: boolean): void {
  shows.push({ ms: Date.now() - began, isCached })
  if (shows.length > 200) shows.shift()
}

export const verbose = (): boolean => isVerbose

export function toggleVerbose(): boolean {
  isVerbose = !isVerbose

  return isVerbose
}

export function touch(path: string): void {
  touchedPath = path
}

const entryOf = (f: {
  path: string
  added: number
  removed: number
  isUntracked: boolean
  isBinary: boolean
}): ChangesFile => ({
  path: f.path,
  added: f.added,
  removed: f.removed,
  isUntracked: f.isUntracked,
  isBinary: f.isBinary,
})

function record($: EngineInterface, run: Run): void {
  runs.push(run)
  if (runs.length > 100) runs.shift()
  $.ui.log(
    `refresh ${run.why}: ${run.total}ms (detect ${run.detect}, stat ${run.stat}, patch ${run.patch}, write ${run.write}) ${run.files} files, ${run.lines} diff lines`,
    { to: isVerbose ? 'transcript' : 'debug' },
  )
}

export function report(drawn: readonly string[]): string {
  const switches = (): string => {
    if (shows.length === 0) return 'no file switches recorded yet'
    const warm = shows.filter(one => one.isCached)
    const cold = shows.filter(one => !one.isCached)
    const mean = (list: readonly { ms: number }[]): number =>
      list.length === 0
        ? 0
        : Math.round(list.reduce((sum, one) => sum + one.ms, 0) / list.length)

    return `${shows.length} file switches: ${warm.length} from cache (mean ${mean(warm)}ms), ${cold.length} fetched (mean ${mean(cold)}ms)`
  }
  if (runs.length === 0)
    return `${drawn.join('\n')}\n${switches()}\nNo refreshes recorded yet (${skipped} skipped while the pane was closed).`
  const totals = runs.map(run => run.total).sort((a, b) => a - b)
  const mean = (pick: (run: Run) => number) =>
    Math.round(runs.reduce((sum, run) => sum + pick(run), 0) / runs.length)
  const p95 = totals[Math.min(totals.length - 1, Math.floor(totals.length * 0.95))]

  return [
    ...drawn,
    switches(),
    `${runs.length} refreshes, ${skipped} skipped while the pane was closed`,
    `total ms: mean ${mean(run => run.total)}, p95 ${p95}, max ${totals[totals.length - 1]}`,
    `mean ms by stage: detect ${mean(run => run.detect)}, stat ${mean(run => run.stat)}, patch ${mean(run => run.patch)}, write ${mean(run => run.write)}`,
    'last runs:',
    ...runs
      .slice(-8)
      .map(
        run =>
          `  ${run.why}: ${run.total}ms (${run.detect}/${run.stat}/${run.patch}/${run.write}) ${run.files} files, ${run.lines} lines`,
      ),
  ].join('\n')
}

async function isOpen($: EngineInterface): Promise<boolean> {
  const panes = await $.ui.panes()

  return panes.some(pane => pane.id === PANE && pane.isShown)
}

function useCache(copy: ChangesCopy, base: ChangesBase): void {
  const key = `${copy.root}\n${base}`
  if (key === cacheKey) return
  cache.clear()
  cacheKey = key
  isCacheFull = false
  generation += 1
}

function dropCache(): void {
  cache.clear()
  isCacheFull = false
  generation += 1
}

async function newFileText(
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

async function patchOf(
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

async function fillCache(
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

function prefetch(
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

export function visible(
  all: readonly ChangesFile[],
  v: ChangesView,
): ChangesFile[] {
  const needle = v.query.toLowerCase()
  if (needle === '') return [...all]

  return all.filter(
    f =>
      f.path.toLowerCase().includes(needle) || v.hits?.includes(f.path) === true,
  )
}

async function shownCopy($: EngineInterface): Promise<ChangesCopy | null> {
  return (await read($, view)).copy ?? (await sessionCopy($))
}

export async function show(
  $: EngineInterface,
  path: string,
  isPinned: boolean,
): Promise<void> {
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
    if (isPinned && now.isFollowing)
      await update($, view, v => ({ ...v, isFollowing: false }))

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
  const patch = clip(await patchOf($, copy, now.base, file), max)
  timed(began, false)
  if (mine !== asked) return
  await update($, view, v =>
    v.selected === path ? { ...v, patchPath: path, patch } : v,
  )
}

export async function showSnippet(
  $: EngineInterface,
  at: { path: string; line: number; endLine?: number; note?: string },
): Promise<boolean> {
  const copy = await shownCopy($)
  const full =
    at.path.startsWith('/') || !copy ? at.path : `${copy.root}/${at.path}`
  let text: string
  try {
    text = await $.fs.read(full)
  } catch {
    return false
  }
  const lines = text.split('\n')
  const line = Math.min(Math.max(1, at.line), lines.length)
  const startLine = Math.max(1, line - 20)
  const last = Math.min(
    lines.length,
    Math.max(at.endLine ?? line, line) + 60,
    startLine + SNIPPET_LINES - 1,
  )
  const path =
    copy && full.startsWith(`${copy.root}/`)
      ? full.slice(copy.root.length + 1)
      : at.path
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

async function adopt(
  $: EngineInterface,
  copy: ChangesCopy,
  isCopyPinned: boolean,
): Promise<void> {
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
    pr: null,
    hits: null,
    matches: [],
    note: null,
  }))
}

async function load($: EngineInterface, why: string): Promise<void> {
  const t0 = Date.now()
  let now = await read($, view)
  const home = now.isCopyPinned && now.copy ? null : await sessionCopy($)
  let copy = now.copy
  if (
    !copy ||
    (home !== null &&
      !now.isCopyPinned &&
      copy.root !== home.root &&
      !isTouched(copy.root))
  )
    copy = home ?? copy
  const t1 = Date.now()
  if (!copy) {
    await update($, files, () => [])
    await update($, view, v => ({
      ...v,
      note: 'This folder is not in a repository.',
      branch: '',
      pr: null,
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
  const isShownStill = async (): Promise<boolean> =>
    (await read($, view)).copy?.root === root
  const rel =
    touchedPath?.startsWith(`${copy.root}/`) === true
      ? touchedPath.slice(copy.root.length + 1)
      : undefined
  touchedPath = undefined

  if (
    rel !== undefined &&
    settings.base !== 'default' &&
    now.base === 'head' &&
    now.note === null &&
    now.baseLabel !== ''
  ) {
    useCache(copy, 'head')
    const one = await diffOf($, {
      path: copy.root,
      vcs: copy.vcs,
      base: 'head',
      paths: [rel],
    })
    const hit = one.files?.find(f => f.path === rel)
    if (!(await isShownStill())) return
    if (one.files && (hit || now.selected !== rel)) {
      const t2 = Date.now()
      const before = await read($, files)
      const entry = hit ? entryOf(hit) : null
      const merged = !entry
        ? before.filter(f => f.path !== rel)
        : before.some(f => f.path === rel)
          ? before.map(f => (f.path === rel ? entry : f))
          : [...before, entry]
      const fresh = !hit
        ? undefined
        : hit.patch || (hit.isUntracked ? await newFileText($, copy.root, rel) : '')
      if (fresh === undefined) cache.delete(rel)
      else cache.set(rel, fresh)
      const t3 = Date.now()
      const list = await publish($, copy, 'head', merged)
      const isShown =
        fresh !== undefined &&
        list.some(f => f.path === rel) &&
        (now.isFollowing || now.selected === rel)
      const patch = isShown ? clip(fresh, settings.previewLines) : now.patch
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
      if (now.query.length >= 2) void search($, now.query)

      return
    }
  }

  let base: ChangesBase = settings.base === 'default' ? 'default' : 'head'
  let diff = await diffOf($, {
    path: copy.root,
    vcs: copy.vcs,
    base,
    isStatOnly: true,
  })
  if (settings.base === 'auto' && diff.files?.length === 0) {
    const branch = await diffOf($, {
      path: copy.root,
      vcs: copy.vcs,
      base: 'default',
      isStatOnly: true,
    })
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
  if (now.isFollowing && rel !== undefined && list.some(f => f.path === rel))
    selected = rel
  const chosen = list.find(f => f.path === selected) ?? list[0]
  const patch = chosen
    ? clip(await patchOf($, copy, base, chosen), settings.previewLines)
    : ''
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
    await update($, view, (v): ChangesView => ({ ...v, ...next }))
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
  if (now.query.length >= 2) void search($, now.query)
}

export async function refresh(
  $: EngineInterface,
  isForced = false,
  why = 'pane',
): Promise<void> {
  if (isBusy) {
    isStale = true

    return
  }
  isBusy = true
  try {
    if ((await read($, view)).isDemo) return
    if (!isForced && !(await isOpen($))) {
      skipped += 1

      return
    }
    do {
      isStale = false
      await load($, why)
    } while (isStale)
    void loadActions($)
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

export async function loadActions($: EngineInterface): Promise<void> {
  try {
    const v = await read($, view)
    const heard = await $.changes.actions({ copy: v.copy, selected: v.selected })
    const actions: ChangesAction[] = heard.slice(0, 6).map(one => ({
      id: String(one.id),
      label: String(one.label).slice(0, 24),
      ...(typeof one.hotkey === 'string' ? { hotkey: one.hotkey } : {}),
    }))
    if (!same(actions, v.actions))
      await update($, view, now => ({ ...now, actions }))
  } catch {
    return
  }
}

export async function loadBranch($: EngineInterface): Promise<void> {
  try {
    if ((await read($, view)).isDemo) return
    const copy = await shownCopy($)
    if (!copy) return
    void loadCopies($, copy)
    const branch =
      (await git($, copy.root, ['branch', '--show-current']))?.trim() ?? ''
    const isCurrent = async (): Promise<boolean> =>
      ((await read($, view)).copy?.root ?? copy.root) === copy.root
    if ((await isCurrent()) && branch !== (await read($, view)).branch)
      await update($, view, v => ({ ...v, branch }))
    const gh = await $.process.run(
      ['gh', 'pr', 'view', '--json', 'number,url,state'],
      { cwd: copy.root, env: GH_ENV },
    )
    let pr: ChangesView['pr'] = null
    if (gh.exitCode === 0) {
      const found = JSON.parse(gh.stdout) as {
        number: number
        url: string
        state: string
      }
      if (found.state === 'OPEN' && /^https:\/\//.test(String(found.url)))
        pr = { number: found.number, url: found.url }
    }
    if ((await isCurrent()) && !same(pr, (await read($, view)).pr))
      await update($, view, v => ({ ...v, pr }))
  } catch {
    return
  }
}
