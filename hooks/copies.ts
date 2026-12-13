import type { EngineInterface } from 'claude-code'
import { atom, read, update } from 'claude-code'

import type { ChangesCopy, ChangesCopyRow } from '../types'
import { INITIAL, same, VIEW_SHAPE } from './store'

const view = atom({ plugin: 'changes', key: 'view' } as const, INITIAL, VIEW_SHAPE)

const known = new Map<string, ChangesCopy | null>()
const touched = new Set<string>()
const edits = new Map<string, number>()
let edited = 0
let conversation = 0

export function folderOf(path: string): string {
  const at = path.lastIndexOf('/')

  return at <= 0 ? '/' : path.slice(0, at)
}

export function forget(): void {
  known.clear()
}

export function markTouched(root: string): void {
  touched.add(root)
  edited += 1
  edits.set(root, edited)
}

export function lastEdit(root: string): number {
  return edits.get(root) ?? 0
}

export function untouch(root: string): void {
  touched.delete(root)
}

export function forgetEdits(): void {
  conversation += 1
  touched.clear()
  edits.clear()
}

export async function isAlive($: EngineInterface, root: string): Promise<boolean> {
  const isFolder = await $.fs.stat(root).then(
    at => at.kind === 'dir',
    () => false,
  )
  if (isFolder) return true
  const found = await $.vcs.detect({ path: root }).catch(() => null)

  return found?.root === root
}

export function isTouched(root: string): boolean {
  return touched.has(root)
}

export async function copyAt($: EngineInterface, folder: string): Promise<ChangesCopy | null> {
  const hit = known.get(folder)
  if (hit !== undefined) return hit
  let copy: ChangesCopy | null = null
  try {
    const found = await $.vcs.detect({ path: folder })
    if (found)
      copy = {
        root: found.root,
        vcs: found.vcs,
        branch: found.branch ?? '',
        mainRoot: found.mainRoot ?? found.root,
      }
  } catch {
    return null
  }
  if (copy !== null) known.set(folder, copy)

  return copy
}

export async function sessionCopy($: EngineInterface): Promise<ChangesCopy | null> {
  return copyAt($, await $.session.cwd())
}

export async function copyOfFile(
  $: EngineInterface,
  filePath: string,
): Promise<ChangesCopy | null> {
  return copyAt($, folderOf(filePath))
}

async function rowAt($: EngineInterface, root: string): Promise<ChangesCopyRow | null> {
  const found = await $.vcs.detect({ path: root }).catch(() => null)
  if (found?.root !== root) return null

  return {
    path: root,
    branch: found.branch ?? '',
    isTouched: touched.has(root),
    mainRoot: found.mainRoot ?? found.root,
  }
}

export async function loadCopies($: EngineInterface, shown: ChangesCopy): Promise<void> {
  const mine = conversation
  const before = await update($, view, v => v)
  if (mine !== conversation) return
  for (const row of before.copies) if (row.isTouched) touched.add(row.path)
  const home = (await sessionCopy($).catch(() => null))?.root
  const listed = await $.vcs.list({ path: shown.root }).catch(() => [])
  const roots = [...new Set([...(home === undefined ? [] : [home]), ...touched, shown.root])]
  const found = await Promise.all(
    roots.map(async (root): Promise<ChangesCopyRow | null> => {
      const copy = listed.find(one => one.path === root)
      if (copy === undefined && root !== shown.root) return rowAt($, root)

      return {
        path: root,
        branch: copy ? (copy.branch ?? '') : shown.branch,
        isTouched: touched.has(root),
        mainRoot: shown.mainRoot ?? shown.root,
      }
    }),
  )
  const rows = found.filter(row => row !== null)
  const projects = [...new Set(rows.map(row => row.mainRoot))]
  const rank = (row: ChangesCopyRow): number => (row.path === home ? 0 : 1)
  rows.sort(
    (a, b) =>
      projects.indexOf(a.mainRoot) - projects.indexOf(b.mainRoot) ||
      rank(a) - rank(b) ||
      (a.branch || a.path).localeCompare(b.branch || b.path),
  )
  await update($, view, v => {
    if (mine !== conversation) return v
    const copies = rows.map(row => {
      const totals = v.copies.find(one => one.path === row.path)?.totals

      return totals === undefined ? row : { ...row, totals }
    })

    return same(copies, v.copies) ? v : { ...v, copies }
  })
}

export async function shownCopy($: EngineInterface): Promise<ChangesCopy | null> {
  return (await read($, view)).copy ?? (await sessionCopy($))
}
