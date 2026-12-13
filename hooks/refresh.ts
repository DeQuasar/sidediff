import type { EngineInterface, Timer } from 'claude-code'
import { atom, read, update } from 'claude-code'

import type { ChangesCopy } from '../types'
import { loadActions, loadBranch, syncBranch } from './branch'
import { sessionCopy } from './copies'
import { git } from './git'
import { adopt, load, touch } from './load'
import { skip } from './perf'
import { hasProjects, ownerOf } from './projects'
import { INITIAL, PANE, settings, VIEW_SHAPE } from './store'
import { tally, tallyFolded } from './tallies'
import { watchNatively } from './watcher'

const view = atom({ plugin: 'changes', key: 'view' } as const, INITIAL, VIEW_SHAPE)

let isBusy = false
let isStale = false
let watching: Timer | undefined
let seen: { cwd: string; root: string; head: string } | undefined
const pending = new Set<string>()
const folded = new Set<string>()
const WIDE = new Set(['Bash', 'prompt', 'command', 'api', 'start', 'copy'])
let isTallyDue = false
let isBranchy = false
let flushing: Timer | undefined
let coolUntil = 0

async function isOpen($: EngineInterface): Promise<boolean> {
  const panes = await $.ui.panes()

  return panes.some(pane => pane.id === PANE && pane.isShown)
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
  }
  const owner = hasProjects(v) ? (ownerOf(v.copies, path) ?? root) : root
  if (owner !== root) folded.add(owner)
  else if (at === -1) {
    if (!path.startsWith(`${root}/`)) return
    pending.add(path)
  }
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
  for (const root of folded) void tally($, root).catch(() => undefined)
  const hasFolded = folded.size > 0
  folded.clear()
  if (paths.length === 0 && !isBranch && !hasFolded) return
  coolUntil = now + settings.cooldownMs
  if (paths.length === 0 && !isBranch) return
  if (paths.length === 1 && !isBranch && paths[0] !== undefined) touch(paths[0])
  await refresh($, false, 'file')
  if (isBranch) void loadBranch($)
}

export async function watchProjects($: EngineInterface): Promise<void> {
  const home = await sessionCopy($)
  const v = await update($, view, now => now)
  const others = hasProjects(v)
    ? v.copies.map(row => row.path)
    : home === null && v.copy !== null
      ? [v.copy.root]
      : []
  const roots = [...new Set([...(home === null ? [] : [home.root]), ...others])]
  await watchNatively($, roots, path => void noticed($, path))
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
  if (WIDE.has(why)) isTallyDue = true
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
    if (isTallyDue) void tallyFolded($).catch(() => undefined)
    isTallyDue = false
    void loadActions($)
    void syncBranch($)
    watch($)
    void watchProjects($).catch(() => undefined)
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
