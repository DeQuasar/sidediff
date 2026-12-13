import type { EngineInterface } from 'claude-code'
import { atom, read, update } from 'claude-code'

import type { ChangesView } from '../types'
import { copyAt } from './copies'
import { canFold, hasProjects, projectLines } from './projects'
import { switchCopy } from './refresh'
import { show, showSnippet } from './show'
import {
  CODE,
  FILES_SHAPE,
  INITIAL,
  listRows,
  MATCH_ROWS,
  PANE,
  settings,
  TITLE,
  VIEW_SHAPE,
  visible,
  windowTop,
} from './store'

const files = atom({ plugin: 'changes', key: 'files' } as const, [], FILES_SHAPE)
const view = atom({ plugin: 'changes', key: 'view' } as const, INITIAL, VIEW_SHAPE)

export const COPY = 'copy'
export const COPY_KEY = /^copy\d*$/
export const MORE = 'more'
export const PROJECT_KEY = /^project\d+$|^more$/
export const ROW_KEY = /^(file|hit|project)\d+$|^more$/
export const EDGE_TOP = 'edgeTop'
export const EDGE_BOTTOM = 'edgeBottom'
const LIST = 'list'
export const nav: { focused: string | undefined; stepping: string | undefined } = {
  focused: undefined,
  stepping: undefined,
}
let owed = 0
let isMoving = false
let isEntering = false

export const hasCopyList = (v: ChangesView): boolean =>
  v.copies.length > 1 && v.copy !== null && !v.isDemo && !hasProjects(v)

export function rowOf(key: string | undefined): { kind: 'file' | 'hit'; index: number } | null {
  const found = /^(file|hit)(\d+)$/.exec(key ?? '')

  return found ? { kind: found[1] === 'file' ? 'file' : 'hit', index: Number(found[2]) } : null
}

export async function take($: EngineInterface, key: string): Promise<void> {
  await closeCopies($)
  await $.ui.open({ id: PANE, title: TITLE, focus: true })
  void focusOn($, key)
}

export async function focusOn($: EngineInterface, key: string): Promise<void> {
  const moved = await $.ui.focus({ requestId: PANE, key }).catch(() => undefined)
  if (moved !== undefined && moved.deny === undefined) nav.focused = key
}

async function step($: EngineInterface, by: number): Promise<void> {
  const v = await read($, view)
  const shown = visible(await read($, files), v)
  const lines = hasProjects(v) ? projectLines(v) : undefined
  const keys = [
    ...(hasCopyList(v) ? [COPY] : []),
    'search',
    ...(lines?.before ?? []).map(({ index }) => `project${index}`),
    ...(lines?.open ? [`project${lines.open.index}`] : []),
    ...shown.map((_, index) => `file${index}`),
    ...v.matches.slice(0, MATCH_ROWS).map((_, index) => `hit${index}`),
    ...(lines?.after ?? []).map(({ index }) => `project${index}`),
    ...(lines && canFold(v) ? [MORE] : []),
  ]
  let at = keys.indexOf(nav.focused ?? '')
  if (at === -1) at = keys.indexOf(`file${shown.findIndex(f => f.path === v.selected)}`)
  const first = keys.indexOf('search') + 1
  const rows = keys.length - first
  if (by === 0) {
    at = keys.indexOf(`file${shown.findIndex(f => f.path === v.selected)}`)
    if (at < first) at = first
  }
  const isInList = at >= first && settings.listEnds !== 'leave' && rows > 0
  let to = Math.min(keys.length - 1, Math.max(0, at + by))
  if (isInList && settings.listEnds === 'stop')
    to = Math.min(keys.length - 1, Math.max(first, at + by))
  if (isInList && settings.listEnds === 'wrap')
    to = first + ((((at - first + by) % rows) + rows) % rows)
  const key = keys[to]
  if (key === undefined || (key === nav.focused && by !== 0)) return
  const row = rowOf(key)
  const file = row?.kind === 'file' ? shown[row.index] : undefined
  if (row?.kind === 'file') {
    const top = windowTop(v.listTop, row.index, listRows(), shown.length)
    if (top !== v.listTop) await update($, view, now => ({ ...now, listTop: top }))
  }
  nav.stepping = key
  try {
    await focusOn($, key)
  } finally {
    nav.stepping = undefined
  }
  nav.focused = key
  const match = row?.kind === 'hit' ? v.matches[row.index] : undefined
  if (file) await show($, file.path, false)
  if (match) await showSnippet($, match)
}

