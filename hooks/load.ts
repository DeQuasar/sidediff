import type { EngineInterface } from 'claude-code'
import { atom, read, update } from 'claude-code'

import type { ChangesCopy } from '../types'
import { loadBranch } from './branch'
import { dropCache } from './cache'
import { forget, forgetEdits, isAlive, isTouched, sessionCopy, untouch } from './copies'
import { loadAll, loadOne } from './list'
import { FILES_SHAPE, INITIAL, settings, VIEW_SHAPE } from './store'

const files = atom({ plugin: 'changes', key: 'files' } as const, [], FILES_SHAPE)
const view = atom({ plugin: 'changes', key: 'view' } as const, INITIAL, VIEW_SHAPE)

let touchedPath: string | undefined
let lastHome: string | undefined
let shownRoot: string | undefined

export function touch(path: string): void {
  touchedPath = path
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

export async function startOver($: EngineInterface): Promise<void> {
  const home = (await sessionCopy($))?.root
  shownRoot = home ?? ''
  await update($, view, v => ({
    ...v,
    copy: v.copy?.root === home ? v.copy : null,
    copies: v.copies.filter(row => row.path === home).map(row => ({ ...row, isTouched: false })),
    isCopyPinned: false,
    isCopyListOpen: false,
    isFollowing: true,
  }))
  forgetEdits()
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
