import type { ChangesCopyRow, ChangesView } from '../types'
import { lastEdit } from './copies'

const LINES = 5

export type Line = { row: ChangesCopyRow; index: number }

const projectOf = (row: ChangesCopyRow): string => row.mainRoot ?? row.path

export const hasProjects = (v: ChangesView): boolean =>
  v.copy !== null && !v.isDemo && new Set(v.copies.map(projectOf)).size > 1

export function ownerOf(rows: readonly ChangesCopyRow[], path: string): string | undefined {
  return rows
    .map(row => row.path)
    .filter(root => path.startsWith(`${root}/`))
    .sort((a, b) => b.length - a.length)[0]
}

export function projectLines(
  v: ChangesView,
  editedAt: (root: string) => number = lastEdit,
): { before: Line[]; open: Line | undefined; after: Line[]; hidden: number } {
  const all = v.copies.map((row, index) => ({ row, index }))
  const open = all.find(({ row }) => row.path === v.copy?.root)
  const kept = new Set(
    all
      .filter(line => line !== open)
      .sort((a, b) => editedAt(b.row.path) - editedAt(a.row.path))
      .slice(0, v.isCopyListOpen ? all.length : LINES - 1),
  )
  const shown = all.filter(line => line === open || kept.has(line))
  const at = open === undefined ? 0 : shown.indexOf(open)

  return {
    before: shown.slice(0, at),
    open,
    after: shown.slice(open === undefined ? 0 : at + 1),
    hidden: all.length - shown.length,
  }
}

export const canFold = (v: ChangesView): boolean => v.copies.length > LINES

export function projectNames(rows: readonly ChangesCopyRow[]): Map<string, string> {
  const last = (path: string, parts: number): string =>
    path.split('/').filter(Boolean).slice(-parts).join('/')
  const roots = [...new Set(rows.map(projectOf))]

  return new Map(
    rows.map(row => {
      const root = projectOf(row)
      const name = last(root, 1)
      const isClash = roots.some(other => other !== root && last(other, 1) === name)

      return [row.path, isClash ? last(root, 2) : name]
    }),
  )
}
