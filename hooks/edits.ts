import type { EngineInterface } from 'claude-code'
import { atom, read } from 'claude-code'

import type { ChangesCopy } from '../types'
import { copyOfFile, isTouched, loadCopies, markTouched, sessionCopy } from './copies'
import { touch } from './load'
import { refresh, switchCopy, watchProjects } from './refresh'
import { INITIAL, settings, VIEW_SHAPE } from './store'
import { tally, tallyFolded } from './tallies'

const view = atom({ plugin: 'changes', key: 'view' } as const, INITIAL, VIEW_SHAPE)

export const MOVES_BRANCH =
  /\bgit\b[^|;&\n]*?\s(push|pull|switch|checkout|commit|merge|rebase|reset|branch|worktree)\b/

export async function listNew($: EngineInterface, shown: ChangesCopy): Promise<void> {
  await loadCopies($, shown)
  await Promise.all([tallyFolded($, true), watchProjects($)])
}

export async function followEdit($: EngineInterface, path: string, tool: string): Promise<void> {
  const copy = await copyOfFile($, path)
  const v = await read($, view)
  if (copy) {
    const isNew = !isTouched(copy.root)
    markTouched(copy.root)
    if (isNew && v.copy !== null && !v.isDemo) void listNew($, v.copy).catch(() => undefined)
  }
  touch(path)
  const shown = v.copy ?? (await sessionCopy($))
  const isElsewhere = copy !== null && copy.root !== shown?.root
  if (isElsewhere && settings.isFollowingEdits && v.isFollowing && !v.isCopyPinned && !v.isDemo)
    await switchCopy($, copy, false)
  else {
    if (isElsewhere) void tally($, copy.root).catch(() => undefined)
    await refresh($, false, tool)
  }
}
