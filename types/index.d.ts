export type ChangesFile = {
  path: string
  added: number
  removed: number
  isUntracked: boolean
  isBinary: boolean
  status?: 'A' | 'M' | 'D' | 'R' | 'T'
  badge?: string
}

export type ChangesMatch = { path: string; line: number; text: string }

export type ChangesSnippet = {
  path: string
  line: number
  startLine: number
  source: string
  note: string
}

export type ChangesCopy = { root: string; vcs: string; branch: string; mainRoot?: string }

export type ChangesTotals = { files: number; added: number; removed: number }

export type ChangesCopyRow = {
  path: string
  branch: string
  isTouched: boolean
  mainRoot?: string
  totals?: ChangesTotals
}

export type ChangesAction = { id: string; label: string; hotkey?: string }

export type ChangesBase = 'head' | 'default'

export type ChangesView = {
  base: ChangesBase
  baseLabel: string
  branch: string
  copy: ChangesCopy | null
  copies: ChangesCopyRow[]
  isCopyPinned: boolean
  isCopyListOpen: boolean
  selected: string | null
  isFollowing: boolean
  listTop: number
  query: string
  hits: string[] | null
  patchPath: string | null
  patch: string
  actions: ChangesAction[]
  note: string | null
  isDemo: boolean
  matches: ChangesMatch[]
  snippet: ChangesSnippet | null
}

export type ChangesListing = {
  copy: ChangesCopy | null
  base: ChangesBase
  files: readonly ChangesFile[]
}

export type ChangesSelection = { path: string | null; isPinned: boolean }

export type ChangesOpenArgs = {
  path: string
  line?: number
  endLine?: number
  note?: string
}

export type ChangesActionsArgs = {
  copy: ChangesCopy | null
  selected: string | null
}

export type ChangesActArgs = {
  id: string
  copy: ChangesCopy | null
  selected: string | null
}

export type Changes = {
  files: () => Promise<ChangesListing>
  selection: () => Promise<ChangesSelection>
  open: (e: ChangesOpenArgs) => Promise<{ isShown: boolean }>
  refresh: () => Promise<{ isDone: boolean }>
  list: (e: ChangesListing) => Promise<ChangesListing>
  actions: (e: ChangesActionsArgs) => Promise<readonly ChangesAction[]>
  act: (e: ChangesActArgs) => Promise<{ isHandled: boolean }>
}

declare module 'claude-code' {
  interface PluginState {
    changes: { files: Shaped<ChangesFile[]>; view: Shaped<ChangesView> }
  }
  interface EngineInterface {
    changes: Changes
  }
}
