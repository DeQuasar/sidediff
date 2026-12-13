import type { ChangesCopyRow, ChangesFile, ChangesTotals } from '../types'
import { plain } from './store'

const shorten = (text: string, room: number): string =>
  text.length > room ? `…${text.slice(text.length - room + 1)}` : text

export const countsOf = (f: ChangesFile): string =>
  f.isBinary ? 'binary' : `+${f.added} -${f.removed}`

export function fileRow(f: ChangesFile, isSelected: boolean, width: number): string {
  const mark = isSelected ? '▸' : ' '
  const kind = f.status ?? (f.isUntracked ? 'A' : 'M')
  const badge = f.badge ? `${f.badge.slice(0, 8)} ` : ''
  const counts = `${badge}${countsOf(f)}`
  const room = Math.max(4, width - counts.length - 5)

  return plain(`${mark} ${kind} ${shorten(f.path, room).padEnd(room)} ${counts}`)
}

export function projectRow(
  mark: string,
  name: string,
  totals: ChangesTotals | undefined,
  width: number,
): string {
  const side =
    totals === undefined
      ? ''
      : totals.files === 0
        ? 'no changes'
        : `${totals.files} ${totals.files === 1 ? 'file' : 'files'} +${totals.added} -${totals.removed}`
  const room = Math.max(4, width - side.length - 3)
  const text = name.length > room ? `${name.slice(0, room - 1)}…` : name

  return plain(`${mark} ${text.padEnd(room)} ${side}`)
}

export function titleLine(name: string, side: string, width: number): string {
  const room = width - side.length - 1

  return plain(`${shorten(name, room).padEnd(room)} ${side}`)
}

export function copyName(copy: ChangesCopyRow): string {
  const name = copy.branch || copy.path.slice(copy.path.lastIndexOf('/') + 1)

  return plain(`${name}${copy.isTouched ? ' •' : ''}`)
}
