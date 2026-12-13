import type { Register } from 'claude-code'

import type { ChangesFile, ChangesView } from '../types'

export const PANE = 'changes'
export const TITLE = 'Changes'
export const PINNED_LINES = 3000
export const SNIPPET_LINES = 400
export const MATCH_ROWS = 6
export const CODE = 'code'
export const OVERSCAN = 200
export const PREFETCH_FILES = 40
export const PREFETCH_AROUND = 6
export const CACHED_PATCHES = 300
export const COUNTED_BYTES = 1_000_000
export const NEW_FILE_BYTES = 2_000_000
export const FIRST_BYTES = 8000
export const HUNK = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/

export const settings = {
  listRows: 8,
  previewLines: 400,
  isOpenAtStart: true,
  base: 'auto' as 'auto' | 'head' | 'default',
  isFollowingEdits: true,
  listEnds: 'wrap' as 'wrap' | 'stop' | 'leave',
  watchSeconds: 5,
  cooldownMs: 250,
}

function setting(value: unknown, fallback: number, min: number, max: number): number {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.min(max, Math.max(min, Math.round(value)))
    : fallback
}

export function readSettings(options: Parameters<Register>[1]): void {
  settings.listRows = setting(options?.list_rows, 8, 3, 30)
  settings.previewLines = setting(options?.preview_lines, 400, 50, 3000)
  settings.watchSeconds = setting(options?.watch_seconds, 5, 0, 60)
  settings.cooldownMs = setting(
    typeof options?.cooldown_seconds === 'number' ? options.cooldown_seconds * 1000 : undefined,
    250,
    0,
    30_000,
  )
  settings.isOpenAtStart = options?.open_at_start !== false
  settings.isFollowingEdits = options?.follow_edits !== false
  settings.listEnds =
    options?.list_ends === 'stop' || options?.list_ends === 'leave' ? options.list_ends : 'wrap'
  settings.base = options?.base === 'head' || options?.base === 'default' ? options.base : 'auto'
}

let room = Number.POSITIVE_INFINITY

export function setRoom(rows: number): void {
  room = Math.max(1, rows)
}

export const listRows = (): number => Math.min(settings.listRows, room)

export const INITIAL: ChangesView = {
  base: 'head',
  baseLabel: '',
  branch: '',
  copy: null,
  copies: [],
  isCopyPinned: false,
  isCopyListOpen: false,
  selected: null,
  isFollowing: true,
  listTop: 0,
  query: '',
  hits: null,
  patchPath: null,
  patch: '',
  actions: [],
  note: null,
  isDemo: false,
  matches: [],
  snippet: null,
}

export const FILES_SHAPE = { shape: 'files-3' }
export const VIEW_SHAPE = { shape: 'view-6' }

export const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b)

export const isBinary = (text: string): boolean => text.slice(0, FIRST_BYTES).includes('\0')

export const plain = (text: string): string => text.replace(/[^\P{Cc}\t\n\r]/gu, '\ufffd')

export function clip(text: string, max: number): string {
  const lines = text.split('\n')
  if (lines.length <= max) return text

  return `${lines.slice(0, max).join('\n')}\n… ${lines.length - max} more lines (Enter on the file shows up to ${PINNED_LINES})`
}

export function windowTop(top: number, at: number, rows: number, total: number): number {
  const last = Math.max(0, total - rows)
  let next = Math.min(Math.max(0, top), last)
  if (at >= 0 && at < next) next = at
  if (at >= next + rows) next = at - rows + 1

  return Math.min(Math.max(0, next), last)
}

export function visible(all: readonly ChangesFile[], v: ChangesView): ChangesFile[] {
  const needle = v.query.toLowerCase()
  if (needle === '') return [...all]

  return all.filter(f => f.path.toLowerCase().includes(needle) || v.hits?.includes(f.path) === true)
}
