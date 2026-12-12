import type { EngineInterface } from 'claude-code'
import { atom, read } from 'claude-code'

import type { ChangesListing, ChangesOpenArgs, ChangesSelection } from '../types'
import { refresh } from './refresh'
import { show, showSnippet } from './show'
import { FILES_SHAPE, INITIAL, PANE, TITLE, VIEW_SHAPE } from './store'

const files = atom({ plugin: 'changes', key: 'files' } as const, [], FILES_SHAPE)
const view = atom({ plugin: 'changes', key: 'view' } as const, INITIAL, VIEW_SHAPE)

export async function listing($: EngineInterface): Promise<ChangesListing> {
  const v = await read($, view)

  return { copy: v.copy, base: v.base, files: await read($, files) }
}

export async function selection($: EngineInterface): Promise<ChangesSelection> {
  const v = await read($, view)

  return { path: v.selected, isPinned: !v.isFollowing }
}

export async function open($: EngineInterface, e: ChangesOpenArgs): Promise<{ isShown: boolean }> {
  await $.ui.open({ id: PANE, title: TITLE })
  if (e.line !== undefined)
    return {
      isShown: await showSnippet($, {
        path: e.path,
        line: e.line,
        endLine: e.endLine,
        note: e.note,
      }),
    }
  const root = (await read($, view)).copy?.root
  const path =
    root !== undefined && e.path.startsWith(`${root}/`) ? e.path.slice(root.length + 1) : e.path
  if (!(await read($, files)).some(f => f.path === path)) return { isShown: false }
  await show($, path, true)

  return { isShown: true }
}

export async function reload($: EngineInterface): Promise<{ isDone: boolean }> {
  await refresh($, true, 'api')

  return { isDone: true }
}
