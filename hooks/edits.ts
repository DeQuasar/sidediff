import type { EngineInterface } from 'claude-code'
import { atom, read } from 'claude-code'

import { copyOfFile, isTouched, loadCopies, markTouched } from './copies'
import { touch } from './load'
import { refresh, switchCopy } from './refresh'
import { INITIAL, settings, VIEW_SHAPE } from './store'

const view = atom({ plugin: 'changes', key: 'view' } as const, INITIAL, VIEW_SHAPE)

export const MOVES_BRANCH =
  /\bgit\b[^|;&\n]*?\s(push|pull|switch|checkout|commit|merge|rebase|reset|branch|worktree)\b/

export async function followEdit($: EngineInterface, path: string, tool: string): Promise<void> {
  const copy = await copyOfFile($, path)
  const v = await read($, view)
  if (copy && !isTouched(copy.root)) {
    markTouched(copy.root)
    if (v.copy !== null && !v.isDemo) void loadCopies($, v.copy)
  }
  touch(path)
  const isElsewhere = copy !== null && v.copy !== null && copy.root !== v.copy.root
  if (isElsewhere && settings.isFollowingEdits && v.isFollowing && !v.isCopyPinned && !v.isDemo)
    await switchCopy($, copy, false)
  else await refresh($, false, tool)
}
