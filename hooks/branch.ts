import { atom, read, update } from 'claude-code'
import type { EngineInterface } from 'claude-code'

import type { ChangesAction, ChangesCopy, ChangesView } from '../types'
import { forget, loadCopies, shownCopy } from './copies'
import { GH_ENV, git } from './git'
import { INITIAL, same } from './store'

const view = atom({ plugin: 'changes', key: 'view' } as const, INITIAL, {
  shape: 'view-5',
})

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

const loading = new Map<string, Promise<void>>()

async function readBranch($: EngineInterface, copy: ChangesCopy): Promise<void> {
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
}

export async function loadBranch($: EngineInterface): Promise<void> {
  try {
    if ((await read($, view)).isDemo) return
    const copy = await shownCopy($)
    if (!copy) return
    const running = loading.get(copy.root)
    if (running !== undefined) return await running
    const run = readBranch($, copy).finally(() => loading.delete(copy.root))
    loading.set(copy.root, run)
    await run
  } catch {
    return
  }
}

export async function syncBranch($: EngineInterface): Promise<void> {
  try {
    if ((await read($, view)).isDemo) return
    const copy = await shownCopy($)
    if (!copy || loading.has(copy.root)) return
    const branch =
      (await git($, copy.root, ['branch', '--show-current']))?.trim() ?? ''
    const now = await read($, view)
    if ((now.copy?.root ?? copy.root) !== copy.root || branch === now.branch)
      return
    forget()
    await loadBranch($)
  } catch {
    return
  }
}