export async function toggleCopies($: EngineInterface): Promise<void> {
  await update($, view, v => ({ ...v, isCopyListOpen: !v.isCopyListOpen }))
  await $.ui.open({ id: PANE, title: TITLE, focus: true })
  void focusOn($, COPY)
}

export async function closeCopies($: EngineInterface): Promise<void> {
  await update($, view, v => (v.isCopyListOpen ? { ...v, isCopyListOpen: false } : v))
}

export async function hop($: EngineInterface, by: number): Promise<void> {
  const v = await read($, view)
  const hasList = hasProjects(v) || visible(await read($, files), v).length + v.matches.length > 0
  const hasCode = v.patchPath !== null || (v.snippet !== null && !v.isFollowing)
  const stops = [
    ...(hasCopyList(v) ? [COPY] : []),
    'search',
    ...(hasList ? [LIST] : []),
    ...(hasCode ? [CODE] : []),
  ]
  const here = COPY_KEY.test(nav.focused ?? '')
    ? COPY
    : ROW_KEY.test(nav.focused ?? '')
      ? LIST
      : (nav.focused ?? '')
  const at = stops.indexOf(here)
  const stop = stops[at === -1 ? 0 : (at + by + stops.length) % stops.length] ?? 'search'
  await closeCopies($)
  if (stop === LIST) nudge($, 0)
  else await focusOn($, stop)
}

async function move($: EngineInterface, by: number): Promise<void> {
  const v = await read($, view)
  if (nav.focused === COPY && hasCopyList(v) && !v.isCopyListOpen && by !== 0) {
    if (by > 0) await toggleCopies($)

    return
  }
  if (nav.focused === 'search' && by < 0) return
  if (!v.isCopyListOpen || !COPY_KEY.test(nav.focused ?? '')) return step($, by)
  const keys = [COPY, ...v.copies.map((_, index) => `${COPY}${index}`)]
  const at = keys.indexOf(nav.focused ?? '')
  const key = keys[Math.min(keys.length - 1, Math.max(0, at + by))]
  if (key !== undefined && key !== nav.focused) {
    await focusOn($, key)
    nav.focused = key
  }
}

export function nudge($: EngineInterface, by: number): void {
  owed += by
  isEntering = isEntering || by === 0
  if (isMoving) return
  isMoving = true
  void (async () => {
    try {
      while (owed !== 0 || isEntering) {
        const now = owed
        owed = 0
        isEntering = false
        await move($, now)
      }
    } finally {
      isMoving = false
    }
  })().catch(() => undefined)
}

export async function pickCopy($: EngineInterface, root: string): Promise<void> {
  await closeCopies($)
  await focusOn($, COPY)
  const copy = await copyAt($, root)
  if (copy) await switchCopy($, copy, true)
}

export async function pickProject($: EngineInterface, root: string, key: string): Promise<void> {
  await take($, key)
  const copy = await copyAt($, root)
  if (copy && copy.root !== (await read($, view)).copy?.root) await switchCopy($, copy, true)
}

export async function toggleMore($: EngineInterface): Promise<void> {
  await update($, view, v => ({ ...v, isCopyListOpen: !v.isCopyListOpen }))
  await $.ui.open({ id: PANE, title: TITLE, focus: true })
  void focusOn($, MORE)
}
