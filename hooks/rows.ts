import type { ChangesCopyRow, ChangesFile } from '../types'

const shorten = (text: string, room: number): string =>
  text.length > room ? `…${text.slice(text.length - room + 1)}` : text

export function fileRow(f: ChangesFile, isSelected: boolean, width: number): string {
  const mark = isSelected ? '▸' : ' '
  const kind = f.status ?? (f.isUntracked ? 'A' : 'M')
  const badge = f.badge ? `${f.badge.slice(0, 8)} ` : ''
  const counts = `${badge}${f.isBinary ? 'binary' : `+${f.added} -${f.removed}`}`
  const room = Math.max(4, width - counts.length - 5)

  return `${mark} ${kind} ${shorten(f.path, room).padEnd(room)} ${counts}`
}

export function titleLine(name: string, side: string, width: number): string {
  const room = width - side.length - 1

  return `${shorten(name, room).padEnd(room)} ${side}`
}

export function copyName(copy: ChangesCopyRow): string {
  return `${copy.branch || copy.path.slice(copy.path.lastIndexOf('/') + 1)}${copy.isTouched ? ' •' : ''}`
}
