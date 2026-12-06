import { atom, read, update } from 'claude-code'
import type { EngineInterface } from 'claude-code'

import type { ChangesCopy, ChangesCopyRow } from '../types'
import { INITIAL, same } from './store'

const view = atom({ plugin: 'changes', key: 'view' } as const, INITIAL, {
  shape: 'view-5',
})

const known = new Map<string, ChangesCopy | null>()
const touched = new Set<string>()

export function folderOf(path: string): string {
  const at = path.lastIndexOf('/')

  return at <= 0 ? '/' : path.slice(0, at)
}

export function forget(): void {
  known.clear()
}

export function markTouched(root: string): void {
  touched.add(root)
}

export function untouch(root: string): void {
  touched.delete(root)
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

export async function copyAt(
  $: EngineInterface,
  folder: string,
): Promise<ChangesCopy | null> {
  const hit = known.get(folder)
  if (hit !== undefined) return hit
  let copy: ChangesCopy | null = null
  try {
    const found = await $.vcs.detect({ path: folder })
    if (found)
      copy = { root: found.root, vcs: found.vcs, branch: found.branch ?? '' }
  } catch {
    return null
  }
  if (copy !== null) known.set(folder, copy)

  return copy
}

export async function sessionCopy(
  $: EngineInterface,
): Promise<ChangesCopy | null> {
  return copyAt($, await $.session.cwd())
}

export async function copyOfFile(
  $: EngineInterface,
  filePath: string,
): Promise<ChangesCopy | null> {
  return copyAt($, folderOf(filePath))
}

export async function loadCopies(
  $: EngineInterface,
  shown: ChangesCopy,
): Promise<void> {
  let rows: ChangesCopyRow[] = []
  const before = (await read($, view)).copies
  for (const row of before) if (row.isTouched) touched.add(row.path)
  try {
    const home = (await sessionCopy($))?.root
    const listed = await $.vcs.list({ path: shown.root })
    const rank = (row: ChangesCopyRow): number => (row.path === home ? 0 : 1)
    rows = listed
      .map(copy => ({
        path: copy.path,
        branch: copy.branch ?? '',
        isTouched: touched.has(copy.path),
      }))
      .filter(
        row => row.path === home || row.isTouched || row.path === shown.root,
      )
      .sort(
        (a, b) =>
          rank(a) - rank(b) ||
          (a.branch || a.path).localeCompare(b.branch || b.path),
      )
  } catch {
    rows = []
  }
  if (!rows.some(row => row.path === shown.root))
    rows = [
      {
        path: shown.root,
        branch: shown.branch,
        isTouched: touched.has(shown.root),
      },
      ...rows,
    ]
  if (!same(rows, before))
    await update($, view, v => ({ ...v, copies: rows }))
}

export async function shownCopy($: EngineInterface): Promise<ChangesCopy | null> {
  return (await read($, view)).copy ?? (await sessionCopy($))
}
