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
export const VIEW_SHAPE = { shape: 'view-5' }

export const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b)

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
